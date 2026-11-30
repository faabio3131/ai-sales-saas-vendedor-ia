// Diagnostic only: injected gRPC faults exercise the installed Firestore/GAX stack.
// The loopback service below is not a Firestore emulator or an atomicity oracle.
// Natural contention and durable state still require the unchanged acceptance suites.
'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const endpoint = '127.0.0.1:8089';
const projectId = 'demo-atendevende-t10';
const database = `projects/${projectId}/databases/(default)`;
const scenarioArguments = process.argv.filter(argument => argument.startsWith('--scenario='));
const requestedScenarios = scenarioArguments.map(argument => argument.slice('--scenario='.length));
assert(!process.env.GOOGLE_APPLICATION_CREDENTIALS, 'credentials excluded from fault probe');

if (!process.argv.includes('--arm')) {
  // A fresh process per arm prevents the candidate prototype wrapper from leaking
  // into the default control. Run both arms even if the first assertion fails.
  const results = [];
  for (const mode of ['default', 'candidate']) {
    const child = spawnSync(process.execPath, [__filename, '--arm', ...scenarioArguments], {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NODE_OPTIONS: '',
        FIRESTORE_EMULATOR_HOST: endpoint,
        FIREBASE_PROJECT_ID: projectId,
        METADATA_SERVER_DETECTION: 'none',
        DIAG_TRANSPORT_MODE: mode,
      },
      stdio: 'inherit',
      timeout: 120_000,
    });
    results.push({mode, status: child.status, signal: child.signal, error: child.error?.code});
  }
  const passed = results.every(result => result.status === 0);
  console.log('TRANSPORT_FAULT_SUMMARY ' + JSON.stringify({
    faultInjection: true, selectedScenarios: requestedScenarios.length ? requestedScenarios : 'all', results, passed,
  }));
  if (!passed) process.exitCode = 1;
} else {
  runArm().catch(error => {
    console.error('TRANSPORT_FAULT_FATAL ' + JSON.stringify({
      mode: process.env.DIAG_TRANSPORT_MODE,
      faultInjection: true,
      message: String(error?.message || error),
    }));
    process.exitCode = 1;
  });
}

async function runArm() {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, endpoint);
  assert.equal(process.env.FIREBASE_PROJECT_ID, projectId);
  const mode = process.env.DIAG_TRANSPORT_MODE;
  assert(['default', 'candidate'].includes(mode));
  const {getObservedRpcCount} = require('./firestoreTransactionalReadTransport.cjs');
  const grpc = require('@grpc/grpc-js');
  const protoLoader = require('@grpc/proto-loader');
  const {Firestore, Timestamp} = require('@google-cloud/firestore');
  const apiDirectory = path.dirname(require.resolve('@google-cloud/firestore-api'));
  const protoJson = JSON.parse(fs.readFileSync(path.join(apiDirectory, '../protos/protos.json'), 'utf8'));
  const protocol = grpc.loadPackageDefinition(protoLoader.fromJSON(protoJson, {
    longs: String, enums: String, bytes: Buffer, defaults: false, oneofs: true,
  }));
  const server = new grpc.Server();
  const stamp = {seconds: '1700000000', nanos: 0};
  let active;

  function emit(event, detail) {
    console.log('TRANSPORT_FAULT ' + JSON.stringify({mode, faultInjection: true, event, ...detail}));
  }
  function transactionKey(value) {
    return value?.length ? Buffer.from(value).toString('utf8') : null;
  }
  function finishError(call, code, details) {
    active.codes.push(code);
    emit('injected_status', {scenario: active.name, rpc: active.reads, code});
    // No sendMetadata/write precedes this call for pre-header scenarios.
    // grpc-js therefore emits error before status, as the real transport does.
    call.emit('error', Object.assign(new Error(details), {code, details}));
  }
  function document(name, revision) {
    return {
      name, fields: {fixture: {booleanValue: true}, revision: {integerValue: String(revision)}},
      createTime: stamp, updateTime: stamp,
    };
  }
  function batchGet(call) {
    try {
      assert(active, 'no scenario is active');
      const request = call.request;
      assert.equal(request.database, database);
      assert(request.documents.length > 0);
      assert(request.documents.every(name => name.startsWith(`${database}/documents/transportFault/`)));
      active.reads++;
      let id = transactionKey(request.transaction);
      let entry;
      if (request.newTransaction) {
        const retry = transactionKey(request.newTransaction.readWrite?.retryTransaction);
        if (retry) assert(active.transactions.has(retry), 'retryTransaction must name an earlier attempt');
        id = `T${active.transactions.size + 1}`;
        entry = {closed: false, revision: active.transactions.size + 1};
        active.transactions.set(id, entry);
        active.starts.push({id, retry, readOnly: !!request.newTransaction.readOnly});
      } else if (id) {
        entry = active.transactions.get(id);
        assert(entry, 'existing transaction must have been started');
      } else {
        assert(request.readTime || active.kind === 'plain', 'unexpected nontransactional request');
      }
      active.requests.push({
        id, newTransaction: !!request.newTransaction, readTime: !!request.readTime,
        documentCount: request.documents.length,
      });
      if (entry?.closed) return finishError(call, 3, 'Transaction is invalid or closed.');
      if (active.kind === 'permanent') return finishError(call, active.code, 'Deliberate permanent diagnostic error.');
      const isFaultPoint = active.faultOn === 'existing' ? !!request.transaction?.length : true;
      if (active.persistent && isFaultPoint) return finishError(call, 14, 'Injected persistent transport failure.');
      if (!active.injected && isFaultPoint) {
        active.injected = true;
        if (active.code === 10 && entry) entry.closed = true;
        if (active.kind === 'partial') {
          assert.equal(request.documents.length, 2);
          call.sendMetadata(new grpc.Metadata());
          call.write({transaction: Buffer.from(id), found: document(request.documents[0], 1), readTime: stamp});
          // A fault after one response is a separate contract from trailers-only
          // failure. Allow that response onto the wire before closing the stream.
          setTimeout(() => finishError(call, 10, 'Injected abort after one document.'), 20);
          return;
        }
        return finishError(call, active.code, active.code === 10
          ? 'Transaction lock timeout.' : 'Injected transient transport failure.');
      }

      call.sendMetadata(new grpc.Metadata());
      for (let i = 0; i < request.documents.length; i++) {
        call.write({
          ...(request.newTransaction && i === 0 ? {transaction: Buffer.from(id)} : {}),
          found: document(request.documents[i], entry?.revision || 1), readTime: stamp,
        });
      }
      call.end();
    } catch (error) {
      active?.serverErrors.push(String(error?.message || error));
      call.emit('error', Object.assign(new Error('Diagnostic server assertion failed.'), {code: 13}));
    }
  }
  server.addService(protocol.google.firestore.v1.Firestore.service, {
    BatchGetDocuments: batchGet,
    Commit(call, callback) {
      try {
        assert.equal(call.request.database, database);
        const id = transactionKey(call.request.transaction);
        const entry = active.transactions.get(id);
        assert(entry && !entry.closed, 'commit requires an active synthetic transaction');
        active.commits++;
        active.writes += call.request.writes?.length || 0;
        entry.closed = true;
        callback(null, {
          commitTime: stamp,
          writeResults: (call.request.writes || []).map(() => ({updateTime: stamp})),
        });
      } catch (error) {
        active?.serverErrors.push(String(error?.message || error));
        callback(Object.assign(new Error('Diagnostic commit assertion failed.'), {code: 13}));
      }
    },
    Rollback(call, callback) {
      assert.equal(call.request.database, database);
      const id = transactionKey(call.request.transaction);
      const entry = active.transactions.get(id);
      if (entry) entry.closed = true;
      active.rollbacks++;
      callback(null, {});
    },
  });

  const allScenarios = [
    {name: 'existing_transaction_aborted', kind: 'transaction', code: 10, faultOn: 'existing'},
    {name: 'lazy_start_aborted', kind: 'transaction', code: 10, faultOn: 'initial'},
    {name: 'invalid_argument_preserved', kind: 'permanent', code: 3, faultOn: 'initial'},
    {name: 'permission_denied_preserved', kind: 'permanent', code: 7, faultOn: 'initial'},
    {name: 'existing_transaction_unavailable', kind: 'transaction', code: 14, faultOn: 'existing'},
    {name: 'lazy_start_unavailable', kind: 'transaction', code: 14, faultOn: 'initial'},
    {name: 'readonly_aborted', kind: 'readonly', code: 10, faultOn: 'existing'},
    {name: 'readonly_unavailable', kind: 'readonly', code: 14, faultOn: 'existing'},
    // Code 10 is deliberately not eligible for Firestore.requestStream's retry.
    // These controls distinguish an unchanged legacy policy from an accidental
    // global override; code 14 would recover in either policy and miss that bug.
    {name: 'read_time_aborted_unmodified', kind: 'readTime', code: 10, faultOn: 'initial'},
    {name: 'plain_read_aborted_unmodified', kind: 'plain', code: 10, faultOn: 'initial'},
    {name: 'partial_transaction_aborted', kind: 'partial', code: 10, faultOn: 'initial'},
    // Use an acquired ID to measure the existing read's retry budget. A separate
    // exploratory initial-read variant reproduced an unhandled rejection in BOTH
    // arms: readonly rollback returns without consuming a rejected lazy ID promise.
    // That SDK limitation is not fixed, suppressed, or qualified by this probe.
    {name: 'readonly_persistent_unavailable', kind: 'readonly', code: 14, faultOn: 'existing', persistent: true},
  ];
  assert(requestedScenarios.every(name => allScenarios.some(scenario => scenario.name === name)),
    'unknown diagnostic scenario filter');
  const scenarios = requestedScenarios.length
    ? allScenarios.filter(scenario => requestedScenarios.includes(scenario.name)) : allScenarios;
  let failures = 0;
  try {
    await new Promise((resolve, reject) => {
      server.bindAsync(endpoint, grpc.ServerCredentials.createInsecure(), (error, port) => {
        if (error) return reject(error);
        assert.equal(port, 8089);
        resolve();
      });
    });
    emit('server_bound', {endpoint, scenarios: scenarios.length, backend: 'synthetic_gRPC_service'});

    for (const scenario of scenarios) {
      active = {
        ...scenario, injected: false, reads: 0, commits: 0, writes: 0, rollbacks: 0,
        callbacks: 0, codes: [], starts: [], requests: [], transactions: new Map(), serverErrors: [],
      };
      emit('scenario_start', {scenario: scenario.name});
      const rpcCountBefore = getObservedRpcCount();
      const db = new Firestore({projectId, host: endpoint, ssl: false});
      let terminalCode = null;
      let returnedRevisions = [];
      const first = db.doc(`transportFault/${scenario.name}_first`);
      const second = db.doc(`transportFault/${scenario.name}_second`);
      try {
        if (scenario.kind === 'plain') {
          const snap = await first.get();
          returnedRevisions = [snap.get('revision')];
        } else {
          const options = scenario.kind === 'readonly' ? {readOnly: true}
            : scenario.kind === 'readTime' ? {readOnly: true, readTime: Timestamp.fromMillis(1700000000000)}
              : undefined;
          returnedRevisions = await db.runTransaction(async tx => {
            active.callbacks++;
            emit('callback_start', {scenario: scenario.name, attempt: active.callbacks});
            const snapshots = scenario.kind === 'partial'
              ? await tx.getAll(first, second)
              : [await tx.get(first), await tx.get(second)];
            assert(snapshots.every(snap => snap.get('fixture') === true));
            if (!options?.readOnly) tx.create(db.doc(`transportFault/${scenario.name}_receipt`), {fixture: true});
            return snapshots.map(snap => snap.get('revision'));
          }, options);
        }
      } catch (error) {
        terminalCode = error?.code ?? 'UNKNOWN';
      } finally {
        await db.terminate();
      }

      let assertion = null;
      const observedRpcCount = getObservedRpcCount() - rpcCountBefore;
      try {
        assert.equal(observedRpcCount, active.reads, 'observer must see every actual BatchGetDocuments RPC');
        assert.deepEqual(active.serverErrors, [], 'synthetic server invariants');
        if (scenario.persistent) {
          assert.equal(terminalCode, 14);
          assert.equal(active.callbacks, 1, 'read-only transactions must not gain callback retries');
          const expectedRpcCount = mode === 'candidate' ? 5 : 15;
          assert.equal(active.reads, expectedRpcCount + 1, 'initial acquisition plus bounded read retry budget');
          assert.deepEqual(active.codes, Array(expectedRpcCount).fill(14));
          assert.equal(active.starts.length, 1);
          assert(active.requests.every(request => request.id === 'T1'));
          assert.equal(active.commits, 0);
          assert.equal(active.writes, 0);
          assert.equal(active.rollbacks, 0);
        } else if (scenario.kind === 'permanent') {
          assert.equal(terminalCode, scenario.code);
          assert.equal(active.callbacks, 1);
          assert.equal(active.reads, mode === 'candidate' ? 1 : 3);
          assert.equal(active.commits, 0);
        } else if (scenario.name === 'existing_transaction_aborted') {
          if (mode === 'default') {
            assert.equal(terminalCode, 3);
            assert.equal(active.callbacks, 1);
            assert.deepEqual(active.codes, [10, 3, 3]);
            assert.equal(active.reads, 4);
            assert.equal(active.commits, 0);
            assert.equal(active.starts.length, 1);
          } else {
            assert.equal(terminalCode, null);
            assert.equal(active.callbacks, 2);
            assert.deepEqual(active.codes, [10]);
            assert.deepEqual(active.starts.map(start => start.retry), [null, 'T1']);
            assert.deepEqual(returnedRevisions, [2, 2]);
            assert.equal(active.commits, 1);
            assert.equal(active.writes, 1);
          }
        } else if (scenario.name === 'readonly_aborted') {
          assert.equal(terminalCode, mode === 'candidate' ? 10 : 3);
          assert.equal(active.callbacks, 1);
          assert.equal(active.reads, mode === 'candidate' ? 2 : 4);
          assert.equal(active.commits, 0);
          assert.equal(active.rollbacks, 0);
          assert.equal(active.starts.length, 1);
        } else {
          assert.equal(terminalCode, null);
          const callbackCount = scenario.kind === 'plain' ? 0
            : scenario.kind === 'partial' ? 2
              : scenario.name === 'lazy_start_aborted' && mode === 'candidate' ? 2 : 1;
          assert.equal(active.callbacks, callbackCount);
          if (scenario.kind === 'partial') {
            assert.equal(active.reads, 2);
            assert.deepEqual(returnedRevisions, [2, 2], 'no snapshot from the aborted attempt survives');
            assert.deepEqual(active.starts.map(start => start.retry), [null, null]);
          } else {
            assert.equal(active.reads, scenario.kind === 'plain' ? 2 : 3);
            const lazyStart = scenario.name.startsWith('lazy_start_');
            assert.deepEqual(returnedRevisions, scenario.kind === 'plain' ? [1]
              : lazyStart ? [2, 2] : [1, 1], 'consistent snapshots from the final attempt');
            if (lazyStart) {
              assert.deepEqual(active.starts.map(start => start.retry), [null, null]);
              assert.deepEqual(active.requests.map(request => request.id), ['T1', 'T2', 'T2']);
            } else if (['readTime', 'plain'].includes(scenario.kind)) {
              assert.equal(active.starts.length, 0, 'readTime/plain must not start transactions');
            } else {
              assert.equal(active.starts.length, 1);
              assert.deepEqual(active.requests.map(request => request.id), ['T1', 'T1', 'T1']);
            }
          }
          const writesExpected = !['readonly', 'readTime', 'plain'].includes(scenario.kind);
          assert.equal(active.commits, writesExpected ? 1 : 0);
          assert.equal(active.writes, writesExpected ? 1 : 0);
          assert.deepEqual(active.codes, [scenario.code]);
        }
      } catch (error) {
        failures++;
        assertion = String(error?.message || error);
      }
      emit('scenario_result', {
        scenario: scenario.name, callbackAttempts: active.callbacks, rpcCount: active.reads,
        observedRpcCount,
        injectedCodes: active.codes, terminalCode, transactionStarts: active.starts,
        syntheticCommits: active.commits, syntheticWrites: active.writes, rollbacks: active.rollbacks,
        returnedRevisions, passed: assertion === null, assertion,
      });
    }
  } finally {
    server.forceShutdown();
    emit('server_closed', {endpoint, failures});
  }
  assert.equal(failures, 0, `${mode} fault contract failures`);
}
