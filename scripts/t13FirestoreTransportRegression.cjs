// Regression for the installed Firestore SDK transport patch. No corrective
// preload, prototype interception, or RPC observer participates in this test.
// The synthetic gRPC service measures actual requests; its commit counters are
// not an atomicity oracle. Natural contention still needs the acceptance suites.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const endpoint = '127.0.0.1:8089';
const projectId = 'demo-atendevende-t10';
const database = `projects/${projectId}/databases/(default)`;
const scenarioArguments = process.argv.filter(argument => argument.startsWith('--scenario='));
const requestedScenarios = scenarioArguments.map(argument => argument.slice('--scenario='.length));
let suiteCompleted = false;
process.once('exit', status => {
  // Observe the real process status without intercepting uncaught exceptions or
  // unhandled rejections, including any that occur after the final assertion.
  console.log('TRANSPORT_REGRESSION_SUMMARY ' + JSON.stringify({
    faultInjection: true,
    selectedScenarios: requestedScenarios.length ? requestedScenarios : 'all',
    status, suiteCompleted, passed: status === 0 && suiteCompleted,
  }));
});
runRegression().then(() => {
  suiteCompleted = true;
}).catch(error => {
  console.error('TRANSPORT_REGRESSION_FATAL ' + JSON.stringify({
    faultInjection: true, message: String(error?.message || error),
  }));
  process.exitCode = 1;
});

async function runRegression() {
  assert(!process.env.GOOGLE_APPLICATION_CREDENTIALS, 'credentials excluded from transport regression');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, endpoint);
  assert.equal(process.env.FIREBASE_PROJECT_ID, projectId);
  assert.equal(process.env.METADATA_SERVER_DETECTION, 'none');
  assert(!process.env.NODE_OPTIONS, 'regression must not load a Node preload');
  assert(!process.env.DIAG_TRANSPORT_MODE, 'regression must not use a diagnostic transport mode');
  assert.deepEqual(process.execArgv, [], 'regression must use a clean Node invocation');
  assert(process.argv.slice(2).every(argument => argument.startsWith('--scenario=')),
    'only optional --scenario=name filters are supported');
  const {verifyInstalledPatch} = await import('./t13FirestoreTransportPatch.mjs');
  const verification = verifyInstalledPatch();
  assert.equal(verification.action, 'verified', 'installed Firestore patch must verify before regression');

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
    console.log('TRANSPORT_REGRESSION ' + JSON.stringify({
      faultInjection: true, sdk: 'installed_verified_patch', event, ...detail,
    }));
  }
  emit('patch_verified', {id: verification.id, sha256: verification.sha256, preloads: false});

  function transactionKey(value) {
    return value?.length ? Buffer.from(value).toString('utf8') : null;
  }
  function finishError(call, code, details, rpc = active.reads) {
    active.codes.push(code);
    emit('injected_status', {scenario: active.name, rpc, code});
    // Pre-header faults call neither sendMetadata nor write. This reproduces
    // the real grpc-js error-before-status ordering without changing the client.
    call.emit('error', Object.assign(new Error(details), {code, details}));
  }
  function document(name, revision) {
    return {
      name, fields: {fixture: {booleanValue: true}, revision: {integerValue: String(revision)}},
      createTime: stamp, updateTime: stamp,
    };
  }
  function sendDocuments(call, request, id, entry) {
    call.sendMetadata(new grpc.Metadata());
    for (let i = 0; i < request.documents.length; i++) {
      call.write({
        ...(request.newTransaction && i === 0 ? {transaction: Buffer.from(id)} : {}),
        found: document(request.documents[i], entry?.revision || 1), readTime: stamp,
      });
    }
    call.end();
  }
  function batchGet(call) {
    try {
      assert(active, 'no scenario is active');
      const request = call.request;
      assert.equal(request.database, database);
      assert(request.documents.length > 0);
      assert(request.documents.every(name => name.startsWith(`${database}/documents/transportRegression/`)));
      active.reads++;
      let id = transactionKey(request.transaction);
      const retry = transactionKey(request.newTransaction?.readWrite?.retryTransaction);
      let entry;
      if (request.newTransaction) {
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
      const received = {
        method: 'BatchGetDocuments', id, newTransaction: !!request.newTransaction, retryTransaction: retry,
        readTime: !!request.readTime, documentCount: request.documents.length,
      };
      active.requests.push(received);
      emit('rpc_received', {scenario: active.name, rpc: active.reads, ...received});
      if (entry?.closed) {
        finishError(call, 3, 'Transaction is invalid or closed.');
        if (active.kind === 'parallel' && id === 'T1') {
          active.staleRetries++;
          for (const respond of active.waitingForStaleRetry.splice(0)) respond();
        }
        return;
      }
      if (active.kind === 'permanent') return finishError(call, active.code, 'Deliberate permanent regression error.');
      const isFaultPoint = active.faultOn === 'existing' ? !!request.transaction?.length : true;
      if (active.kind === 'parallel' && !active.injected && isFaultPoint) {
        assert.equal(id, 'T1');
        active.parallelFaultCalls.push({call, rpc: active.reads});
        // Reproduce two concurrent reads of the same acquired transaction ID.
        // Neither error is returned until both requests have reached the server.
        if (active.parallelFaultCalls.length === 2) {
          active.injected = true;
          entry.closed = true;
          const [internal, aborted] = active.parallelFaultCalls;
          finishError(internal.call, 13, 'Injected concurrent internal failure.', internal.rpc);
          finishError(aborted.call, 10, 'Transaction lock timeout.', aborted.rpc);
        }
        return;
      }
      if (active.persistent && isFaultPoint) return finishError(call, 14, 'Injected persistent transport failure.');
      if (!active.injected && isFaultPoint) {
        active.injected = true;
        if (active.code === 10 && entry) entry.closed = true;
        if (active.kind === 'partial') {
          assert.equal(request.documents.length, 2);
          call.sendMetadata(new grpc.Metadata());
          call.write({transaction: Buffer.from(id), found: document(request.documents[0], 1), readTime: stamp});
          // Let one response reach the client before terminating the stream.
          setTimeout(() => finishError(call, 10, 'Injected abort after one document.'), 20);
          return;
        }
        return finishError(call, active.code, active.code === 10
          ? 'Transaction lock timeout.' : 'Injected transient transport failure.');
      }

      if (active.kind === 'parallel' && id !== 'T1' && active.staleRetries === 0) {
        // Keep the successful attempt alive until the unchanged status-aware
        // retry for code 13 has replayed its old T1 read and received code 3.
        // This is a server-side ordering fixture, not a client retry or handler.
        active.waitingForStaleRetry.push(() => sendDocuments(call, request, id, entry));
        return;
      }
      sendDocuments(call, request, id, entry);
    } catch (error) {
      active?.serverErrors.push(String(error?.message || error));
      call.emit('error', Object.assign(new Error('Regression server assertion failed.'), {code: 13}));
    }
  }
  function runQuery(call) {
    try {
      assert(active?.transport === 'query', 'RunQuery requires a query scenario');
      const request = call.request;
      const collectionId = `transportQuery_${active.name}`;
      assert.equal(request.parent, `${database}/documents`);
      assert.equal(request.structuredQuery.from.length, 1);
      assert.equal(request.structuredQuery.from[0].collectionId, collectionId);
      active.reads++;
      let id = transactionKey(request.transaction);
      const retry = transactionKey(request.newTransaction?.readWrite?.retryTransaction);
      let entry;
      if (request.newTransaction) {
        if (retry) assert(active.transactions.has(retry), 'query retryTransaction must name an earlier attempt');
        id = `T${active.transactions.size + 1}`;
        entry = {closed: false, revision: active.transactions.size + 1};
        active.transactions.set(id, entry);
        active.starts.push({id, retry, readOnly: !!request.newTransaction.readOnly});
      } else if (id) {
        entry = active.transactions.get(id);
        assert(entry, 'query transaction must have been started');
      } else {
        assert(request.readTime || active.kind === 'plain', 'unexpected nontransactional query');
      }
      const cursor = request.structuredQuery.startAt;
      const received = {
        method: 'RunQuery', id, newTransaction: !!request.newTransaction, retryTransaction: retry,
        readTime: !!request.readTime, cursor: cursor ? {
          before: !!cursor.before,
          values: cursor.values.map(value => value.integerValue ?? value.referenceValue),
        } : null,
      };
      active.requests.push(received);
      emit('rpc_received', {scenario: active.name, rpc: active.reads, ...received});
      if (entry?.closed) return finishError(call, 3, 'Transaction is invalid or closed.');
      if (active.kind === 'permanent') return finishError(call, active.code, 'Deliberate permanent query error.');
      const rows = [1, 2].map(rank => {
        const row = document(`${database}/documents/${collectionId}/row_${rank}`, entry?.revision || 1);
        row.fields.rank = {integerValue: String(rank)};
        return row;
      });
      const isFaultPoint = active.faultOn === 'existing' ? !!request.transaction?.length : true;
      if (active.persistent && isFaultPoint) return finishError(call, 14, 'Injected persistent transport failure.');
      if (!active.injected && isFaultPoint) {
        active.injected = true;
        if (active.code === 10 && entry) entry.closed = true;
        if (active.kind === 'partial' || active.partial) {
          call.sendMetadata(new grpc.Metadata());
          call.write({
            ...(request.newTransaction ? {transaction: Buffer.from(id)} : {}),
            document: rows[0], readTime: stamp,
          });
          setTimeout(() => finishError(call, active.code, 'Injected query failure after one document.'), 20);
          return;
        }
        return finishError(call, active.code, active.code === 10
          ? 'Transaction lock timeout.' : 'Injected transient query failure.');
      }
      call.sendMetadata(new grpc.Metadata());
      if (active.emptyInitial && request.newTransaction) {
        active.emptyResponses++;
        // An empty query must still transfer the lazy transaction ID and time.
        call.write({transaction: Buffer.from(id), readTime: stamp});
      } else {
        let responseRows = rows;
        if (cursor) {
          assert(active.partial && active.kind === 'plain', 'only a plain partial query may resume with a cursor');
          assert.equal(received.cursor.before, false);
          assert.deepEqual(received.cursor.values, ['1', rows[0].name]);
          // Proto3 may omit a zero nanos field; compare the exact timestamp
          // value while still rejecting any changed seconds or nanoseconds.
          assert.equal(String(request.readTime?.seconds), stamp.seconds,
            'cursor retry must retain the first response readTime seconds');
          assert.equal(request.readTime?.nanos ?? 0, stamp.nanos,
            'cursor retry must retain the first response readTime nanos');
          responseRows = [rows[1]];
        }
        for (let i = 0; i < responseRows.length; i++) {
          call.write({
            ...(request.newTransaction && i === 0 ? {transaction: Buffer.from(id)} : {}),
            document: responseRows[i], readTime: stamp,
          });
        }
      }
      call.end();
    } catch (error) {
      active?.serverErrors.push(String(error?.message || error));
      call.emit('error', Object.assign(new Error('Regression query server assertion failed.'), {code: 13}));
    }
  }
  server.addService(protocol.google.firestore.v1.Firestore.service, {
    BatchGetDocuments: batchGet,
    RunQuery: runQuery,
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
        callback(Object.assign(new Error('Regression commit assertion failed.'), {code: 13}));
      }
    },
    Rollback(call, callback) {
      try {
        assert.equal(call.request.database, database);
        const id = transactionKey(call.request.transaction);
        const entry = active.transactions.get(id);
        if (entry) entry.closed = true;
        active.rollbacks++;
        callback(null, {});
      } catch (error) {
        active?.serverErrors.push(String(error?.message || error));
        callback(Object.assign(new Error('Regression rollback assertion failed.'), {code: 13}));
      }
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
    // Code 10 is ineligible for Firestore.requestStream's status-aware retry.
    // These controls fail if the patch accidentally changes plain/readTime RPCs.
    {name: 'read_time_aborted_unmodified', kind: 'readTime', code: 10, faultOn: 'initial'},
    {name: 'plain_read_aborted_unmodified', kind: 'plain', code: 10, faultOn: 'initial'},
    {name: 'partial_transaction_aborted', kind: 'partial', code: 10, faultOn: 'initial'},
    {name: 'parallel_transaction_internal_and_aborted', kind: 'parallel', code: 10, faultOn: 'existing'},
    // Retain the acquired-ID control independently of initial-read settlement.
    {name: 'readonly_persistent_unavailable', kind: 'readonly', code: 14, faultOn: 'existing', persistent: true},
    {name: 'query_existing_transaction_aborted', transport: 'query', kind: 'transaction', code: 10, faultOn: 'existing'},
    {name: 'query_lazy_start_aborted', transport: 'query', kind: 'transaction', code: 10, faultOn: 'initial'},
    {name: 'query_invalid_argument_preserved', transport: 'query', kind: 'permanent', code: 3, faultOn: 'initial'},
    {name: 'query_permission_denied_preserved', transport: 'query', kind: 'permanent', code: 7, faultOn: 'initial'},
    {name: 'query_existing_transaction_unavailable', transport: 'query', kind: 'transaction', code: 14, faultOn: 'existing'},
    {name: 'query_readonly_aborted', transport: 'query', kind: 'readonly', code: 10, faultOn: 'existing'},
    {name: 'query_read_time_aborted_unmodified', transport: 'query', kind: 'readTime', code: 10, faultOn: 'initial'},
    {name: 'query_plain_aborted_unmodified', transport: 'query', kind: 'plain', code: 10, faultOn: 'initial'},
    {name: 'query_partial_transaction_aborted', transport: 'query', kind: 'partial', code: 10, faultOn: 'initial'},
    {name: 'query_plain_partial_unavailable', transport: 'query', kind: 'plain', code: 14, faultOn: 'initial', partial: true},
    {name: 'query_read_time_partial_unavailable', transport: 'query', kind: 'readTime', code: 14, faultOn: 'initial', partial: true, singleQuery: true},
    {name: 'query_empty_initial_aborted', transport: 'query', kind: 'transaction', code: 10, faultOn: 'existing', emptyInitial: true},
    ...['document', 'query'].flatMap(transport => [
      {name: `${transport}_readonly_initial_invalid_argument`, code: 3},
      {name: `${transport}_readonly_initial_permission_denied`, code: 7},
      {name: `${transport}_readonly_initial_aborted`, code: 10},
      {name: `${transport}_readonly_initial_persistent_unavailable`, code: 14, persistent: true},
      {name: `${transport}_readonly_parallel_initial_unavailable`, code: 14, persistent: true, parallelInitial: true},
    ].map(scenario => ({...scenario, transport, kind: 'readonly', faultOn: 'initial', readonlyInitial: true}))),
  ];
  const queryExpectations = {
    query_existing_transaction_aborted: {
      callbacks: 2, reads: 4, terminal: null, ids: ['T1', 'T1', 'T2', 'T2'], retries: [null, 'T1'],
      sizes: [2, 2], revisions: [2, 2, 2, 2], writes: 1,
    },
    query_lazy_start_aborted: {
      callbacks: 2, reads: 3, terminal: null, ids: ['T1', 'T2', 'T2'], retries: [null, null],
      sizes: [2, 2], revisions: [2, 2, 2, 2], writes: 1,
    },
    query_invalid_argument_preserved: {
      callbacks: 1, reads: 1, terminal: 3, ids: ['T1'], retries: [null], sizes: [], revisions: [], writes: 0,
    },
    query_permission_denied_preserved: {
      callbacks: 1, reads: 1, terminal: 7, ids: ['T1'], retries: [null], sizes: [], revisions: [], writes: 0,
    },
    query_existing_transaction_unavailable: {
      callbacks: 1, reads: 3, terminal: null, ids: ['T1', 'T1', 'T1'], retries: [null],
      sizes: [2, 2], revisions: [1, 1, 1, 1], writes: 1,
    },
    query_readonly_aborted: {
      callbacks: 1, reads: 2, terminal: 10, ids: ['T1', 'T1'], retries: [null], sizes: [], revisions: [], writes: 0,
    },
    query_read_time_aborted_unmodified: {
      callbacks: 1, reads: 3, terminal: null, ids: [null, null, null], retries: [],
      sizes: [2, 2], revisions: [1, 1, 1, 1], writes: 0,
    },
    query_plain_aborted_unmodified: {
      callbacks: 0, reads: 2, terminal: null, ids: [null, null], retries: [],
      sizes: [2], revisions: [1, 1], writes: 0,
    },
    query_partial_transaction_aborted: {
      callbacks: 2, reads: 2, terminal: null, ids: ['T1', 'T2'], retries: [null, null],
      sizes: [2], revisions: [2, 2], writes: 1,
    },
    query_plain_partial_unavailable: {
      callbacks: 0, reads: 2, terminal: null, ids: [null, null], retries: [],
      sizes: [2], revisions: [1, 1], writes: 0,
    },
    query_read_time_partial_unavailable: {
      callbacks: 1, reads: 1, terminal: 14, ids: [null], retries: [], sizes: [], revisions: [], writes: 0,
    },
    query_empty_initial_aborted: {
      callbacks: 2, reads: 4, terminal: null, ids: ['T1', 'T1', 'T2', 'T2'], retries: [null, 'T1'],
      sizes: [0, 2], revisions: [2, 2], writes: 1,
    },
  };
  assert(requestedScenarios.every(name => allScenarios.some(scenario => scenario.name === name)),
    'unknown regression scenario filter');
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
        parallelFaultCalls: [], waitingForStaleRetry: [], staleRetries: 0,
        emptyResponses: 0,
      };
      emit('scenario_start', {scenario: scenario.name});
      const db = new Firestore({projectId, host: endpoint, ssl: false});
      let terminalCode = null;
      let returnedRevisions = [];
      let returnedDocumentIds = [];
      let querySnapshotSizes = [];
      const first = db.doc(`transportRegression/${scenario.name}_first`);
      const second = db.doc(`transportRegression/${scenario.name}_second`);
      const third = db.doc(`transportRegression/${scenario.name}_third`);
      const query = db.collection(`transportQuery_${scenario.name}`).orderBy('rank');
      try {
        if (scenario.kind === 'plain') {
          if (scenario.transport === 'query') {
            const snapshot = await query.get();
            querySnapshotSizes = [snapshot.size];
            returnedRevisions = snapshot.docs.map(snap => snap.get('revision'));
            returnedDocumentIds = snapshot.docs.map(snap => snap.id);
          } else {
            const snap = await first.get();
            returnedRevisions = [snap.get('revision')];
          }
        } else {
          const options = scenario.kind === 'readonly' ? {readOnly: true}
            : scenario.kind === 'readTime' ? {readOnly: true, readTime: Timestamp.fromMillis(1700000000000)}
              : undefined;
          returnedRevisions = await db.runTransaction(async tx => {
            active.callbacks++;
            emit('callback_start', {scenario: scenario.name, attempt: active.callbacks});
            let snapshots;
            if (scenario.transport === 'query') {
              const querySnapshots = scenario.readonlyInitial
                ? scenario.parallelInitial ? await Promise.all([tx.get(query), tx.get(query)]) : [await tx.get(query)]
                : scenario.kind === 'partial' || scenario.singleQuery
                ? [await tx.get(query)] : [await tx.get(query), await tx.get(query)];
              querySnapshotSizes = querySnapshots.map(snapshot => snapshot.size);
              snapshots = querySnapshots.flatMap(snapshot => snapshot.docs);
              returnedDocumentIds = snapshots.map(snapshot => snapshot.id);
            } else if (scenario.readonlyInitial) {
              snapshots = scenario.parallelInitial ? await Promise.all([tx.get(first), tx.get(second)]) : [await tx.get(first)];
            } else if (scenario.kind === 'parallel') {
              const initial = await tx.get(first);
              const concurrent = await Promise.all([tx.get(second), tx.get(third)]);
              snapshots = [initial, ...concurrent];
            } else {
              snapshots = scenario.kind === 'partial'
                ? await tx.getAll(first, second)
                : [await tx.get(first), await tx.get(second)];
            }
            assert(snapshots.every(snap => snap.get('fixture') === true));
            if (!options?.readOnly) tx.create(db.doc(`transportRegression/${scenario.name}_receipt`), {fixture: true});
            return snapshots.map(snap => snap.get('revision'));
          }, options);
        }
      } catch (error) {
        terminalCode = error?.code ?? 'UNKNOWN';
      } finally {
        await db.terminate();
      }

      let assertion = null;
      try {
        assert.deepEqual(active.serverErrors, [], 'synthetic server invariants');
        if (scenario.readonlyInitial) {
          assert.equal(terminalCode, scenario.code, 'initial read must preserve the original error');
          assert.equal(active.callbacks, 1, 'read-only callback must never be retried');
          const attempts = scenario.persistent ? 5 : 1;
          assert.equal(active.reads, attempts, 'only the SDK status-aware transport budget remains');
          assert.deepEqual(active.codes, Array(attempts).fill(scenario.code));
          assert.equal(active.starts.length, attempts);
          assert(active.starts.every(start => start.readOnly && start.retry === null));
          assert(active.requests.every(request => request.newTransaction));
          assert.equal(active.commits, 0);
          assert.equal(active.writes, 0);
          assert.equal(active.rollbacks, 0);
          assert.deepEqual(returnedRevisions, []);
          assert.deepEqual(querySnapshotSizes, []);
        } else if (scenario.transport === 'query') {
          const expected = queryExpectations[scenario.name];
          assert(expected, 'query scenario must declare its expected behavior');
          assert.equal(terminalCode, expected.terminal);
          assert.equal(active.callbacks, expected.callbacks);
          assert.equal(active.reads, expected.reads);
          assert(active.requests.every(request => request.method === 'RunQuery'));
          assert.deepEqual(active.codes, [scenario.code]);
          assert.deepEqual(active.requests.map(request => request.id), expected.ids);
          assert.deepEqual(active.starts.map(start => start.retry), expected.retries);
          assert(active.starts.every(start => start.readOnly === (scenario.kind === 'readonly')));
          assert.deepEqual(querySnapshotSizes, expected.sizes);
          assert.deepEqual(returnedRevisions, expected.revisions, 'no result from an aborted query may survive');
          assert.deepEqual(returnedDocumentIds,
            expected.sizes.flatMap(size => size ? ['row_1', 'row_2'] : []),
            'query results must preserve order without duplicates or missing documents');
          assert.equal(active.commits, expected.writes);
          assert.equal(active.writes, expected.writes);
          if (['plain', 'readTime', 'readonly'].includes(scenario.kind)) assert.equal(active.rollbacks, 0);
          if (scenario.name === 'query_plain_partial_unavailable') {
            assert.equal(active.requests[0].cursor, null);
            assert.equal(active.requests[0].readTime, false);
            assert.equal(active.requests[1].readTime, true);
            assert.deepEqual(active.requests[1].cursor, {
              before: false,
              values: ['1', `${database}/documents/transportQuery_${scenario.name}/row_1`],
            });
          } else {
            assert(active.requests.every(request => request.cursor === null),
              'transactional and explicit readTime queries must not resume with a cursor');
            assert(active.requests.every(request => request.readTime === (scenario.kind === 'readTime')));
          }
          assert.equal(active.emptyResponses, scenario.emptyInitial ? 2 : 0);
        } else if (scenario.persistent) {
          assert.equal(terminalCode, 14);
          assert.equal(active.callbacks, 1, 'read-only transactions must not gain callback retries');
          assert.equal(active.reads, 6, 'one acquisition plus five bounded read attempts');
          assert.deepEqual(active.codes, Array(5).fill(14));
          assert.equal(active.starts.length, 1);
          assert(active.requests.every(request => request.id === 'T1'));
          assert.equal(active.commits, 0);
          assert.equal(active.writes, 0);
          assert.equal(active.rollbacks, 0);
        } else if (scenario.kind === 'permanent') {
          assert.equal(terminalCode, scenario.code);
          assert.equal(active.callbacks, 1);
          assert.equal(active.reads, 1);
          assert.deepEqual(active.codes, [scenario.code]);
          assert.equal(active.starts.length, 1);
          assert.equal(active.commits, 0);
          assert.equal(active.writes, 0);
        } else if (scenario.name === 'existing_transaction_aborted') {
          assert.equal(terminalCode, null);
          assert.equal(active.callbacks, 2);
          assert.equal(active.reads, 4);
          assert.deepEqual(active.codes, [10]);
          assert.deepEqual(active.starts.map(start => start.retry), [null, 'T1']);
          assert.deepEqual(active.requests.map(request => request.id), ['T1', 'T1', 'T2', 'T2']);
          assert.deepEqual(returnedRevisions, [2, 2]);
          assert.equal(active.commits, 1);
          assert.equal(active.writes, 1);
        } else if (scenario.kind === 'parallel') {
          assert.equal(terminalCode, null);
          assert.equal(active.callbacks, 2);
          assert.equal(active.reads, 7, 'T1 acquisition, two faults, one stale retry, and three T2 reads');
          assert.deepEqual(active.codes, [13, 10, 3]);
          assert.deepEqual(active.starts.map(start => start.retry), [null, 'T1']);
          assert.equal(active.parallelFaultCalls.length, 2);
          assert.equal(active.staleRetries, 1);
          assert.equal(active.waitingForStaleRetry.length, 0);
          assert.equal(active.requests.filter(request => request.id === 'T1').length, 4);
          assert.equal(active.requests.filter(request => request.id === 'T2').length, 3);
          assert.deepEqual(returnedRevisions, [2, 2, 2], 'the stale stream must not contaminate the retried callback');
          assert.equal(active.commits, 1);
          assert.equal(active.writes, 1);
        } else if (scenario.name === 'readonly_aborted') {
          assert.equal(terminalCode, 10);
          assert.equal(active.callbacks, 1);
          assert.equal(active.reads, 2);
          assert.deepEqual(active.codes, [10]);
          assert.equal(active.commits, 0);
          assert.equal(active.writes, 0);
          assert.equal(active.rollbacks, 0);
          assert.equal(active.starts.length, 1);
          assert.deepEqual(active.requests.map(request => request.id), ['T1', 'T1']);
        } else {
          assert.equal(terminalCode, null);
          const callbackCount = scenario.kind === 'plain' ? 0
            : scenario.kind === 'partial' || scenario.name === 'lazy_start_aborted' ? 2 : 1;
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
        scenario: scenario.name, method: scenario.transport === 'query' ? 'RunQuery' : 'BatchGetDocuments',
        callbackAttempts: active.callbacks, rpcCount: active.reads,
        injectedCodes: active.codes, terminalCode, transactionStarts: active.starts,
        syntheticCommits: active.commits, syntheticWrites: active.writes, rollbacks: active.rollbacks,
        returnedRevisions, returnedDocumentIds, querySnapshotSizes, emptyResponses: active.emptyResponses,
        passed: assertion === null, assertion,
      });
    }
  } finally {
    server.forceShutdown();
    emit('server_closed', {endpoint, scenarios: scenarios.length, failures});
  }
  assert.equal(failures, 0, 'installed SDK transport regression failures');
}
