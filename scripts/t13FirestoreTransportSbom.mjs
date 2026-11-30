// Keep the package identity and describe the installed derivative using the
// CycloneDX pedigree. The registry tarball hash belongs to its upstream ancestor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyInstalledPatch} from './t13FirestoreTransportPatch.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
assert.equal(process.argv.length, 3, 'usage: node scripts/t13FirestoreTransportSbom.mjs <sbom.json>');
verifyInstalledPatch();
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'patches/firestore-9.4.1-transaction-read.json'), 'utf8'));
const file = path.resolve(process.argv[2]);
const bom = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.equal(bom.bomFormat, 'CycloneDX');
assert.equal(bom.specVersion, '1.5', 'review pedigree serialization when npm changes the SBOM schema');
const matches = (bom.components || []).filter(component =>
  component.version === manifest.package.version &&
  (component.name === manifest.package.name ||
    `${component.group}/${component.name}` === manifest.package.name));
assert.equal(matches.length, 1, 'SBOM must identify exactly one qualified Firestore component');
const prefix = 'atendevende:source-patch:';
const values = {
  id: manifest.id,
  origin: manifest.source.kind,
  upstream: manifest.source.issueUrl,
  manifest: 'patches/firestore-9.4.1-transaction-read.json',
  'diff-sha256': manifest.patch.sha256,
  target: manifest.target.file,
  'original-file-sha256': manifest.target.beforeSha256,
  'installed-file-sha256': manifest.target.afterSha256,
  'settlement-diff-sha256': manifest.settlement.patch.sha256,
  'settlement-target': manifest.settlement.target.file,
  'settlement-original-file-sha256': manifest.settlement.target.beforeSha256,
  'settlement-installed-file-sha256': manifest.settlement.target.afterSha256,
  'original-package-integrity': manifest.package.integrity,
};
for (const value of Object.values(values)) assert.equal(typeof value, 'string');
const component = matches[0];
const previousId = component.properties?.find(property => property.name === prefix + 'id')?.value;
if (previousId) {
  assert.equal(previousId, manifest.id, 'conflicting source patch annotation');
  assert.equal(component.properties.find(property => property.name === prefix + 'diff-sha256')?.value,
    manifest.patch.sha256, 'regenerate a stale SBOM before annotating a different patch');
  assert.equal(component.properties.find(property => property.name === prefix + 'settlement-diff-sha256')?.value,
    manifest.settlement.patch.sha256, 'regenerate a stale SBOM before annotating a different settlement patch');
}
assert(manifest.package.integrity.startsWith('sha512-'));
const upstreamHashes = [{
  alg: 'SHA-512',
  content: Buffer.from(manifest.package.integrity.slice('sha512-'.length), 'base64').toString('hex'),
}];
if (component.hashes) assert.deepEqual(component.hashes, upstreamHashes, 'unexpected npm package hash');
else assert(previousId, 'unannotated npm component must contain its registry tarball hash');
const ancestor = {
  type: component.type,
  ...(component.group ? {group: component.group} : {}),
  name: component.name,
  version: component.version,
  purl: component.purl,
  hashes: upstreamHashes,
  externalReferences: [{type: 'distribution', url: manifest.package.resolved}],
  ...(component.licenses ? {licenses: component.licenses} : {}),
};
const diffs = [manifest.patch, manifest.settlement.patch].map(patch => fs.readFileSync(path.join(root, patch.file), 'utf8'));
const pedigree = component.pedigree ||= {};
pedigree.ancestors = (pedigree.ancestors || []).filter(item =>
  !(item.purl === ancestor.purl && JSON.stringify(item.hashes) === JSON.stringify(upstreamHashes)));
pedigree.ancestors.push(ancestor);
pedigree.patches = (pedigree.patches || []).filter(item => !diffs.includes(item.diff?.text?.content));
pedigree.patches.push(...diffs.map(diff => ({type: 'unofficial', diff: {text: {contentType: 'text/plain', content: diff}}})));
const note = 'Repository-maintained source patch ' + manifest.id + '. ' + manifest.scope;
if (!pedigree.notes?.includes(note)) pedigree.notes = pedigree.notes ? pedigree.notes + '\n' + note : note;
delete component.hashes;
component.externalReferences = (component.externalReferences || []).filter(reference =>
  !(reference.type === 'distribution' && reference.url === manifest.package.resolved));
component.properties = (component.properties || []).filter(property => !property.name.startsWith(prefix));
component.properties.push(...Object.entries(values).map(([name, value]) => ({name: prefix + name, value})));
fs.writeFileSync(file, JSON.stringify(bom, null, 2) + '\n');
console.log('t13_firestore_transport_sbom_annotated:' + manifest.id);
