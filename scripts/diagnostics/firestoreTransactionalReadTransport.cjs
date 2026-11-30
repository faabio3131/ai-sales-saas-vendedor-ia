// Diagnostic only. Never preload in the application or a production environment.
// Compare the existing transport with transaction-bound BatchGetDocuments/RunQuery overrides.
// The SDK still owns the transaction lifecycle, rollback, retry codes and attempts.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8089');
assert.equal(process.env.FIREBASE_PROJECT_ID, 'demo-atendevende-t10');
assert(!process.env.GOOGLE_APPLICATION_CREDENTIALS);
const mode = process.env.DIAG_TRANSPORT_MODE;
assert(['default', 'candidate'].includes(mode), 'explicit diagnostic arm required');

function installedVersion(name) {
  let dir = path.dirname(require.resolve(name));
  for (;;) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file)) {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (pkg.name === name) return pkg.version;
    }
    const parent = path.dirname(dir);
    assert.notEqual(parent, dir, `package metadata missing: ${name}`);
    dir = parent;
  }
}
const versions = {
  '@google-cloud/firestore': '9.4.1',
  '@google-cloud/firestore-api': '0.7.1',
  'google-gax': '6.17.0',
  'retry-request': '9.1.0',
  '@grpc/grpc-js': '1.14.7',
};
for (const [name, version] of Object.entries(versions)) {
  assert.equal(installedVersion(name), version, `unreviewed dependency: ${name}`);
}

const started = performance.now();
let sequence = 0;
const transactions = new Map();
const documents = new Map();
const queries = new Map();
function alias(map, value, prefix) {
  if (value === undefined || value === null || value.length === 0) return null;
  const key = typeof value === 'string' ? value : Buffer.from(value).toString('base64');
  if (!map.has(key)) map.set(key, `${prefix}${map.size + 1}`);
  return map.get(key);
}
function trace(event, detail = {}) {
  console.log('TRANSPORT_TRACE ' + JSON.stringify({
    mode, event, pid: process.pid, ms: Math.round(performance.now() - started), ...detail,
  }));
}

// Observe gRPC invocations below GAX/retry-request. Wrapping emit avoids adding
// a data listener or switching a paused stream into flowing mode. No payloads,
// credentials, raw document paths or raw transaction identifiers are logged.
// gRPC generated clients capture their request methods during module loading.
// Use its callInvocationTransformer hook instead of replacing those methods.
function observeCall(properties) {
  const method = {
    '/google.firestore.v1.Firestore/BatchGetDocuments': 'batchGetDocuments',
    '/google.firestore.v1.Firestore/RunQuery': 'runQuery',
  }[properties.methodDefinition.path];
  if (!method) return properties;
  const request = properties.argument;
  const stream = properties.call;
  const rpc = ++sequence;
  let headers = false;
  let responses = 0;
  trace('rpc_start', {
    rpc, method,
    transaction: alias(transactions, request.transaction, 'T'),
    retryTransaction: alias(transactions, request.newTransaction?.readWrite?.retryTransaction, 'T'),
    newTransaction: request.newTransaction ? Object.keys(request.newTransaction) : null,
    readTime: !!request.readTime,
    documents: (request.documents || []).map(doc => alias(documents, doc, 'D')),
    parent: alias(documents, request.parent, 'D'),
    query: request.structuredQuery ? alias(queries, JSON.stringify(request.structuredQuery), 'Q') : null,
  });
  const originalEmit = stream.emit;
  stream.emit = function (event, ...args) {
    if (event === 'metadata') headers = true;
    if (event === 'data') {
      responses++;
      if (args[0]?.transaction?.length) {
        trace('transaction_received', {rpc, method, transaction: alias(transactions, args[0].transaction, 'T')});
      }
    }
    if (event === 'error' || event === 'status') {
      trace(`rpc_${event}`, {rpc, method, code: args[0]?.code, headers, responses});
    }
    return originalEmit.call(this, event, ...args);
  };
  return properties;
}
const {GrpcClient} = require('google-gax');
const originalCreateStub = GrpcClient.prototype.createStub;
GrpcClient.prototype.createStub = function (service, options, customServicePath) {
  const previousTransformer = options['grpc.callInvocationTransformer'];
  return originalCreateStub.call(this, service, {
    ...options,
    'grpc.callInvocationTransformer': function (properties) {
      return observeCall(previousTransformer ? previousTransformer.call(this, properties) : properties);
    },
  }, customServicePath);
};

// This prototype interception is an experimental seam, not a supported high-level
// Firestore setting. Calling the generated API with CallOptions is supported;
// intercepting high-level SDK calls this way must not be promoted implicitly.
const {v1} = require('@google-cloud/firestore-api');
assert.equal(require('@google-cloud/firestore').v1.FirestoreClient, v1.FirestoreClient,
  'diagnostic must intercept the generated client actually used by Firestore');
for (const method of ['batchGetDocuments', 'runQuery']) {
  const original = v1.FirestoreClient.prototype[method];
  v1.FirestoreClient.prototype[method] = function (request, options) {
    const database = 'projects/demo-atendevende-t10/databases/(default)';
    if (method === 'batchGetDocuments') assert.equal(request.database, database);
    else assert(request.parent === `${database}/documents` || request.parent.startsWith(`${database}/documents/`));
    assert.equal(this._opts.servicePath, '127.0.0.1');
    assert.equal(Number(this._opts.port), 8089);
    assert(!this._opts.fallback, 'legacy gRPC transport required');
    assert(!this._opts.gaxServerStreamingRetries, 'alternative GAX retry engine excluded');
    if (mode === 'candidate' && (request.transaction?.length || request.newTransaction)) {
      options = {
        ...options,
        retryRequestOptions: {...options?.retryRequestOptions, noResponseRetries: 0},
      };
      trace('scoped_override', {
        method,
        transaction: alias(transactions, request.transaction, 'T'),
        newTransaction: request.newTransaction ? Object.keys(request.newTransaction) : null,
      });
    }
    return original.call(this, request, options);
  };
}

module.exports = {getObservedRpcCount: () => sequence};
process.once('exit', () => trace('observer_summary', {rpcCount: sequence}));
trace('installed', {versions, node: process.version});
