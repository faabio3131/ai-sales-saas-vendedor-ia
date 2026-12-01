import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ATENDE_LICENSE_APPLY_PATH, ATENDE_LICENSE_RECEIPT_PATH, ATENDE_LICENSE_MAX_BYTES,
  AtendeLicenseContractError, assertAtendeLicenseAdmissionWindow, assertAtendeLicenseHeaderScope,
  authenticateLicenseRequest, canonicalLicenseJson, hashLicenseBody, licenseRequestSignature,
  licenseResponseSignature, parseAtendeLicenseAck, parseAtendeLicenseApply, parseAtendeLicenseIdentity,
  parseAtendeLicenseReceipt, parseAtendeLicenseResult, sameAtendeLicenseScope,
  validateAtendeLicenseApply, validateAtendeLicenseResult, verifyLicenseResponseSignature,
} from '../src/commandLicense/contract';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/atende-license-contract-v1.json', import.meta.url), 'utf8'));
const raw = (value: unknown) => Buffer.from(canonicalLicenseJson(value), 'utf8');
const clone = <T>(value: T): T => structuredClone(value);
const signing = fixture.signing;
const now = Number(signing.identity.timestamp) * 1000;
const identity = { ...signing.identity, signature: signing.apply_signature };

describe('native C04 shared canonical contract', () => {
  it('matches independently generated canonical bytes, digests and both request signature vectors', () => {
    expect(canonicalLicenseJson(fixture.apply)).toBe(fixture.apply_wire);
    expect(hashLicenseBody(fixture.apply_wire)).toBe(fixture.apply_sha256);
    expect(parseAtendeLicenseApply(Buffer.from(fixture.apply_wire))).toEqual(fixture.apply);
    expect(parseAtendeLicenseReceipt(Buffer.from(fixture.receipt_query_wire))).toEqual(fixture.receipt_query);
    expect(parseAtendeLicenseAck(Buffer.from(fixture.ack_wire))).toEqual(fixture.ack);
    expect(licenseRequestSignature(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, identity, Buffer.from(fixture.apply_wire))).toBe(signing.apply_signature);
    expect(licenseRequestSignature(ATENDE_LICENSE_RECEIPT_PATH, signing.test_secret, identity, Buffer.from(fixture.receipt_query_wire))).toBe(signing.receipt_signature);
    expect(licenseResponseSignature(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, identity.nonce, 200, Buffer.from(fixture.result_wire))).toBe(signing.apply_response_signature);
    expect(licenseResponseSignature(ATENDE_LICENSE_RECEIPT_PATH, signing.test_secret, identity.nonce, 200, Buffer.from(fixture.receipt_result_wire))).toBe(signing.receipt_response_signature);
  });

  it('preserves ordered arrays but makes object insertion order irrelevant to canonical output', () => {
    expect(canonicalLicenseJson({ b: ['b', 'a'], a: { z: 2, c: 1 } })).toBe('{"a":{"c":1,"z":2},"b":["b","a"]}');
    expect(canonicalLicenseJson({ a: { c: 1, z: 2 }, b: ['b', 'a'] })).toBe(canonicalLicenseJson({ b: ['b', 'a'], a: { z: 2, c: 1 } }));
    expect(canonicalLicenseJson({ b: ['a', 'b'] })).not.toBe(canonicalLicenseJson({ b: ['b', 'a'] }));
  });

  it.each([
    ['unknown root field', (x: typeof fixture.apply) => { x.role = 'owner'; }],
    ['unknown nested grant field', (x: typeof fixture.apply) => { x.plan_binding.effectiveLimits = { aiActionsPerMonth: 999999 }; }],
    ['legacy product alias', (x: typeof fixture.apply) => { x.product_code = 'VENDEATENDEIA'; }],
    ['unknown schema', (x: typeof fixture.apply) => { x.schema_version += '.future'; }],
    ['nonzero current revision', (x: typeof fixture.apply) => { x.expected_revision = 1; }],
    ['extension revision', (x: typeof fixture.apply) => { x.revision = 2; }],
    ['adoption reference', (x: typeof fixture.apply) => { x.adoption_reference = 'existing'; }],
    ['expected existing projection', (x: typeof fixture.apply) => { x.expected_projection_sha256 = 'a'.repeat(64); }],
    ['unsafe generation', (x: typeof fixture.apply) => { x.scope.binding_generation = Number.MAX_SAFE_INTEGER + 1; }],
    ['zero mapping revision', (x: typeof fixture.apply) => { x.plan_binding.mapping_revision = 0; }],
    ['lowercase offer code', (x: typeof fixture.apply) => { x.plan_binding.offer_code = 'paid'; }],
    ['unknown native plan', (x: typeof fixture.apply) => { x.plan_binding.plan_code = 'UNLIMITED'; }],
    ['unbounded catalog identifier', (x: typeof fixture.apply) => { x.plan_binding.catalog_version = 'x'.repeat(129); }],
    ['unbounded local identifier', (x: typeof fixture.apply) => { x.scope.local_tenant_id = 'x'.repeat(129); }],
    ['path-bearing tenant identifier', (x: typeof fixture.apply) => { x.scope.local_tenant_id = '../other'; }],
    ['header newline identifier', (x: typeof fixture.apply) => { x.scope.command_tenant_id = 'org\nother'; }],
    ['non-UUID source', (x: typeof fixture.apply) => { x.scope.command_source_id = 'foreign'; }],
    ['malformed digest', (x: typeof fixture.apply) => { x.plan_binding.catalog_sha256 = 'A'.repeat(64); }],
    ['noncanonical time zone', (x: typeof fixture.apply) => { x.period_start = '2026-11-30T12:00:00.000+00:00'; }],
    ['impossible date normalization', (x: typeof fixture.apply) => { x.period_start = '2026-02-30T12:00:00.000Z'; }],
    ['empty period', (x: typeof fixture.apply) => { x.period_end = x.period_start; }],
    ['settlement expiration beyond fifteen minutes', (x: typeof fixture.apply) => { x.settlement_reference.expires_at = '2026-11-30T12:15:00.001Z'; }],
    ['empty settlement window', (x: typeof fixture.apply) => { x.settlement_reference.expires_at = x.settlement_reference.observed_at; }],
  ])('rejects %s without admitting another licensing operation', (_label, change) => {
    const changed = clone(fixture.apply); change(changed);
    expect(() => validateAtendeLicenseApply(changed)).toThrow(AtendeLicenseContractError);
  });

  it('accepts opaque organization/local IDs without confusing them with SQL UUID domains', () => {
    const changed = clone(fixture.apply);
    changed.scope.command_tenant_id = 'fm:organization.v1-tenant_zero';
    changed.scope.local_tenant_id = 'local:company.v1-1';
    expect(parseAtendeLicenseApply(raw(changed)).scope.command_tenant_id).toBe(changed.scope.command_tenant_id);
    changed.scope.customer_id = changed.scope.local_tenant_id;
    expect(() => validateAtendeLicenseApply(changed)).toThrow(AtendeLicenseContractError);
  });

  it.each([
    ['duplicate root key', () => fixture.apply_wire.replace('{', '{"revision":1,')],
    ['duplicate nested key', () => fixture.apply_wire.replace('"binding_generation":1', '"binding_generation":1,"binding_generation":1')],
    ['escaped key', () => fixture.apply_wire.replace('"revision"', '"revi\\u0073ion"')],
    ['pretty JSON', () => JSON.stringify(fixture.apply, null, 2)],
    ['trailing newline', () => fixture.apply_wire + '\n'],
    ['exponent integer', () => fixture.apply_wire.replace('"binding_generation":1', '"binding_generation":1e0')],
    ['negative zero', () => fixture.apply_wire.replace('"expected_revision":0', '"expected_revision":-0')],
    ['UTF-8 BOM', () => '\ufeff' + fixture.apply_wire],
  ])('rejects noncanonical wire representation: %s', (_label, make) => {
    expect(() => parseAtendeLicenseApply(Buffer.from(make()))).toThrow(AtendeLicenseContractError);
  });

  it('rejects invalid UTF-8, oversized input and invalid JSON values', () => {
    expect(() => parseAtendeLicenseApply(Buffer.from([0xc3, 0x28]))).toThrow(AtendeLicenseContractError);
    expect(() => parseAtendeLicenseApply(Buffer.alloc(ATENDE_LICENSE_MAX_BYTES + 1, 0x20))).toThrow(AtendeLicenseContractError);
    for (const value of [undefined, NaN, Infinity, -0, { missing: undefined }, new Date(), [, 1]]) {
      expect(() => canonicalLicenseJson(value)).toThrow(AtendeLicenseContractError);
    }
    const circular: Record<string, unknown> = {}; circular.self = circular;
    expect(() => canonicalLicenseJson(circular)).toThrow(AtendeLicenseContractError);
  });

  it('separates structural validity from the explicit time gate for a new grant', () => {
    const command = parseAtendeLicenseApply(Buffer.from(fixture.apply_wire));
    expect(() => assertAtendeLicenseAdmissionWindow(command, now)).not.toThrow();
    expect(() => assertAtendeLicenseAdmissionWindow(command, now - 1)).toThrow(/PERIOD_NOT_ACTIVE/);
    expect(() => assertAtendeLicenseAdmissionWindow(command, now + 15 * 60 * 1000)).toThrow(/SETTLEMENT_STALE/);
    expect(() => assertAtendeLicenseAdmissionWindow(command, Date.parse(command.period_end))).toThrow(/PERIOD_NOT_ACTIVE/);
    expect(parseAtendeLicenseAck(Buffer.from(fixture.ack_wire))).toEqual(fixture.ack);
    expect(parseAtendeLicenseApply(Buffer.from(fixture.apply_wire))).toEqual(command);
  });

  it('does not admit a future financial observation within an already-active period', () => {
    const changed = clone(fixture.apply);
    changed.period_start = '2026-11-29T12:00:00.000Z';
    expect(() => assertAtendeLicenseAdmissionWindow(validateAtendeLicenseApply(changed), now - 1)).toThrow(/SETTLEMENT_STALE/);
  });

  it('accepts historical ACK after generation rotation while preserving identity and current observation', () => {
    const result = clone(fixture.receipt_result);
    result.scope.binding_generation = 2;
    result.current = null;
    expect(parseAtendeLicenseResult(raw(result))).toEqual(result);
    expect(sameAtendeLicenseScope(result.scope, result.receipt.scope)).toBe(false);
    expect(sameAtendeLicenseScope(result.scope, result.receipt.scope, false)).toBe(true);
    result.scope.customer_id = '00000000-0000-4000-8000-000000009999';
    expect(() => validateAtendeLicenseResult(result)).toThrow(AtendeLicenseContractError);
  });

  it('requires a durable matching receipt and current projection for APPLIED', () => {
    expect(parseAtendeLicenseResult(Buffer.from(fixture.result_wire))).toEqual(fixture.result);
    for (const edit of [
      (x: typeof fixture.result) => { x.receipt = null; },
      (x: typeof fixture.result) => { x.current = null; },
      (x: typeof fixture.result) => { x.current.projection_sha256 = 'c'.repeat(64); },
      (x: typeof fixture.result) => { x.receipt.body_sha256 = 'c'.repeat(64); },
      (x: typeof fixture.result) => { x.scope.binding_generation = 2; },
    ]) {
      const changed = clone(fixture.result); edit(changed);
      expect(() => validateAtendeLicenseResult(changed)).toThrow(AtendeLicenseContractError);
    }
  });

  it('keeps NOT_FOUND distinct from a current or historical grant', () => {
    const result = { ...clone(fixture.result), result: 'NOT_FOUND', receipt: null, current: null };
    expect(parseAtendeLicenseResult(raw(result)).result).toBe('NOT_FOUND');
    expect(() => validateAtendeLicenseResult({ ...result, current: { revision: 0, projection_sha256: null } })).toThrow(AtendeLicenseContractError);
    expect(() => validateAtendeLicenseResult({ ...result, receipt: fixture.ack })).toThrow(AtendeLicenseContractError);
  });
});

describe('native C04 authenticated transcript', () => {
  it('authenticates the golden transcript and binds tenant/product/source to the body', () => {
    expect(() => authenticateLicenseRequest(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, identity, Buffer.from(fixture.apply_wire), now)).not.toThrow();
    expect(() => assertAtendeLicenseHeaderScope(identity, fixture.apply.scope)).not.toThrow();
    expect(() => assertAtendeLicenseHeaderScope({ ...identity, tenant: 'foreign-org' }, fixture.apply.scope)).toThrow(/AUTH_DENIED/);
  });

  it('accepts only the exact timestamp skew window', () => {
    for (const delta of [-300, 30]) {
      const changed = { ...identity, timestamp: String(Number(identity.timestamp) + delta) };
      changed.signature = licenseRequestSignature(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, changed, Buffer.from(fixture.apply_wire));
      expect(() => authenticateLicenseRequest(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, changed, Buffer.from(fixture.apply_wire), now)).not.toThrow();
    }
    for (const delta of [-301, 31]) {
      const changed = { ...identity, timestamp: String(Number(identity.timestamp) + delta) };
      changed.signature = licenseRequestSignature(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, changed, Buffer.from(fixture.apply_wire));
      expect(() => authenticateLicenseRequest(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, changed, Buffer.from(fixture.apply_wire), now)).toThrow(/AUTH_DENIED/);
    }
  });

  it('does not accept C08 signatures, cross-route replay or body tampering', () => {
    const readSignature = createHmac('sha256', signing.test_secret).update([
      'ATENDEVENDEIA-COMMAND-READ-V1', 'POST', '/internal/v1/command/read', identity.tenant,
      identity.product, identity.source, identity.keyId, identity.timestamp, identity.nonce, fixture.apply_sha256,
    ].join('\n')).digest('hex');
    expect(() => authenticateLicenseRequest(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, { ...identity, signature: readSignature }, Buffer.from(fixture.apply_wire), now)).toThrow(/AUTH_DENIED/);
    expect(() => authenticateLicenseRequest(ATENDE_LICENSE_RECEIPT_PATH, signing.test_secret, identity, Buffer.from(fixture.apply_wire), now)).toThrow(/AUTH_DENIED/);
    expect(() => authenticateLicenseRequest(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, identity, Buffer.from(fixture.apply_wire + ' '), now)).toThrow(/AUTH_DENIED/);
    expect(() => authenticateLicenseRequest(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, { ...identity, signature: 'a'.repeat(63) }, Buffer.from(fixture.apply_wire), now)).toThrow(/AUTH_DENIED/);
  });

  it('rejects duplicate header arrays and noncanonical timestamps', () => {
    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(identity)) headers['x-fm-command-' + (key === 'keyId' ? 'key-id' : key)] = value as string;
    expect(parseAtendeLicenseIdentity(headers)).toEqual(identity);
    expect(() => parseAtendeLicenseIdentity({ ...headers, 'x-fm-command-key-id': ['a', 'b'] })).toThrow(/AUTH_DENIED/);
    expect(() => parseAtendeLicenseIdentity({ ...headers, 'x-fm-command-timestamp': '0' + identity.timestamp })).toThrow(/AUTH_DENIED/);
    expect(() => parseAtendeLicenseIdentity({ ...headers, 'x-fm-command-source': 'another,source' })).toThrow(/AUTH_DENIED/);
  });

  it('binds replies to path, nonce, HTTP status and exact bytes before parsing', () => {
    const body = Buffer.from(fixture.result_wire);
    expect(() => verifyLicenseResponseSignature(ATENDE_LICENSE_APPLY_PATH, signing.test_secret, identity.nonce, 200, body, signing.apply_response_signature)).not.toThrow();
    for (const [path, nonce, status, bytes] of [
      [ATENDE_LICENSE_RECEIPT_PATH, identity.nonce, 200, body],
      [ATENDE_LICENSE_APPLY_PATH, 'f'.repeat(32), 200, body],
      [ATENDE_LICENSE_APPLY_PATH, identity.nonce, 201, body],
      [ATENDE_LICENSE_APPLY_PATH, identity.nonce, 200, Buffer.from(fixture.receipt_result_wire)],
    ] as const) {
      expect(() => verifyLicenseResponseSignature(path, signing.test_secret, nonce, status, bytes, signing.apply_response_signature)).toThrow(/RESPONSE_AUTH_DENIED/);
    }
  });
});
