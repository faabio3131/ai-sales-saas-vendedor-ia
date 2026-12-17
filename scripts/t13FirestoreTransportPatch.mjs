import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Install-time source patch only. No runtime hooks or alternative retry policy.
const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const manifestFile = 'patches/firestore-9.4.1-transaction-read.json';
const expectedId = 'firestore-9.4.1-transaction-read';
const upstreamIssue = 'https://github.com/googleapis/google-cloud-node/issues/9693';
const sha256 = value => createHash('sha256').update(value).digest('hex');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function checkedFile(base, relative) {
  check(typeof relative === 'string' && relative.length > 0 && !path.isAbsolute(relative), 'Expected a relative file path');
  const absolute = path.resolve(base, relative);
  check(absolute.startsWith(`${base}${path.sep}`), `Path escapes its declared root: ${relative}`);
  check(fs.lstatSync(absolute).isFile() && fs.realpathSync(absolute) === absolute, `Expected a regular, non-symlinked file: ${relative}`);
  return absolute;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function checkHash(value, expected, label) {
  check(typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected), `Invalid SHA256 in manifest: ${label}`);
  check(sha256(value) === expected, `SHA256 mismatch: ${label}`);
}

function verifyPackage(record, lock) {
  const lockPath = `node_modules/${record.name}`;
  check(record.lockPath === undefined || record.lockPath === lockPath, `Unexpected lock path: ${record.name}`);
  const locked = lock.packages?.[lockPath];
  for (const field of ['version', 'resolved', 'integrity']) {
    check(typeof record[field] === 'string' && locked?.[field] === record[field], `Locked ${field} mismatch: ${record.name}`);
  }
  const packageRoot = path.resolve(root, lockPath);
  const packageFile = checkedFile(root, `${lockPath}/package.json`);
  const installed = readJson(packageFile);
  check(installed.name === record.name && installed.version === record.version, `Installed package mismatch: ${record.name}`);
  return { root: packageRoot, require: createRequire(packageFile) };
}

function verifyResolution(from, dependency, packages) {
  const resolved = fs.realpathSync(from.resolve(dependency));
  check(resolved.startsWith(`${packages.get(dependency).root}${path.sep}`), `Unexpected dependency copy: ${dependency}`);
}

// Deliberately accept only each patch's one-file, one-hunk unified diff. Both
// source hashes must match; a changed dependency requires a reviewed new patch.
function applyHunk(source, patch, target, reverse = false) {
  const lines = patch.split('\n');
  check(lines.pop() === '', 'Patch must end in a newline');
  check(lines[0] === `--- a/${target}` && lines[1] === `+++ b/${target}`, 'Unexpected patch target');
  const hunk = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[2]);
  check(hunk !== null, 'Expected exactly one counted patch hunk');
  const body = lines.slice(3);
  check(body.length > 0 && body.every(line => [' ', '+', '-'].includes(line[0])), 'Invalid or additional patch hunk');
  const before = body.filter(line => line[0] !== '+').map(line => line.slice(1));
  const after = body.filter(line => line[0] !== '-').map(line => line.slice(1));
  check(before.length === Number(hunk[2]) && after.length === Number(hunk[4]), 'Patch line counts mismatch');
  const offset = Number(hunk[reverse ? 3 : 1]) - 1;
  const oldLines = reverse ? after : before;
  const newLines = reverse ? before : after;
  const sourceLines = source.split('\n');
  check(offset >= 0 && offset + oldLines.length <= sourceLines.length, 'Patch offset out of bounds');
  check(oldLines.every((line, index) => sourceLines[offset + index] === line), 'Patch context mismatch');
  return [...sourceLines.slice(0, offset), ...newLines, ...sourceLines.slice(offset + oldLines.length)].join('\n');
}

function atomicReplace(file, before, after) {
  const temporary = `${file}.t13-${process.pid}-${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, after, { flag: 'wx', mode: fs.statSync(file).mode & 0o777 });
    checkHash(fs.readFileSync(file), sha256(before), 'target changed during patch application');
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function run(mode) {
  const manifest = readJson(checkedFile(root, manifestFile));
  check(manifest.schemaVersion === 2 && manifest.id === expectedId, 'Unexpected patch manifest');
  check(
    manifest.source?.kind === 'repository-maintained-source-patch' &&
      manifest.source.issueUrl === upstreamIssue && manifest.source.packageUrl === manifest.package?.resolved,
    'Unexpected Firestore patch provenance',
  );
  check(manifest.package?.name === '@google-cloud/firestore' && manifest.package.version === '9.4.1', 'Unexpected patched package');
  check(manifest.target?.file === 'build/src/index.js', 'Unexpected patched source file');
  check(manifest.patch?.file === `patches/${expectedId}.patch`, 'Unexpected patch artifact');
  check(manifest.settlement?.target?.file === 'build/src/transaction.js', 'Unexpected settlement source file');
  check(manifest.settlement?.patch?.file === 'patches/firestore-9.4.1-transaction-settlement.patch', 'Unexpected settlement patch artifact');
  const records = [manifest, manifest.settlement].map(record => {
    const patch = fs.readFileSync(checkedFile(root, record.patch.file), 'utf8');
    checkHash(patch, record.patch.sha256, record.patch.file);
    return {...record, diff: patch};
  });
  const lock = readJson(checkedFile(root, 'package-lock.json'));
  const graph = manifest.dependencyGraph;
  const graphNames = ['@google-cloud/firestore-api', 'google-gax', 'retry-request', '@grpc/grpc-js', 'firebase-admin'];
  check(Array.isArray(graph) && graph.length === graphNames.length && graph.every((record, index) => record.name === graphNames[index]), 'Unexpected dependency graph');
  const packages = new Map([manifest.package, ...graph].map(record => [record.name, verifyPackage(record, lock)]));
  const rootRequire = createRequire(path.join(root, 'package.json'));
  for (const name of packages.keys()) verifyResolution(rootRequire, name, packages);
  for (const [from, dependency] of [
    ['firebase-admin', '@google-cloud/firestore'],
    ['@google-cloud/firestore', '@google-cloud/firestore-api'],
    ['@google-cloud/firestore', 'google-gax'],
    ['@google-cloud/firestore-api', 'google-gax'],
    ['google-gax', 'retry-request'],
    ['google-gax', '@grpc/grpc-js'],
  ]) verifyResolution(packages.get(from).require, dependency, packages);
  verifyResolution(createRequire(rootRequire.resolve('firebase-admin/firestore')), '@google-cloud/firestore', packages);

  const packageRoot = packages.get(manifest.package.name).root;
  const invariantNames = [
    'package.json',
    'build/src/document-reader.js',
    'build/src/reference/query.js',
    'build/src/reference/query-util.js',
  ];
  check(Array.isArray(manifest.unchangedFiles) && manifest.unchangedFiles.length === invariantNames.length && manifest.unchangedFiles.every((record, index) => record.file === invariantNames[index]), 'Unexpected invariant files');
  for (const record of manifest.unchangedFiles) {
    checkHash(fs.readFileSync(checkedFile(packageRoot, record.file)), record.sha256, record.file);
  }
  // Qualify every source before writing any of them. An interrupted installation
  // may resume only when each file is an exact original or exact patched source.
  const changes = records.map(record => {
    const target = checkedFile(packageRoot, record.target.file);
    const source = fs.readFileSync(target, 'utf8');
    const targetInPatch = `node_modules/${manifest.package.name}/${record.target.file}`;
    if (sha256(source) === record.target.afterSha256) {
      checkHash(applyHunk(source, record.diff, targetInPatch, true), record.target.beforeSha256, `reverse patch source: ${record.target.file}`);
      return {record, target, source, patched: source};
    }
    check(mode === '--apply', 'Installed Firestore source is not the verified patched version; run npm ci');
    checkHash(source, record.target.beforeSha256, `unmodified Firestore source: ${record.target.file}`);
    const patched = applyHunk(source, record.diff, targetInPatch);
    checkHash(patched, record.target.afterSha256, `patched Firestore source: ${record.target.file}`);
    return {record, target, source, patched};
  });
  let action = 'verified';
  for (const {record, target, source, patched} of changes) {
    if (source !== patched) {
      atomicReplace(target, source, patched);
      action = 'applied';
    }
    checkHash(fs.readFileSync(target), record.target.afterSha256, `installed Firestore source: ${record.target.file}`);
  }
  const report = { event: 'FIRESTORE_TRANSPORT_PATCH', action, id: manifest.id, issueUrl: upstreamIssue, package: `${manifest.package.name}@${manifest.package.version}`, sha256: manifest.target.afterSha256, settlementSha256: manifest.settlement.target.afterSha256 };
  console.log(JSON.stringify(report));
  return report;
}

export function verifyInstalledPatch() {
  return run('--verify');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const [mode, ...extra] = process.argv.slice(2);
    check(extra.length === 0 && ['--apply', '--verify'].includes(mode), 'Usage: node scripts/t13FirestoreTransportPatch.mjs --apply|--verify');
    run(mode);
  } catch (error) {
    console.error(`FIRESTORE_TRANSPORT_PATCH_FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
