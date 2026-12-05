/** ADR-018 native AtendeVendeIA C04. This file is byte-identical in both
 * repositories; fixtures and the cross-system gate detect protocol drift. */
import {createHash,createHmac} from 'node:crypto';

export const COMMAND_LICENSE_APPLY_PATH='/internal/v1/command/licenses/apply';
export const COMMAND_LICENSE_FENCE_PATH='/internal/v1/command/licenses/fence';
export const COMMAND_LICENSE_FENCE_RECORD_SCHEMA='atendevendeia.command.license.fence-record.v1';
export const COMMAND_LICENSE_RECEIPT_PATH='/internal/v1/command/licenses/receipt';
export const COMMAND_LICENSE_APPLY_SCHEMA='atendevendeia.command.license.apply.v1';
export const COMMAND_LICENSE_TRANSITION_SCHEMA='atendevendeia.command.license.transition.v1';
export const COMMAND_LICENSE_LIFECYCLE_ACTIONS=['MIGRATE_PLAN','SUSPEND','CANCEL','REACTIVATE','REFUND_REVOKE'] as const;
export type CommandLicenseLifecycleAction=typeof COMMAND_LICENSE_LIFECYCLE_ACTIONS[number];
export const COMMAND_LICENSE_RENEW_SCHEMA='atendevendeia.command.license.renew.v1';
export const COMMAND_LICENSE_RECEIPT_SCHEMA='atendevendeia.command.license.receipt.v1';
export const COMMAND_LICENSE_RESPONSE_SCHEMA='atendevendeia.command.license.response.v1';
export const COMMAND_LICENSE_RECEIPT_RECORD_SCHEMA='atendevendeia.command.license.receipt-record.v1';
export const COMMAND_LICENSE_BINDINGS_SCHEMA='atendevendeia.command.license.bindings.v1';
export const COMMAND_LICENSE_NONCE_BYTES=16;
export const COMMAND_LICENSE_LIMITS={maxBodyBytes:16384,maxResponseBytes:16384,maxRegistryBytes:262144,maxBindings:100,maxSecretBytes:4096,timeoutMs:15000,maxDepth:12} as const;
export type CommandLicenseKind='apply'|'receipt'|'fence';
export type CommandLicensePlanCode='BASIC'|'STANDARD'|'PRO'|'PREMIUM';
export interface CommandLicenseScope {
 command_tenant_id:string;command_product_id:string;command_source_id:string;
 command_customer_id:string;customer_binding_id:string;command_subscription_id:string;local_tenant_id:string;
}
export interface CommandLicensePlanBinding {
 mapping_id:string;mapping_revision:number;commercial_plan_code:string;commercial_plan_revision:number;
 local_plan_code:CommandLicensePlanCode;catalog_version:string;catalog_sha256:string;
}
export interface CommandLicensePrincipal {tenant:string;product:string;source:string;keyId:string;generation:number;}
export interface CommandLicenseIdentity {tenant:string;product:string;source:string;keyId:string;generation:number;timestamp:string;nonce:string;signature:string;}
export interface CommandLicenseApplyRequest {
 schema_version:typeof COMMAND_LICENSE_APPLY_SCHEMA|typeof COMMAND_LICENSE_RENEW_SCHEMA;product_code:'ATENDEVENDEIA';command_id:string;scope:CommandLicenseScope;
 license_id:string;revision:number;expected_revision:number;expected_projection_sha256:string|null;plan_binding:CommandLicensePlanBinding;
 period_start:string;period_end:string;
 settlement_reference:{invoice_id:string;decision_id:string;period_start:string;period_end:string};
 adoption_reference:{adoption_id:string;version:number}|null;
}
/** One existing apply endpoint and receipt chain; non-grant facts cannot be
 * encoded as settled invoices. The local write binding must explicitly
 * authorize this policy revision and action. */
export interface CommandLicenseTransitionRequest {
 schema_version:typeof COMMAND_LICENSE_TRANSITION_SCHEMA;product_code:'ATENDEVENDEIA';command_id:string;scope:CommandLicenseScope;
 license_id:string;revision:number;expected_revision:number;expected_projection_sha256:string;
 action:CommandLicenseLifecycleAction;plan_binding:CommandLicensePlanBinding;period_start:string;period_end:string;
 effective_at:string;decision_id:string;policy_id:string;policy_version:number;approval_reference:string;
 consent_reference:string|null;
 financial_reference:{kind:'settled_verified'|'unpaid_verified'|'reversed_verified';invoice_id:string;observation_id:string;observed_at:string}|null;
}
export type CommandLicenseMutationRequest=CommandLicenseApplyRequest|CommandLicenseTransitionRequest;
export interface CommandLicenseReceiptRequest {
 schema_version:typeof COMMAND_LICENSE_RECEIPT_SCHEMA;product_code:'ATENDEVENDEIA';command_id:string;scope:CommandLicenseScope;
 license_id:string;body_sha256:string;
}
export interface CommandLicenseReceiptRecord {
 schema_version:typeof COMMAND_LICENSE_RECEIPT_RECORD_SCHEMA;command_id:string;scope:CommandLicenseScope;
 body_sha256:string;license_id:string;revision:number;applied_at:string;projection_sha256:string;binding_version:number;
}
export interface CommandLicenseFenceRecord {
 schema_version:typeof COMMAND_LICENSE_FENCE_RECORD_SCHEMA;command_id:string;scope:CommandLicenseScope;
 body_sha256:string;license_id:string;revision:number;expected_revision:number;expected_projection_sha256:string;
 fenced_at:string;binding_version:number;
}
export interface CommandLicenseResult {
 outcome:'APPLIED'|'ALREADY_APPLIED'|'NOT_FOUND'|'FENCED';receipt:CommandLicenseReceiptRecord|null;
 fence?:CommandLicenseFenceRecord;
 current:{revision:number|null;projection_sha256:string|null;integrity:'CONSISTENT'|'MISMATCH'|'UNMANAGED'|'ABSENT'};
}
export interface CommandLicenseResponse {
 schema_version:typeof COMMAND_LICENSE_RESPONSE_SCHEMA;kind:CommandLicenseKind;scope:CommandLicenseScope;
 command_id:string;request_nonce:string;data:CommandLicenseResult;
}
export class CommandLicenseError extends Error {
 constructor(readonly code:string,readonly status=503){super(code);this.name='CommandLicenseError';}
}
export const licenseFailure=(code:string,status=503):never=>{throw new CommandLicenseError(code,status);};
export const licenseObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const licenseId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
/** Commercial codes are canonical C01 values, distinct from scoped IDs. */
export const licenseCommercialPlanCode=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(v);
export const licenseHash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const licenseNonce=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
export const licenseUuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export const licenseVersion=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=1;
export function licenseIso(v:unknown):v is string {
 return typeof v==='string'&&v.length===24&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
}
export function licenseExact(v:unknown,keys:readonly string[]):v is Record<string,unknown> {
 return licenseObject(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
}
export const commandLicenseSha256=(raw:Buffer|string)=>createHash('sha256').update(raw).digest('hex');
/** Deterministic snapshot encoding. No undefined, nonfinite/fractional number,
 * prototype property or implicit conversion is accepted. Arrays retain order. */
export function commandLicenseCanonicalJson(value:unknown):string {
 if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number'&&Number.isSafeInteger(value))return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(commandLicenseCanonicalJson).join(',')+']';
 if(licenseObject(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+commandLicenseCanonicalJson(value[k])).join(',')+'}';
 return licenseFailure('COMMAND_LICENSE_SNAPSHOT_INVALID',400);
}

/** JSON.parse alone silently accepts duplicate object keys. Scan the bounded
 * source first, decoding key escapes so "id" and "\u0069d" also conflict. */
export function parseCommandLicenseJson(raw:Buffer,max:number=COMMAND_LICENSE_LIMITS.maxBodyBytes):unknown {
 if(!Buffer.isBuffer(raw)||raw.length<2||raw.length>max)return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(raw);}catch{return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);}
 let p=0;
 const bad=():never=>licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 const white=()=>{while(p<text.length&&/[\x20\x09\x0a\x0d]/.test(text[p]))p++;};
 const string=():string=>{
  if(text[p]!==String.fromCharCode(34))return bad();
  const start=p++;
  while(p<text.length){
   const c=text[p++];
   if(c===String.fromCharCode(34)){try{return JSON.parse(text.slice(start,p)) as string;}catch{return bad();}}
   if(c===String.fromCharCode(92)){if(p>=text.length)return bad();p++;}
  }
  return bad();
 };
 const value=(depth:number):void=>{
  if(depth>COMMAND_LICENSE_LIMITS.maxDepth)return bad();white();const c=text[p];
  if(c==='{'){
   p++;white();const keys=new Set<string>();if(text[p]==='}'){p++;return;}
   while(p<text.length){white();const key=string();if(keys.has(key))return bad();keys.add(key);white();if(text[p++]!==':')return bad();value(depth+1);white();const next=text[p++];if(next==='}')return;if(next!==',')return bad();}
   return bad();
  }
  if(c==='['){p++;white();if(text[p]===']'){p++;return;}while(p<text.length){value(depth+1);white();const next=text[p++];if(next===']')return;if(next!==',')return bad();}return bad();}
  if(c===String.fromCharCode(34)){string();return;}
  const match=/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(text.slice(p));
  if(!match)return bad();p+=match[0].length;
 };
 value(0);white();if(p!==text.length)return bad();
 try{return JSON.parse(text);}catch{return bad();}
}

const scopeKeys=['command_tenant_id','command_product_id','command_source_id','command_customer_id','customer_binding_id','command_subscription_id','local_tenant_id'] as const;
export function isCommandLicenseScope(v:unknown):v is CommandLicenseScope {
 return licenseExact(v,scopeKeys)&&scopeKeys.every(k=>licenseId(v[k]));
}
export const sameCommandLicenseScope=(a:CommandLicenseScope,b:CommandLicenseScope)=>scopeKeys.every(k=>a[k]===b[k]);
export const commandLicenseScopeKey=(scope:CommandLicenseScope)=>commandLicenseSha256(commandLicenseCanonicalJson(scope));
export function isCommandLicensePlanBinding(v:unknown):v is CommandLicensePlanBinding {
 return licenseExact(v,['mapping_id','mapping_revision','commercial_plan_code','commercial_plan_revision','local_plan_code','catalog_version','catalog_sha256'])&&
  licenseId(v.mapping_id)&&licenseVersion(v.mapping_revision)&&licenseCommercialPlanCode(v.commercial_plan_code)&&licenseVersion(v.commercial_plan_revision)&&
  typeof v.local_plan_code==='string'&&['BASIC','STANDARD','PRO','PREMIUM'].includes(v.local_plan_code)&&typeof v.catalog_version==='string'&&/^[a-z0-9][a-z0-9._-]{0,127}$/.test(v.catalog_version)&&licenseHash(v.catalog_sha256);
}
export function parseCommandLicenseApplyBody(raw:Buffer):CommandLicenseApplyRequest {
 const v=parseCommandLicenseJson(raw);
 if(!licenseExact(v,['schema_version','product_code','command_id','scope','license_id','revision','expected_revision','expected_projection_sha256','plan_binding','period_start','period_end','settlement_reference','adoption_reference'])||
  (v.schema_version!==COMMAND_LICENSE_APPLY_SCHEMA&&v.schema_version!==COMMAND_LICENSE_RENEW_SCHEMA)||v.product_code!=='ATENDEVENDEIA'||!licenseUuid(v.command_id)||!isCommandLicenseScope(v.scope)||!licenseId(v.license_id)||
  !licenseVersion(v.revision)||!Number.isSafeInteger(v.expected_revision)||Number(v.expected_revision)<0||v.revision!==Number(v.expected_revision)+1||
  !(v.expected_projection_sha256===null||licenseHash(v.expected_projection_sha256))||!isCommandLicensePlanBinding(v.plan_binding)||
  !licenseIso(v.period_start)||!licenseIso(v.period_end)||v.period_start>=v.period_end||
  !licenseExact(v.settlement_reference,['invoice_id','decision_id','period_start','period_end'])||!licenseId(v.settlement_reference.invoice_id)||!licenseId(v.settlement_reference.decision_id)||
  !licenseIso(v.settlement_reference.period_start)||!licenseIso(v.settlement_reference.period_end)||v.settlement_reference.period_start>=v.settlement_reference.period_end||
  !(v.adoption_reference===null||licenseExact(v.adoption_reference,['adoption_id','version'])&&licenseId(v.adoption_reference.adoption_id)&&licenseVersion(v.adoption_reference.version)))
   return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 if(v.schema_version===COMMAND_LICENSE_RENEW_SCHEMA&&(!licenseVersion(v.expected_revision)||!licenseHash(v.expected_projection_sha256)||v.adoption_reference!==null))return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 return v as unknown as CommandLicenseApplyRequest;
}
export function parseCommandLicenseTransitionBody(raw:Buffer):CommandLicenseTransitionRequest {
 const v=parseCommandLicenseJson(raw);
 const ref=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/#-]{2,255}$/.test(x);
 if(!licenseExact(v,['schema_version','product_code','command_id','scope','license_id','revision','expected_revision','expected_projection_sha256','action','plan_binding','period_start','period_end','effective_at','decision_id','policy_id','policy_version','approval_reference','consent_reference','financial_reference'])||
  v.schema_version!==COMMAND_LICENSE_TRANSITION_SCHEMA||v.product_code!=='ATENDEVENDEIA'||!licenseUuid(v.command_id)||!isCommandLicenseScope(v.scope)||!licenseId(v.license_id)||
  !licenseVersion(v.expected_revision)||!licenseVersion(v.revision)||v.revision!==Number(v.expected_revision)+1||!licenseHash(v.expected_projection_sha256)||
  typeof v.action!=='string'||!COMMAND_LICENSE_LIFECYCLE_ACTIONS.includes(v.action as CommandLicenseLifecycleAction)||!isCommandLicensePlanBinding(v.plan_binding)||
  !licenseIso(v.period_start)||!licenseIso(v.period_end)||v.period_start>=v.period_end||!licenseIso(v.effective_at)||!licenseId(v.decision_id)||!licenseId(v.policy_id)||!licenseVersion(v.policy_version)||!ref(v.approval_reference)||
  !(v.consent_reference===null||ref(v.consent_reference)))return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 const financial=v.financial_reference;
 if(v.action==='CANCEL'){
  if(financial!==null||v.consent_reference===null)return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 }else{
  const kind=v.action==='SUSPEND'?'unpaid_verified':v.action==='REFUND_REVOKE'?'reversed_verified':'settled_verified';
  if(!licenseExact(financial,['kind','invoice_id','observation_id','observed_at'])||financial.kind!==kind||!licenseId(financial.invoice_id)||!licenseId(financial.observation_id)||!licenseIso(financial.observed_at))return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
  if((v.action==='MIGRATE_PLAN'||v.action==='REACTIVATE')&&v.consent_reference===null)return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 }
 return v as unknown as CommandLicenseTransitionRequest;
}
export function parseCommandLicenseMutationBody(raw:Buffer):CommandLicenseMutationRequest{
 const v=parseCommandLicenseJson(raw);
 return licenseObject(v)&&v.schema_version===COMMAND_LICENSE_TRANSITION_SCHEMA?parseCommandLicenseTransitionBody(raw):parseCommandLicenseApplyBody(raw);
}
export function parseCommandLicenseReceiptBody(raw:Buffer):CommandLicenseReceiptRequest {
 const v=parseCommandLicenseJson(raw);
 if(!licenseExact(v,['schema_version','product_code','command_id','scope','license_id','body_sha256'])||v.schema_version!==COMMAND_LICENSE_RECEIPT_SCHEMA||v.product_code!=='ATENDEVENDEIA'||
  !licenseUuid(v.command_id)||!isCommandLicenseScope(v.scope)||!licenseId(v.license_id)||!licenseHash(v.body_sha256))return licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
 return v as unknown as CommandLicenseReceiptRequest;
}
export function commandLicensePath(kind:CommandLicenseKind):string {return kind==='apply'?COMMAND_LICENSE_APPLY_PATH:kind==='fence'?COMMAND_LICENSE_FENCE_PATH:COMMAND_LICENSE_RECEIPT_PATH;}
export function commandLicenseRequestSignature(secret:string,kind:CommandLicenseKind,identity:Omit<CommandLicenseIdentity,'signature'>,raw:Buffer):string {
 const domain=kind==='apply'?'ATENDEVENDEIA-COMMAND-LICENSE-APPLY-V1':kind==='fence'?'ATENDEVENDEIA-COMMAND-LICENSE-FENCE-V1':'ATENDEVENDEIA-COMMAND-LICENSE-RECEIPT-V1';
 return createHmac('sha256',Buffer.from(secret,'utf8')).update([domain,'POST',commandLicensePath(kind),identity.tenant,identity.product,identity.source,identity.keyId,String(identity.generation),identity.timestamp,identity.nonce,commandLicenseSha256(raw)].join('\n'),'utf8').digest('hex');
}
export function commandLicenseResponseSignature(secret:string,kind:CommandLicenseKind,nonce:string,status:number,raw:Buffer):string {
 const domain=kind==='apply'?'ATENDEVENDEIA-COMMAND-LICENSE-APPLY-RESPONSE-V1':kind==='fence'?'ATENDEVENDEIA-COMMAND-LICENSE-FENCE-RESPONSE-V1':'ATENDEVENDEIA-COMMAND-LICENSE-RECEIPT-RESPONSE-V1';
 return createHmac('sha256',Buffer.from(secret,'utf8')).update([domain,nonce,String(status),commandLicenseSha256(raw)].join('\n'),'utf8').digest('hex');
}
export function isCommandLicenseFenceRecord(v:unknown):v is CommandLicenseFenceRecord {
 return licenseExact(v,['schema_version','command_id','scope','body_sha256','license_id','revision','expected_revision','expected_projection_sha256','fenced_at','binding_version'])&&v.schema_version===COMMAND_LICENSE_FENCE_RECORD_SCHEMA&&licenseUuid(v.command_id)&&isCommandLicenseScope(v.scope)&&licenseHash(v.body_sha256)&&licenseId(v.license_id)&&licenseVersion(v.revision)&&licenseVersion(v.expected_revision)&&v.revision===Number(v.expected_revision)+1&&licenseHash(v.expected_projection_sha256)&&licenseIso(v.fenced_at)&&licenseVersion(v.binding_version);
}
export interface CommandLicenseResponseExpectation {kind:CommandLicenseKind;scope:CommandLicenseScope;commandId:string;nonce:string;licenseId:string;bodySha256:string;revision?:number;expectedRevision?:number;expectedProjectionSha256?:string;}
export function parseCommandLicenseResponse(raw:Buffer,expected:CommandLicenseResponseExpectation):CommandLicenseResponse {
 const v=parseCommandLicenseJson(raw,COMMAND_LICENSE_LIMITS.maxResponseBytes);
 const bad=():never=>licenseFailure('COMMAND_LICENSE_RESPONSE_INVALID',502);
 if(!licenseExact(v,['schema_version','kind','scope','command_id','request_nonce','data'])||v.schema_version!==COMMAND_LICENSE_RESPONSE_SCHEMA||v.kind!==expected.kind||
  !isCommandLicenseScope(v.scope)||!sameCommandLicenseScope(v.scope,expected.scope)||v.command_id!==expected.commandId||v.request_nonce!==expected.nonce||
  !licenseObject(v.data)||!licenseExact(v.data,['outcome','receipt','current',...(v.data.outcome==='FENCED'?['fence']:[])])||typeof v.data.outcome!=='string'||!['APPLIED','ALREADY_APPLIED','NOT_FOUND','FENCED'].includes(v.data.outcome)||
  !licenseExact(v.data.current,['revision','projection_sha256','integrity'])||!(v.data.current.revision===null||licenseVersion(v.data.current.revision))||
  !(v.data.current.projection_sha256===null||licenseHash(v.data.current.projection_sha256))||typeof v.data.current.integrity!=='string'||!['CONSISTENT','MISMATCH','UNMANAGED','ABSENT'].includes(v.data.current.integrity))return bad();
 if(expected.kind==='fence'&&!['FENCED','ALREADY_APPLIED'].includes(v.data.outcome))return bad();
 const r=v.data.receipt;
 if(v.data.outcome==='FENCED'){
  const f=v.data.fence;
  if(expected.kind!=='fence'||r!==null||!isCommandLicenseFenceRecord(f)||f.command_id!==expected.commandId||!sameCommandLicenseScope(f.scope,expected.scope)||f.body_sha256!==expected.bodySha256||f.license_id!==expected.licenseId||f.revision!==expected.revision||f.expected_revision!==expected.expectedRevision||f.expected_projection_sha256!==expected.expectedProjectionSha256)return bad();
 }else if(v.data.outcome==='NOT_FOUND'){
  if(expected.kind!=='receipt'||r!==null)return bad();
 }else{
  if(!licenseExact(r,['schema_version','command_id','scope','body_sha256','license_id','revision','applied_at','projection_sha256','binding_version'])||
   r.schema_version!==COMMAND_LICENSE_RECEIPT_RECORD_SCHEMA||r.command_id!==expected.commandId||!isCommandLicenseScope(r.scope)||!sameCommandLicenseScope(r.scope,expected.scope)||
   r.body_sha256!==expected.bodySha256||r.license_id!==expected.licenseId||!licenseVersion(r.revision)||(expected.revision!==undefined&&r.revision!==expected.revision)||
   !licenseIso(r.applied_at)||!licenseHash(r.projection_sha256)||!licenseVersion(r.binding_version))return bad();
 }
 if(v.data.current.integrity==='ABSENT'&&(v.data.current.revision!==null||v.data.current.projection_sha256!==null))return bad();
 if(v.data.current.integrity==='CONSISTENT'){
  if(!licenseVersion(v.data.current.revision)||!licenseHash(v.data.current.projection_sha256))return bad();
  if(licenseObject(r)&&(Number(v.data.current.revision)<Number(r.revision)||v.data.current.revision===r.revision&&v.data.current.projection_sha256!==r.projection_sha256))return bad();
 }
 return v as unknown as CommandLicenseResponse;
}
