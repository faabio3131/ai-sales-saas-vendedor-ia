import type {PlanCode,Subscription} from '../plans/model';
import {getVersionedPlanDefinition,resolveSubscriptionPlan} from '../plans/versionedCatalog';
import type {
 CommandLicenseApplyRequest,CommandLicenseReceiptRequest,CommandLicenseScope,CommandLicensePlanBinding,
 CommandLicensePrincipal,CommandLicenseResult,CommandLicenseReceiptRecord,CommandLicenseTransitionRequest,CommandLicenseLifecycleAction,
} from './licenseContract';
import {COMMAND_LICENSE_APPLY_SCHEMA,COMMAND_LICENSE_RENEW_SCHEMA,COMMAND_LICENSE_TRANSITION_SCHEMA,COMMAND_LICENSE_LIFECYCLE_ACTIONS,commandLicenseCanonicalJson,commandLicenseSha256,isCommandLicensePlanBinding,licenseUuid} from './licenseContract';

export type {CommandLicenseResult,CommandLicenseReceiptRecord} from './licenseContract';
export class CommandLicenseDomainError extends Error {
 constructor(readonly code:string,readonly status=409){super(code);this.name='CommandLicenseDomainError';}
}
export function licenseDomainFailure(code:string,status=409):never{throw new CommandLicenseDomainError(code,status);}
export const licenseObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
export const licenseId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
export const licenseSha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const licenseIso=(v:unknown):v is string=>typeof v==='string'&&v.length===24&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const positive=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0;
const exact=(o:Record<string,unknown>,keys:readonly string[])=>Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const reference=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=512&&/^[\x21-\x7e]+$/.test(v);
const scopeKeys=['command_tenant_id','command_product_id','command_source_id','command_customer_id','customer_binding_id','command_subscription_id','local_tenant_id'] as const;
const planKeys=['mapping_id','mapping_revision','commercial_plan_code','commercial_plan_revision','local_plan_code','catalog_version','catalog_sha256'] as const;
export const licenseCanonicalJson=commandLicenseCanonicalJson;
export const licenseHash=(v:unknown):string=>commandLicenseSha256(licenseCanonicalJson(v));
export const licenseScopeEqual=(a:CommandLicenseScope,b:CommandLicenseScope)=>scopeKeys.every(k=>a[k]===b[k]);
export const licensePlanEqual=(a:CommandLicensePlanBinding,b:CommandLicensePlanBinding)=>planKeys.every(k=>a[k]===b[k]);
export function validLicenseScope(v:unknown):v is CommandLicenseScope{return licenseObject(v)&&exact(v,scopeKeys)&&scopeKeys.every(k=>licenseId(v[k]));}
export function validLicensePlanBinding(v:unknown):v is CommandLicensePlanBinding{
 if(!isCommandLicensePlanBinding(v))return false;
 try{getVersionedPlanDefinition({version:v.catalog_version,sha256:v.catalog_sha256},v.local_plan_code as PlanCode);return true;}catch{return false;}
}

/** This is an authorization record, not a remotely self-provisioned tenant. A
 * single document per local tenant prevents two issuers taking ownership. */
/** Explicit local opt-in to a versioned Command policy. A C04 binding alone
 * authorizes only paid grants/renewal, never lifecycle revocation. */
export interface CommandLicenseLifecyclePolicy {
 policyId:string;policyVersion:number;actions:CommandLicenseLifecycleAction[];targetPlanBindings:CommandLicensePlanBinding[];
}
export function validLifecyclePolicy(v:unknown):v is CommandLicenseLifecyclePolicy{
 return licenseObject(v)&&exact(v,['policyId','policyVersion','actions','targetPlanBindings'])&&licenseId(v.policyId)&&positive(v.policyVersion)&&Array.isArray(v.actions)&&v.actions.length>0&&v.actions.length<=COMMAND_LICENSE_LIFECYCLE_ACTIONS.length&&v.actions.every(x=>COMMAND_LICENSE_LIFECYCLE_ACTIONS.includes(x))&&new Set(v.actions).size===v.actions.length&&Array.isArray(v.targetPlanBindings)&&v.targetPlanBindings.length<=16&&v.targetPlanBindings.every(validLicensePlanBinding)&&new Set(v.targetPlanBindings.map(x=>licenseHash(x))).size===v.targetPlanBindings.length&&(!v.actions.includes('MIGRATE_PLAN')||v.targetPlanBindings.length>0);
}
export interface CommandLicenseWriteBinding {
 scope:CommandLicenseScope;version:number;generation:number;keyIds:string[];enabled:boolean;expiresAt:string;
 planBinding:CommandLicensePlanBinding;updatedAt:string;updatedBy:string;approvalReference:string;lifecyclePolicy?:CommandLicenseLifecyclePolicy;
}
export function validLicenseWriteBinding(v:unknown):v is CommandLicenseWriteBinding{
 return licenseObject(v)&&exact(v,['scope','version','generation','keyIds','enabled','expiresAt','planBinding','updatedAt','updatedBy','approvalReference',...(Object.hasOwn(v,'lifecyclePolicy')?['lifecyclePolicy']:[])])&&(!Object.hasOwn(v,'lifecyclePolicy')||validLifecyclePolicy(v.lifecyclePolicy))&&validLicenseScope(v.scope)&&positive(v.version)&&positive(v.generation)&&Array.isArray(v.keyIds)&&v.keyIds.length>0&&v.keyIds.length<=16&&v.keyIds.every(licenseId)&&new Set(v.keyIds).size===v.keyIds.length&&typeof v.enabled==='boolean'&&licenseIso(v.expiresAt)&&isCommandLicensePlanBinding(v.planBinding)&&licenseIso(v.updatedAt)&&licenseId(v.updatedBy)&&reference(v.approvalReference);
}
export interface CommandLicenseState {
 scope:CommandLicenseScope;licenseId:string;revision:number;planBinding:CommandLicensePlanBinding;
 projectionSha256:string;lastCommandId:string;appliedAt:string;
}
export function validLicenseState(v:unknown):v is CommandLicenseState{
 return licenseObject(v)&&exact(v,['scope','licenseId','revision','planBinding','projectionSha256','lastCommandId','appliedAt'])&&validLicenseScope(v.scope)&&licenseId(v.licenseId)&&positive(v.revision)&&isCommandLicensePlanBinding(v.planBinding)&&licenseSha(v.projectionSha256)&&licenseUuid(v.lastCommandId)&&licenseIso(v.appliedAt);
}
export interface CommandLicenseAdoption {
 id:string;scope:CommandLicenseScope;version:number;state:'APPROVED'|'CONSUMED'|'REVOKED';licenseId:string;
 planBinding:CommandLicensePlanBinding;expectedProjectionSha256:string;approvedBy:string;approvalReference:string;
 approvedAt:string;expiresAt:string;consumedByCommandId:string|null;consumedAt:string|null;
}
export function validLicenseAdoption(v:unknown):v is CommandLicenseAdoption{
 return licenseObject(v)&&exact(v,['id','scope','version','state','licenseId','planBinding','expectedProjectionSha256','approvedBy','approvalReference','approvedAt','expiresAt','consumedByCommandId','consumedAt'])&&licenseId(v.id)&&validLicenseScope(v.scope)&&positive(v.version)&&typeof v.state==='string'&&['APPROVED','CONSUMED','REVOKED'].includes(v.state)&&licenseId(v.licenseId)&&validLicensePlanBinding(v.planBinding)&&licenseSha(v.expectedProjectionSha256)&&licenseId(v.approvedBy)&&reference(v.approvalReference)&&licenseIso(v.approvedAt)&&licenseIso(v.expiresAt)&&(v.state==='CONSUMED'?licenseUuid(v.consumedByCommandId)&&licenseIso(v.consumedAt):v.consumedByCommandId===null&&v.consumedAt===null);
}
export interface CommandLicenseSnapshot {
 tenant:unknown|null;binding:unknown|null;state:unknown|null;subscription:unknown|null;receipt:unknown|null;adoption:unknown|null;
}
export interface CommandLicenseMutation {
 subscription:Subscription;state:CommandLicenseState;receipt:CommandLicenseReceiptRecord;adoption:CommandLicenseAdoption|null;binding?:CommandLicenseWriteBinding;
}
export interface CommandLicenseDecision {result:CommandLicenseResult;mutation:CommandLicenseMutation|null;}
/** Supplied by the authenticated HTTP boundary. The callback must stay valid
 * through every transaction retry and immediately before commit. Direct
 * internal/fixture callers may omit it; no public route may omit it. */
export interface CommandLicenseAttempt {assertCurrentAuthority():void;}
export interface CommandLicenseRepository {
 apply(request:CommandLicenseApplyRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>;
 transition?(request:CommandLicenseTransitionRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>;
 fence?(request:CommandLicenseTransitionRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>;
 receipt(request:CommandLicenseReceiptRequest,principal:CommandLicensePrincipal,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>;
}
export interface CommandLicenseNonceStore {claim(bindingId:string,nonce:string,acceptedAtMs:number,retainUntilMs:number):Promise<boolean>;}

/** Covers every accepted field, including source and frozen catalogue. Unknown
 * fields or malformed records require reconciliation, never silent deletion. */
export function licenseProjectionFingerprint(input:unknown):string {
 const required=['id','tenantId','planCode','status','periodStart','periodEnd','createdAt','updatedAt'];
 const allowed=[...required,'effectiveLimits','source','catalogRef'];
 if(!licenseObject(input)||!required.every(k=>Object.hasOwn(input,k))||Object.keys(input).some(k=>!allowed.includes(k))||!licenseId(input.id)||!licenseId(input.tenantId)||typeof input.planCode!=='string'||!['BASIC','STANDARD','PRO','PREMIUM'].includes(input.planCode)||typeof input.status!=='string'||!['ACTIVE','PAST_DUE','CANCELLED','EXPIRED'].includes(input.status)||!licenseIso(input.periodStart)||!licenseIso(input.periodEnd)||input.periodStart>=input.periodEnd||!licenseIso(input.createdAt)||!licenseIso(input.updatedAt))return licenseDomainFailure('COMMAND_LICENSE_SOURCE_INVALID');
 if(Object.hasOwn(input,'effectiveLimits')&&(!licenseObject(input.effectiveLimits)||Object.entries(input.effectiveLimits).some(([k,v])=>!['aiActionsPerMonth','followUpsPerMonth','recoveryActionsPerMonth'].includes(k)||!Number.isSafeInteger(v)||Number(v)<0)))return licenseDomainFailure('COMMAND_LICENSE_SOURCE_INVALID');
 if(Object.hasOwn(input,'source')!==Object.hasOwn(input,'catalogRef')||Object.hasOwn(input,'source')&&input.source!=='COMMAND_C04')return licenseDomainFailure('COMMAND_LICENSE_SOURCE_INVALID');
 try{resolveSubscriptionPlan(input as unknown as Subscription);}catch{return licenseDomainFailure('COMMAND_LICENSE_SOURCE_INVALID');}
 return licenseHash(input);
}
export function authorizeLicenseBinding(binding:unknown,scope:CommandLicenseScope,principal:CommandLicensePrincipal,nowMs:number):CommandLicenseWriteBinding {
 if(!validLicenseScope(scope)||![principal.tenant,principal.product,principal.source,principal.keyId].every(licenseId)||!positive(principal.generation)||!Number.isSafeInteger(nowMs)||!Number.isFinite(new Date(nowMs).getTime()))return licenseDomainFailure('COMMAND_LICENSE_AUTH_DENIED',403);
 if(!validLicenseWriteBinding(binding)||!binding.enabled||Date.parse(binding.expiresAt)<=nowMs||binding.generation!==principal.generation||!binding.keyIds.includes(principal.keyId)||!licenseScopeEqual(binding.scope,scope)||scope.command_tenant_id!==principal.tenant||scope.command_product_id!==principal.product||scope.command_source_id!==principal.source)return licenseDomainFailure('COMMAND_LICENSE_SCOPE_DENIED',403);
 return binding;
}
export function authorizeLicenseSnapshot(snapshot:CommandLicenseSnapshot,scope:CommandLicenseScope,principal:CommandLicensePrincipal,nowMs:number):CommandLicenseWriteBinding {
 const binding=authorizeLicenseBinding(snapshot.binding,scope,principal,nowMs);
 const tenant=snapshot.tenant;
 if(!licenseObject(tenant)||tenant.id!==scope.local_tenant_id||tenant.tenantId!==undefined&&tenant.tenantId!==scope.local_tenant_id)return licenseDomainFailure('COMMAND_LICENSE_TENANT_UNAVAILABLE',403);
 return binding;
}
export function currentLicenseProjection(snapshot:CommandLicenseSnapshot,scope:CommandLicenseScope):CommandLicenseResult['current'] {
 const state=snapshot.state,subscription=snapshot.subscription;
 let fingerprint:string|null=null;
 try{if(subscription!==null)fingerprint=licenseProjectionFingerprint(subscription);}catch{/* Report corruption without exposing source fields. */}
 if(state===null)return {revision:null,projection_sha256:fingerprint,integrity:subscription===null?'ABSENT':fingerprint&&licenseObject(subscription)&&subscription.tenantId===scope.local_tenant_id&&subscription.source===undefined?'UNMANAGED':'MISMATCH'};
 if(!validLicenseState(state)||!licenseScopeEqual(state.scope,scope))return {revision:null,projection_sha256:fingerprint,integrity:'MISMATCH'};
 const consistent=fingerprint===state.projectionSha256&&licenseObject(subscription)&&subscription.source==='COMMAND_C04'&&subscription.tenantId===scope.local_tenant_id&&subscription.planCode===state.planBinding.local_plan_code&&licenseObject(subscription.catalogRef)&&subscription.catalogRef.version===state.planBinding.catalog_version&&subscription.catalogRef.sha256===state.planBinding.catalog_sha256;
 return {revision:state.revision,projection_sha256:fingerprint,integrity:consistent?'CONSISTENT':'MISMATCH'};
}
function validReceipt(v:unknown):v is CommandLicenseReceiptRecord {
 return licenseObject(v)&&exact(v,['schema_version','command_id','scope','body_sha256','license_id','revision','applied_at','projection_sha256','binding_version'])&&v.schema_version==='atendevendeia.command.license.receipt-record.v1'&&licenseUuid(v.command_id)&&validLicenseScope(v.scope)&&licenseSha(v.body_sha256)&&licenseId(v.license_id)&&positive(v.revision)&&licenseIso(v.applied_at)&&licenseSha(v.projection_sha256)&&positive(v.binding_version);
}
function historicalReceipt(snapshot:CommandLicenseSnapshot,scope:CommandLicenseScope,commandId:string,license:string,hash:string):CommandLicenseReceiptRecord|null {
 if(snapshot.receipt===null)return null;
 if(!validReceipt(snapshot.receipt)||!licenseScopeEqual(snapshot.receipt.scope,scope)||snapshot.receipt.command_id!==commandId||snapshot.receipt.license_id!==license||snapshot.receipt.body_sha256!==hash)return licenseDomainFailure('COMMAND_LICENSE_IDEMPOTENCY_CONFLICT');
 return snapshot.receipt;
}
export function evaluateLicenseReceipt(snapshot:CommandLicenseSnapshot,request:CommandLicenseReceiptRequest,principal:CommandLicensePrincipal,nowMs:number):CommandLicenseResult {
 authorizeLicenseSnapshot(snapshot,request.scope,principal,nowMs);
 const receipt=historicalReceipt(snapshot,request.scope,request.command_id,request.license_id,request.body_sha256);
 return {outcome:receipt?'ALREADY_APPLIED':'NOT_FOUND',receipt,current:currentLicenseProjection(snapshot,request.scope)};
}
const activeNow=(s:Subscription,now:number)=>s.status==='ACTIVE'&&Date.parse(s.periodStart)<=now&&Date.parse(s.periodEnd)>now;
function canonicalLimits(subscription:Subscription,plan:CommandLicensePlanBinding):boolean{
 const definition=getVersionedPlanDefinition({version:plan.catalog_version,sha256:plan.catalog_sha256},plan.local_plan_code);
 return subscription.effectiveLimits===undefined||Object.entries(subscription.effectiveLimits).every(([k,v])=>Object.hasOwn(definition.limits,k)&&definition.limits[k]===v);
}
export function evaluateLicenseApply(snapshot:CommandLicenseSnapshot,request:CommandLicenseApplyRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number):CommandLicenseDecision {
 const binding=authorizeLicenseSnapshot(snapshot,request.scope,principal,nowMs);
 if(!licenseSha(bodySha256))return licenseDomainFailure('COMMAND_LICENSE_BODY_INVALID',400);
 const receipt=historicalReceipt(snapshot,request.scope,request.command_id,request.license_id,bodySha256);
 // Historical fact is independent from expiration, subsequent revisions or a
 // consumed adoption. Only the current authorization is required to expose it.
 if(receipt)return {result:{outcome:'ALREADY_APPLIED',receipt,current:currentLicenseProjection(snapshot,request.scope)},mutation:null};
 const renewal=request.schema_version===COMMAND_LICENSE_RENEW_SCHEMA;
 if(request.schema_version!==COMMAND_LICENSE_APPLY_SCHEMA&&!renewal)return licenseDomainFailure('COMMAND_LICENSE_BODY_INVALID',400);
 if(renewal&&(snapshot.state===null||!positive(request.expected_revision)||!licenseSha(request.expected_projection_sha256)||request.adoption_reference!==null))return licenseDomainFailure('COMMAND_LICENSE_RENEWAL_INVALID');
 if(!validLicensePlanBinding(request.plan_binding)||!licensePlanEqual(binding.planBinding,request.plan_binding))return licenseDomainFailure('COMMAND_LICENSE_PLAN_CONFLICT');
 if(!positive(request.revision)||!Number.isSafeInteger(request.expected_revision)||request.expected_revision<0||request.revision!==request.expected_revision+1)return licenseDomainFailure('COMMAND_LICENSE_REVISION_CONFLICT');
 if(!licenseIso(request.period_start)||!licenseIso(request.period_end)||request.period_start>=request.period_end||Date.parse(request.period_start)>nowMs||Date.parse(request.period_end)<=nowMs)return licenseDomainFailure('COMMAND_LICENSE_PERIOD_INVALID');
 const settlement=request.settlement_reference;
 if(!licenseObject(settlement)||!exact(settlement,['invoice_id','decision_id','period_start','period_end'])||!licenseId(settlement.invoice_id)||!licenseId(settlement.decision_id)||!licenseIso(settlement.period_start)||!licenseIso(settlement.period_end)||settlement.period_start>=settlement.period_end||request.period_end!==settlement.period_end)return licenseDomainFailure('COMMAND_LICENSE_SETTLEMENT_INVALID');
 const current=currentLicenseProjection(snapshot,request.scope);
 if(current.integrity==='MISMATCH'||request.expected_projection_sha256!==current.projection_sha256)return licenseDomainFailure('COMMAND_LICENSE_PROJECTION_CONFLICT');
 const previous=snapshot.subscription as Subscription|null,state=snapshot.state as CommandLicenseState|null;
 let adoption:CommandLicenseAdoption|null=null;
 if(state!==null){
  if(current.integrity!=='CONSISTENT'||state.licenseId!==request.license_id||state.revision!==request.expected_revision||!licensePlanEqual(state.planBinding,request.plan_binding)||!previous||!(renewal?previous.status==='ACTIVE'&&Date.parse(previous.periodStart)<=nowMs:activeNow(previous,nowMs))||request.adoption_reference!==null)return licenseDomainFailure('COMMAND_LICENSE_REVISION_CONFLICT');
  if(request.period_start!==previous.periodStart||request.period_end<=previous.periodEnd||settlement.period_start!==previous.periodEnd||settlement.period_end<=previous.periodEnd)return licenseDomainFailure('COMMAND_LICENSE_EXTENSION_INVALID');
 }else{
  if(request.expected_revision!==0)return licenseDomainFailure('COMMAND_LICENSE_REVISION_CONFLICT');
  if(previous===null){
   if(request.adoption_reference!==null||request.period_start!==settlement.period_start)return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_INVALID');
  }else{
   const reference=request.adoption_reference,ticket=snapshot.adoption;
   if(current.integrity!=='UNMANAGED'||previous.tenantId!==request.scope.local_tenant_id||!activeNow(previous,nowMs)||previous.planCode!==request.plan_binding.local_plan_code||!canonicalLimits(previous,request.plan_binding)||!reference||!validLicenseAdoption(ticket)||ticket.id!==reference.adoption_id||ticket.version!==reference.version||ticket.state!=='APPROVED'||Date.parse(ticket.expiresAt)<=nowMs||!licenseScopeEqual(ticket.scope,request.scope)||ticket.licenseId!==request.license_id||!licensePlanEqual(ticket.planBinding,request.plan_binding)||ticket.expectedProjectionSha256!==current.projection_sha256||request.period_start!==previous.periodStart||request.period_end<previous.periodEnd||settlement.period_start>previous.periodStart||settlement.period_end<previous.periodEnd)return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_INVALID');
   if(!Number.isSafeInteger(ticket.version+1))return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_INVALID');
   adoption={...ticket,version:ticket.version+1,state:'CONSUMED',consumedByCommandId:request.command_id,consumedAt:new Date(nowMs).toISOString()};
  }
 }
 const at=new Date(nowMs).toISOString();
 const subscription:Subscription={id:previous?.id??'command_'+licenseHash([request.scope,request.license_id]).slice(0,48),tenantId:request.scope.local_tenant_id,planCode:request.plan_binding.local_plan_code,status:'ACTIVE',periodStart:request.period_start,periodEnd:request.period_end,createdAt:previous?.createdAt??at,updatedAt:at,source:'COMMAND_C04',catalogRef:{version:request.plan_binding.catalog_version,sha256:request.plan_binding.catalog_sha256},...(previous?.effectiveLimits?{effectiveLimits:{...previous.effectiveLimits}}:{})};
 const fingerprint=licenseProjectionFingerprint(subscription);
 const applied:CommandLicenseReceiptRecord={schema_version:'atendevendeia.command.license.receipt-record.v1',command_id:request.command_id,scope:{...request.scope},body_sha256:bodySha256,license_id:request.license_id,revision:request.revision,applied_at:at,projection_sha256:fingerprint,binding_version:binding.version};
 const next:CommandLicenseState={scope:{...request.scope},licenseId:request.license_id,revision:request.revision,planBinding:{...request.plan_binding},projectionSha256:fingerprint,lastCommandId:request.command_id,appliedAt:at};
 return {result:{outcome:'APPLIED',receipt:applied,current:{revision:next.revision,projection_sha256:fingerprint,integrity:'CONSISTENT'}},mutation:{subscription,state:next,receipt:applied,adoption}};
}

/** C06 consumer execution. Payment/cancellation/refund decisions stay in
 * Command; this function only applies an explicitly authorized, signed local
 * entitlement projection. No new payment, quota reset or second state store. */
export function evaluateLicenseTransition(snapshot:CommandLicenseSnapshot,request:CommandLicenseTransitionRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number):CommandLicenseDecision{
 const binding=authorizeLicenseSnapshot(snapshot,request.scope,principal,nowMs);
 if(request.schema_version!==COMMAND_LICENSE_TRANSITION_SCHEMA||!licenseSha(bodySha256))return licenseDomainFailure('COMMAND_LICENSE_BODY_INVALID',400);
 const receipt=historicalReceipt(snapshot,request.scope,request.command_id,request.license_id,bodySha256);
 if(receipt)return {result:{outcome:'ALREADY_APPLIED',receipt,current:currentLicenseProjection(snapshot,request.scope)},mutation:null};
 const policy=binding.lifecyclePolicy;
 if(!policy||policy.policyId!==request.policy_id||policy.policyVersion!==request.policy_version||!policy.actions.includes(request.action))return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_POLICY_DENIED',403);
 const current=currentLicenseProjection(snapshot,request.scope),state=snapshot.state,prior=snapshot.subscription as Subscription|null;
 if(!validLicenseState(state)||!prior||current.integrity!=='CONSISTENT'||state.licenseId!==request.license_id||state.revision!==request.expected_revision||request.revision!==state.revision+1||current.projection_sha256!==request.expected_projection_sha256||!licensePlanEqual(state.planBinding,binding.planBinding))return licenseDomainFailure('COMMAND_LICENSE_PROJECTION_CONFLICT');
 const now=new Date(nowMs).toISOString();
 if(!licenseIso(request.effective_at)||request.effective_at>now||!licenseIso(request.period_start)||!licenseIso(request.period_end)||request.period_start>=request.period_end||!validLicensePlanBinding(request.plan_binding))return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
 const financial=request.financial_reference;
 // Fresh observation is a technical transport fence, not a commercial grace.
 if(financial&&(!licenseIso(financial.observed_at)||financial.observed_at>now||nowMs-Date.parse(financial.observed_at)>300000))return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_EVIDENCE_STALE');
 const samePlan=licensePlanEqual(state.planBinding,request.plan_binding),samePeriod=request.period_start===prior.periodStart&&request.period_end===prior.periodEnd;
 let status:Subscription['status'];let changedBinding:CommandLicenseWriteBinding|undefined;
 switch(request.action){
  case 'SUSPEND':
   if(prior.status!=='ACTIVE'||!samePlan||!samePeriod||request.effective_at<prior.periodEnd||financial?.kind!=='unpaid_verified')return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
   status='PAST_DUE';break;
  case 'CANCEL':
   if(!['ACTIVE','PAST_DUE','EXPIRED'].includes(prior.status)||!samePlan||!samePeriod||request.effective_at<prior.periodEnd||financial!==null||!request.consent_reference)return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
   status='CANCELLED';break;
  case 'REFUND_REVOKE':
   // A confirmed reversal and a policy authorizing revocation are distinct
   // from an instruction to issue a refund. Preserve original paid window.
   if(!['ACTIVE','PAST_DUE','EXPIRED'].includes(prior.status)||!samePlan||!samePeriod||financial?.kind!=='reversed_verified'||request.effective_at<prior.periodStart)return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
   status='CANCELLED';break;
  case 'REACTIVATE':
   if(prior.status!=='PAST_DUE'||!samePlan||financial?.kind!=='settled_verified'||!request.consent_reference||request.period_start<prior.periodEnd||request.effective_at!==request.period_start||request.period_end<=now)return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
   status='ACTIVE';break;
  case 'MIGRATE_PLAN':
   if(prior.status!=='ACTIVE'||samePlan||request.plan_binding.local_plan_code===prior.planCode||financial?.kind!=='settled_verified'||!request.consent_reference||request.period_start!==prior.periodEnd||request.effective_at!==request.period_start||request.period_end<=now||!policy.targetPlanBindings.some(p=>licensePlanEqual(p,request.plan_binding))||!Number.isSafeInteger(binding.version+1))return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
   status='ACTIVE';
   changedBinding={...binding,version:binding.version+1,planBinding:{...request.plan_binding},updatedAt:now,updatedBy:'command_lifecycle',approvalReference:request.approval_reference};break;
  default:return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
 }
 const subscription:Subscription={id:prior.id,tenantId:prior.tenantId,planCode:request.plan_binding.local_plan_code,status,periodStart:request.period_start,periodEnd:request.period_end,createdAt:prior.createdAt,updatedAt:now,source:'COMMAND_C04',catalogRef:{version:request.plan_binding.catalog_version,sha256:request.plan_binding.catalog_sha256},...(samePlan&&prior.effectiveLimits?{effectiveLimits:{...prior.effectiveLimits}}:{})};
 const fingerprint=licenseProjectionFingerprint(subscription);
 const applied:CommandLicenseReceiptRecord={schema_version:'atendevendeia.command.license.receipt-record.v1',command_id:request.command_id,scope:{...request.scope},body_sha256:bodySha256,license_id:request.license_id,revision:request.revision,applied_at:now,projection_sha256:fingerprint,binding_version:changedBinding?.version??binding.version};
 const next:CommandLicenseState={scope:{...request.scope},licenseId:request.license_id,revision:request.revision,planBinding:{...request.plan_binding},projectionSha256:fingerprint,lastCommandId:request.command_id,appliedAt:now};
 return {result:{outcome:'APPLIED',receipt:applied,current:{revision:next.revision,projection_sha256:fingerprint,integrity:'CONSISTENT'}},mutation:{subscription,state:next,receipt:applied,adoption:null,...(changedBinding?{binding:changedBinding}:{})}};
}
