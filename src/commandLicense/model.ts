import type {Subscription} from '../plans/model';
import {getVersionedPlanDefinition} from '../plans/versionedCatalog';
import {
 ATENDE_LICENSE_APPLY_SCHEMA,ATENDE_LICENSE_PRODUCT_CODE,AtendeLicenseContractError,
 canonicalLicenseJson,hashLicenseBody,isAtendeLicenseId,isAtendeLicenseIso,isAtendeLicenseSha256,
 sameAtendeLicenseScope,validateAtendeLicenseApply,validateAtendeLicenseScope,
 type AtendeLicenseApplyCommand,type AtendeLicenseCurrentObservation,type AtendeLicenseIdentity,type AtendeLicenseScope,
} from './contract';

export const COMMAND_LICENSE_COLLECTIONS={
 bindings:'commandLicenseBindings',state:'commandLicenseState',inbox:'commandLicenseInbox',
 nonces:'commandLicenseNonces',audit:'commandLicenseAudit',bindingAudit:'commandLicenseBindingAudit',
} as const;
export interface CommandLicenseWriteBinding {
 schemaVersion:1;scope:AtendeLicenseScope;enabled:boolean;keyIds:string[];expiresAt:string;
 updatedAt:string;updatedBy:string;
}
export type CommandLicenseBindingInput=Omit<CommandLicenseWriteBinding,'schemaVersion'|'updatedAt'|'updatedBy'>;
export interface CommandLicenseState {
 schemaVersion:1;scope:AtendeLicenseScope;licenseId:string;revision:1;commandId:string;
 bodySha256:string;projectionSha256:string;appliedAt:string;
}
export function commandLicenseInboxId(scope:AtendeLicenseScope,commandId:string):string {
 // Generation and signing key are deliberately absent: rotation never starts
 // a new idempotency namespace. Full stable scope is checked inside the record.
 return hashLicenseBody(canonicalLicenseJson(['license-inbox-v1',scope.command_tenant_id,scope.command_product_id,scope.command_source_id,commandId]));
}
export function commandLicenseNonceId(identity:AtendeLicenseIdentity):string {
 return hashLicenseBody(canonicalLicenseJson(['license-nonce-v1',identity.tenant,identity.product,identity.source,identity.keyId,identity.nonce]));
}
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
export function validateCommandLicenseWriteBinding(value:unknown):CommandLicenseWriteBinding {
 const keys=['schemaVersion','scope','enabled','keyIds','expiresAt','updatedAt','updatedBy'];
 if(!object(value)||Object.keys(value).length!==keys.length||!keys.every(key=>Object.hasOwn(value,key))||value.schemaVersion!==1||
    typeof value.enabled!=='boolean'||!Array.isArray(value.keyIds)||value.keyIds.length<1||value.keyIds.length>16||!value.keyIds.every(isAtendeLicenseId)||new Set(value.keyIds).size!==value.keyIds.length||
    !isAtendeLicenseIso(value.expiresAt)||!isAtendeLicenseIso(value.updatedAt)||!isAtendeLicenseId(value.updatedBy))throw new AtendeLicenseContractError('ATENDE_LICENSE_BINDING_INVALID',403);
 try{validateAtendeLicenseScope(value.scope);}catch{throw new AtendeLicenseContractError('ATENDE_LICENSE_BINDING_INVALID',403);}
 return value as unknown as CommandLicenseWriteBinding;
}

export function buildCommandLicenseSubscription(command:AtendeLicenseApplyCommand,bodySha256:string,appliedAt:string):Subscription {
 validateAtendeLicenseApply(command);
 if(!isAtendeLicenseIso(appliedAt)||hashLicenseBody(canonicalLicenseJson(command))!==bodySha256)throw new AtendeLicenseContractError('ATENDE_LICENSE_SOURCE_INVALID',409);
 const reference={version:command.plan_binding.catalog_version,sha256:command.plan_binding.catalog_sha256};
 const definition=getVersionedPlanDefinition(command.plan_binding.plan_code,reference);
 if(!definition)throw new AtendeLicenseContractError('ATENDE_LICENSE_CATALOG_UNSUPPORTED',409);
 return {
  id:command.license_id,tenantId:command.scope.local_tenant_id,planCode:command.plan_binding.plan_code,status:'ACTIVE',
  periodStart:command.period_start,periodEnd:command.period_end,effectiveLimits:{...definition.limits},commandCatalog:reference,
  commandLicense:{licenseId:command.license_id,revision:1,scope:{...command.scope},commandId:command.command_id,bodySha256,
   planBinding:{...command.plan_binding},settlementReference:{...command.settlement_reference},appliedAt},
  createdAt:appliedAt,updatedAt:appliedAt,
 };
}
export const commandLicenseProjectionHash=(subscription:Subscription):string=>hashLicenseBody(canonicalLicenseJson(subscription));

/** Current integrity is a separate observation from a historical receipt. A
 * missing, manually changed or unsupported projection must not erase that ACK. */
export function currentCommandLicenseObservation(state:unknown,subscription:unknown,scope:AtendeLicenseScope):AtendeLicenseCurrentObservation|null {
 try{
  if(state===undefined&&subscription===undefined)return null;
  if(!object(state)||!object(subscription))return null;
  const stateKeys=['schemaVersion','scope','licenseId','revision','commandId','bodySha256','projectionSha256','appliedAt'];
  if(Object.keys(state).length!==stateKeys.length||!stateKeys.every(key=>Object.hasOwn(state,key))||state.schemaVersion!==1||state.revision!==1||
     !isAtendeLicenseSha256(state.projectionSha256)||!sameAtendeLicenseScope(validateAtendeLicenseScope(state.scope),scope,false)||
     (state.scope as AtendeLicenseScope).binding_generation>scope.binding_generation)return null;
  const sub=subscription as unknown as Subscription,m=sub.commandLicense;
  if(!m||m.revision!==1||m.licenseId!==state.licenseId||m.commandId!==state.commandId||m.bodySha256!==state.bodySha256||m.appliedAt!==state.appliedAt||
     !sameAtendeLicenseScope(validateAtendeLicenseScope(m.scope),state.scope as AtendeLicenseScope))return null;
  const original=validateAtendeLicenseApply({schema_version:ATENDE_LICENSE_APPLY_SCHEMA,product_code:ATENDE_LICENSE_PRODUCT_CODE,
   command_id:m.commandId,license_id:m.licenseId,scope:m.scope,revision:1,expected_revision:0,expected_projection_sha256:null,adoption_reference:null,
   plan_binding:m.planBinding,period_start:sub.periodStart,period_end:sub.periodEnd,settlement_reference:m.settlementReference});
  const expected=buildCommandLicenseSubscription(original,m.bodySha256,m.appliedAt),actualHash=commandLicenseProjectionHash(sub);
  if(actualHash!==state.projectionSha256||actualHash!==commandLicenseProjectionHash(expected))return null;
  return {revision:1,projection_sha256:actualHash};
 }catch{return null;}
}
