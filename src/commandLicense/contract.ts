import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** Native C04 wire contract. Keep this file byte-identical in both repositories.
 * It admits only the first paid grant into a tenant without a subscription.
 * Structural validation never consults a clock, a database or the network. */
export const ATENDE_LICENSE_APPLY_PATH = '/internal/v1/command/licenses/apply';
export const ATENDE_LICENSE_RECEIPT_PATH = '/internal/v1/command/licenses/receipt';
export const ATENDE_LICENSE_APPLY_SCHEMA = 'atendevendeia.command.license.apply.v1';
export const ATENDE_LICENSE_RECEIPT_SCHEMA = 'atendevendeia.command.license.receipt.v1';
export const ATENDE_LICENSE_ACK_SCHEMA = 'atendevendeia.command.license.response.v1';
export const ATENDE_LICENSE_RESULT_SCHEMA = 'atendevendeia.command.license.result.v1';
export const ATENDE_LICENSE_PRODUCT_CODE = 'ATENDEVENDEIA';
export const ATENDE_LICENSE_MAX_BYTES = 16_384;
export const ATENDE_LICENSE_SETTLEMENT_MAX_AGE_MS = 15 * 60 * 1000;
export const ATENDE_LICENSE_PLAN_CODES = ['BASIC', 'STANDARD', 'PRO', 'PREMIUM'] as const;
export type AtendeLicensePlanCode = typeof ATENDE_LICENSE_PLAN_CODES[number];
export type AtendeLicensePath = typeof ATENDE_LICENSE_APPLY_PATH | typeof ATENDE_LICENSE_RECEIPT_PATH;

export interface AtendeLicenseScope {
  readonly command_tenant_id: string;
  readonly command_product_id: string;
  readonly command_source_id: string;
  readonly customer_id: string;
  readonly customer_binding_id: string;
  readonly subscription_id: string;
  readonly local_tenant_id: string;
  readonly write_binding_id: string;
  readonly binding_generation: number;
}
export interface AtendeLicensePlanBinding {
  readonly mapping_id: string;
  readonly mapping_revision: number;
  readonly offer_code: string;
  readonly offer_revision: number;
  readonly plan_code: AtendeLicensePlanCode;
  readonly catalog_version: string;
  readonly catalog_sha256: string;
}
export interface AtendeLicenseSettlementReference {
  readonly evidence_id: string;
  readonly invoice_id: string;
  readonly observed_at: string;
  readonly expires_at: string;
}
export interface AtendeLicenseApplyCommand {
  readonly schema_version: typeof ATENDE_LICENSE_APPLY_SCHEMA;
  readonly product_code: typeof ATENDE_LICENSE_PRODUCT_CODE;
  readonly command_id: string;
  readonly license_id: string;
  readonly scope: AtendeLicenseScope;
  readonly revision: 1;
  readonly expected_revision: 0;
  readonly expected_projection_sha256: null;
  readonly adoption_reference: null;
  readonly plan_binding: AtendeLicensePlanBinding;
  readonly period_start: string;
  readonly period_end: string;
  readonly settlement_reference: AtendeLicenseSettlementReference;
}
export interface AtendeLicenseReceiptQuery {
  readonly schema_version: typeof ATENDE_LICENSE_RECEIPT_SCHEMA;
  readonly product_code: typeof ATENDE_LICENSE_PRODUCT_CODE;
  readonly command_id: string;
  readonly body_sha256: string;
  readonly scope: AtendeLicenseScope;
}
/** The durable receipt proves a historical application, not current validity. */
export interface AtendeLicenseAck {
  readonly schema_version: typeof ATENDE_LICENSE_ACK_SCHEMA;
  readonly scope: AtendeLicenseScope;
  readonly command_id: string;
  readonly body_sha256: string;
  readonly license_id: string;
  readonly revision: 1;
  readonly applied_at: string;
  readonly projection_sha256: string;
}
export interface AtendeLicenseCurrentObservation {
  readonly revision: number;
  readonly projection_sha256: string | null;
}
export interface AtendeLicenseResult {
  readonly schema_version: typeof ATENDE_LICENSE_RESULT_SCHEMA;
  readonly result: 'APPLIED' | 'ALREADY_APPLIED' | 'NOT_FOUND';
  /** Current authorized request scope; the receipt retains its original generation. */
  readonly scope: AtendeLicenseScope;
  readonly command_id: string;
  readonly body_sha256: string;
  readonly receipt: AtendeLicenseAck | null;
  /** Null means unavailable/inconsistent, never proof that no subscription exists. */
  readonly current: AtendeLicenseCurrentObservation | null;
}
export interface AtendeLicenseIdentity {
  readonly tenant: string;
  readonly product: string;
  readonly source: string;
  readonly keyId: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly signature: string;
}

export class AtendeLicenseContractError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code);
    this.name = 'AtendeLicenseContractError';
  }
}
function fail(code = 'ATENDE_LICENSE_SCHEMA_INVALID', status = 400): never {
  throw new AtendeLicenseContractError(code, status);
}
export function isAtendeLicenseUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}
export function isAtendeLicenseId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}
export function isAtendeLicenseSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
export function isAtendeLicenseIso(value: unknown): value is string {
  return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return fail();
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail();
}
function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
const scopeKeys = ['command_tenant_id', 'command_product_id', 'command_source_id', 'customer_id',
  'customer_binding_id', 'subscription_id', 'local_tenant_id', 'write_binding_id', 'binding_generation'] as const;
const stableScopeKeys = scopeKeys.filter(key => key !== 'binding_generation');

export function validateAtendeLicenseScope(value: unknown): AtendeLicenseScope {
  const scope = object(value);
  exact(scope, scopeKeys);
  if (!stableScopeKeys.filter(key => key !== 'local_tenant_id' && key !== 'command_tenant_id').every(key => isAtendeLicenseUuid(scope[key])) ||
      !isAtendeLicenseId(scope.command_tenant_id) || !isAtendeLicenseId(scope.local_tenant_id) || !positiveInteger(scope.binding_generation)) fail();
  return value as AtendeLicenseScope;
}
export function sameAtendeLicenseScope(left: AtendeLicenseScope, right: AtendeLicenseScope, includeGeneration = true): boolean {
  return (includeGeneration ? scopeKeys : stableScopeKeys).every(key => left[key] === right[key]);
}
export function validateAtendeLicensePlanBinding(value: unknown): AtendeLicensePlanBinding {
  const plan = object(value);
  exact(plan, ['mapping_id', 'mapping_revision', 'offer_code', 'offer_revision', 'plan_code', 'catalog_version', 'catalog_sha256']);
  if (!isAtendeLicenseUuid(plan.mapping_id) || !positiveInteger(plan.mapping_revision) ||
      typeof plan.offer_code !== 'string' || !/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(plan.offer_code) ||
      !positiveInteger(plan.offer_revision) || !ATENDE_LICENSE_PLAN_CODES.includes(plan.plan_code as AtendeLicensePlanCode) ||
      !isAtendeLicenseId(plan.catalog_version) || !isAtendeLicenseSha256(plan.catalog_sha256)) fail();
  return value as AtendeLicensePlanBinding;
}
export function validateAtendeLicenseSettlementReference(value: unknown): AtendeLicenseSettlementReference {
  const settlement = object(value);
  exact(settlement, ['evidence_id', 'invoice_id', 'observed_at', 'expires_at']);
  if (!isAtendeLicenseUuid(settlement.evidence_id) || !isAtendeLicenseUuid(settlement.invoice_id) ||
      !isAtendeLicenseIso(settlement.observed_at) || !isAtendeLicenseIso(settlement.expires_at)) fail();
  const duration = Date.parse(settlement.expires_at as string) - Date.parse(settlement.observed_at as string);
  if (duration <= 0 || duration > ATENDE_LICENSE_SETTLEMENT_MAX_AGE_MS) fail();
  return value as AtendeLicenseSettlementReference;
}
export function validateAtendeLicenseApply(value: unknown): AtendeLicenseApplyCommand {
  const command = object(value);
  exact(command, ['schema_version', 'product_code', 'command_id', 'license_id', 'scope', 'revision', 'expected_revision',
    'expected_projection_sha256', 'adoption_reference', 'plan_binding', 'period_start', 'period_end', 'settlement_reference']);
  if (command.schema_version !== ATENDE_LICENSE_APPLY_SCHEMA || command.product_code !== ATENDE_LICENSE_PRODUCT_CODE ||
      !isAtendeLicenseUuid(command.command_id) || !isAtendeLicenseUuid(command.license_id) || command.revision !== 1 ||
      command.expected_revision !== 0 || Object.is(command.expected_revision, -0) || command.expected_projection_sha256 !== null ||
      command.adoption_reference !== null || !isAtendeLicenseIso(command.period_start) || !isAtendeLicenseIso(command.period_end) ||
      Date.parse(command.period_start as string) >= Date.parse(command.period_end as string)) fail();
  validateAtendeLicenseScope(command.scope);
  validateAtendeLicensePlanBinding(command.plan_binding);
  validateAtendeLicenseSettlementReference(command.settlement_reference);
  return value as AtendeLicenseApplyCommand;
}
export function validateAtendeLicenseReceipt(value: unknown): AtendeLicenseReceiptQuery {
  const query = object(value);
  exact(query, ['schema_version', 'product_code', 'command_id', 'body_sha256', 'scope']);
  if (query.schema_version !== ATENDE_LICENSE_RECEIPT_SCHEMA || query.product_code !== ATENDE_LICENSE_PRODUCT_CODE ||
      !isAtendeLicenseUuid(query.command_id) || !isAtendeLicenseSha256(query.body_sha256)) fail();
  validateAtendeLicenseScope(query.scope);
  return value as AtendeLicenseReceiptQuery;
}
export function validateAtendeLicenseAck(value: unknown): AtendeLicenseAck {
  const ack = object(value);
  exact(ack, ['schema_version', 'scope', 'command_id', 'body_sha256', 'license_id', 'revision', 'applied_at', 'projection_sha256']);
  if (ack.schema_version !== ATENDE_LICENSE_ACK_SCHEMA || !isAtendeLicenseUuid(ack.command_id) ||
      !isAtendeLicenseUuid(ack.license_id) || !isAtendeLicenseSha256(ack.body_sha256) || ack.revision !== 1 ||
      !isAtendeLicenseIso(ack.applied_at) || !isAtendeLicenseSha256(ack.projection_sha256)) fail();
  validateAtendeLicenseScope(ack.scope);
  return value as AtendeLicenseAck;
}
export function validateAtendeLicenseResult(value: unknown): AtendeLicenseResult {
  const result = object(value);
  exact(result, ['schema_version', 'result', 'scope', 'command_id', 'body_sha256', 'receipt', 'current']);
  if (result.schema_version !== ATENDE_LICENSE_RESULT_SCHEMA ||
      !['APPLIED', 'ALREADY_APPLIED', 'NOT_FOUND'].includes(result.result as string) ||
      !isAtendeLicenseUuid(result.command_id) || !isAtendeLicenseSha256(result.body_sha256)) fail();
  const scope = validateAtendeLicenseScope(result.scope);
  if (result.result === 'NOT_FOUND') {
    if (result.receipt !== null || result.current !== null) fail();
  } else {
    const ack = validateAtendeLicenseAck(result.receipt);
    if (ack.command_id !== result.command_id || ack.body_sha256 !== result.body_sha256 ||
        !sameAtendeLicenseScope(scope, ack.scope, result.result === 'APPLIED')) fail();
  }
  if (result.current !== null) {
    const current = object(result.current);
    exact(current, ['revision', 'projection_sha256']);
    if (!Number.isSafeInteger(current.revision) || Number(current.revision) < 0 || Object.is(current.revision, -0) ||
        (current.revision === 0 ? current.projection_sha256 !== null : !isAtendeLicenseSha256(current.projection_sha256))) fail();
  }
  if (result.result === 'APPLIED') {
    const ack = result.receipt as AtendeLicenseAck, current = result.current as AtendeLicenseCurrentObservation | null;
    if (!current || current.revision !== ack.revision || current.projection_sha256 !== ack.projection_sha256) fail();
  }
  return value as AtendeLicenseResult;
}

/** Sorted object keys, ordered arrays, safe integers, no coercion or toJSON.
 * Requests must equal these bytes exactly; duplicate/escaped keys, whitespace,
 * alternate number encodings and UTF-8 BOMs therefore cannot be admitted. */
export function canonicalLicenseJson(value: unknown): string {
  const active = new Set<object>();
  const encode = (item: unknown, depth: number): string => {
    if (depth > 32) return fail('ATENDE_LICENSE_WIRE_INVALID');
    if (item === null) return 'null';
    if (typeof item === 'string' || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'number') {
      if (!Number.isSafeInteger(item) || Object.is(item, -0)) return fail('ATENDE_LICENSE_WIRE_INVALID');
      return JSON.stringify(item);
    }
    if (typeof item !== 'object' || active.has(item)) return fail('ATENDE_LICENSE_WIRE_INVALID');
    active.add(item);
    try {
      if (Array.isArray(item)) {
        if (Object.keys(item).length !== item.length) return fail('ATENDE_LICENSE_WIRE_INVALID');
        return '[' + item.map(child => encode(child, depth + 1)).join(',') + ']';
      }
      const record = object(item);
      return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + encode(record[key], depth + 1)).join(',') + '}';
    } finally { active.delete(item); }
  };
  return encode(value, 0);
}
export function hashLicenseBody(raw: Uint8Array | string): string {
  return createHash('sha256').update(raw).digest('hex');
}
function parseCanonical<T>(raw: Uint8Array, validate: (value: unknown) => T): T {
  if (!(raw instanceof Uint8Array) || raw.byteLength < 2 || raw.byteLength > ATENDE_LICENSE_MAX_BYTES) return fail('ATENDE_LICENSE_WIRE_INVALID');
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)); }
  catch { return fail('ATENDE_LICENSE_WIRE_INVALID'); }
  const parsed = validate(value), canonical = Buffer.from(canonicalLicenseJson(parsed), 'utf8');
  if (!Buffer.from(raw).equals(canonical)) return fail('ATENDE_LICENSE_WIRE_INVALID');
  return parsed;
}
export const parseAtendeLicenseApply = (raw: Uint8Array): AtendeLicenseApplyCommand => parseCanonical(raw, validateAtendeLicenseApply);
export const parseAtendeLicenseReceipt = (raw: Uint8Array): AtendeLicenseReceiptQuery => parseCanonical(raw, validateAtendeLicenseReceipt);
export const parseAtendeLicenseAck = (raw: Uint8Array): AtendeLicenseAck => parseCanonical(raw, validateAtendeLicenseAck);
export const parseAtendeLicenseResult = (raw: Uint8Array): AtendeLicenseResult => parseCanonical(raw, validateAtendeLicenseResult);

/** Call only for a NEW grant, after the durable inbox lookup. Historical ACKs
 * remain valid when their original grant window or settlement proof expires. */
export function assertAtendeLicenseAdmissionWindow(command: AtendeLicenseApplyCommand, nowMs: number): void {
  validateAtendeLicenseApply(command);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) fail('ATENDE_LICENSE_CLOCK_INVALID');
  if (Date.parse(command.period_start) > nowMs || Date.parse(command.period_end) <= nowMs) {
    fail('ATENDE_LICENSE_PERIOD_NOT_ACTIVE', 409);
  }
  if (Date.parse(command.settlement_reference.observed_at) > nowMs || Date.parse(command.settlement_reference.expires_at) <= nowMs) {
    fail('ATENDE_LICENSE_SETTLEMENT_STALE', 409);
  }
}

function pathDomain(path: AtendeLicensePath, response: boolean): string {
  const suffix = path === ATENDE_LICENSE_APPLY_PATH ? 'APPLY' : path === ATENDE_LICENSE_RECEIPT_PATH ? 'RECEIPT' : fail();
  return 'ATENDEVENDEIA-COMMAND-LICENSE-' + suffix + (response ? '-RESPONSE-V1' : '-V1');
}
function validateIdentity(identity: Omit<AtendeLicenseIdentity, 'signature'>): void {
  if (!isAtendeLicenseId(identity.tenant) || ![identity.product, identity.source].every(isAtendeLicenseUuid) || !isAtendeLicenseId(identity.keyId) ||
      !/^\d{1,12}$/.test(identity.timestamp) || String(Number(identity.timestamp)) !== identity.timestamp ||
      !/^[a-f0-9]{32}$/.test(identity.nonce)) fail('ATENDE_LICENSE_AUTH_DENIED', 401);
}
export function parseAtendeLicenseIdentity(headers: Record<string, string | string[] | undefined>): AtendeLicenseIdentity {
  const get = (name: string): string => typeof headers['x-fm-command-' + name] === 'string' ? headers['x-fm-command-' + name] as string : '';
  const identity = { tenant: get('tenant'), product: get('product'), source: get('source'), keyId: get('key-id'),
    timestamp: get('timestamp'), nonce: get('nonce'), signature: get('signature') };
  validateIdentity(identity);
  if (!isAtendeLicenseSha256(identity.signature)) fail('ATENDE_LICENSE_AUTH_DENIED', 401);
  return identity;
}
export function assertAtendeLicenseHeaderScope(identity: AtendeLicenseIdentity, scope: AtendeLicenseScope): void {
  if (identity.tenant !== scope.command_tenant_id || identity.product !== scope.command_product_id ||
      identity.source !== scope.command_source_id) fail('ATENDE_LICENSE_AUTH_DENIED', 401);
}
function secretBytes(secret: string): Buffer {
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 4096 || !/^[\x21-\x7e]+$/.test(secret)) {
    return fail('ATENDE_LICENSE_KEY_INVALID', 503);
  }
  return Buffer.from(secret, 'utf8');
}
export function licenseRequestSignature(path: AtendeLicensePath, secret: string,
  identity: Omit<AtendeLicenseIdentity, 'signature'>, raw: Uint8Array): string {
  validateIdentity(identity);
  return createHmac('sha256', secretBytes(secret)).update([pathDomain(path, false), 'POST', path,
    identity.tenant, identity.product, identity.source, identity.keyId, identity.timestamp, identity.nonce, hashLicenseBody(raw),
  ].join('\n'), 'utf8').digest('hex');
}
export function authenticateLicenseRequest(path: AtendeLicensePath, secret: string,
  identity: AtendeLicenseIdentity, raw: Uint8Array, nowMs: number): void {
  validateIdentity(identity);
  const current = Math.floor(nowMs / 1000), sent = Number(identity.timestamp);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || sent < current - 300 || sent > current + 30 || !isAtendeLicenseSha256(identity.signature)) {
    fail('ATENDE_LICENSE_AUTH_DENIED', 401);
  }
  const expected = Buffer.from(licenseRequestSignature(path, secret, identity, raw), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(identity.signature, 'hex'))) fail('ATENDE_LICENSE_AUTH_DENIED', 401);
}
export function licenseResponseSignature(path: AtendeLicensePath, secret: string, nonce: string, status: number, raw: Uint8Array): string {
  if (!/^[a-f0-9]{32}$/.test(nonce) || !Number.isSafeInteger(status) || status < 100 || status > 599) fail('ATENDE_LICENSE_AUTH_DENIED', 401);
  return createHmac('sha256', secretBytes(secret)).update([
    pathDomain(path, true), path, nonce, String(status), hashLicenseBody(raw),
  ].join('\n'), 'utf8').digest('hex');
}
export function verifyLicenseResponseSignature(path: AtendeLicensePath, secret: string, nonce: string,
  status: number, raw: Uint8Array, signature: unknown): void {
  if (!isAtendeLicenseSha256(signature)) fail('ATENDE_LICENSE_RESPONSE_AUTH_DENIED', 502);
  const expected = Buffer.from(licenseResponseSignature(path, secret, nonce, status, raw), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(signature as string, 'hex'))) fail('ATENDE_LICENSE_RESPONSE_AUTH_DENIED', 502);
}
