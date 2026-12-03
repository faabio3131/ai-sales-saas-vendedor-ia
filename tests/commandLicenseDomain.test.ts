import {COMMAND_LICENSE_RENEW_SCHEMA,commandLicenseSha256,parseCommandLicenseTransitionBody,parseCommandLicenseMutationBody} from '../src/command/licenseContract';
import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {evaluateLicenseApply,evaluateLicenseTransition,evaluateLicenseReceipt,licenseProjectionFingerprint,validLicensePlanBinding,validLicenseAdoption,type CommandLicenseWriteBinding,type CommandLicenseAdoption,type CommandLicenseState} from '../src/command/licenseDomain';
import type {Subscription} from '../src/plans/model';
import {licenseNow,licenseScope,licensePrincipal,licenseRequest,licenseBodyHash,licenseReceiptRequest,licenseEmptySnapshot,licenseAfter,licenseExtension,licenseLegacySubscription,licenseAdoption,licenseTransition,lifecyclePolicy} from './commandLicenseSupport';

describe('C04 native license projection and authority',()=>{
 it('creates only a canonical, frozen-catalog subscription and durable projection evidence',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),decision=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow);
  expect(decision.result.outcome).toBe('APPLIED');expect(decision.mutation?.subscription).toMatchObject({tenantId:request.scope.local_tenant_id,source:'COMMAND_C04',planCode:'PRO',status:'ACTIVE',periodStart:request.period_start,periodEnd:request.period_end});
  expect(decision.result.receipt?.projection_sha256).toBe(licenseProjectionFingerprint(decision.mutation?.subscription));
  expect(decision.result.receipt?.body_sha256).toBe(licenseBodyHash(request));expect(decision.mutation?.state.scope).toEqual(request.scope);
  expect(snapshot.subscription).toBeNull();expect(Object.keys(decision.mutation??{}).sort()).toEqual(['adoption','receipt','state','subscription']);
 });
 it.each(['command_tenant_id','command_product_id','command_source_id','command_customer_id','customer_binding_id','command_subscription_id','local_tenant_id'] as const)('rejects changed %s without authorizing a different tenant',field=>{
  const request=licenseRequest();request.scope={...request.scope,[field]:'different_fixture'};
  expect(()=>evaluateLicenseApply(licenseEmptySnapshot(),request,licensePrincipal(),licenseBodyHash(request),licenseNow)).toThrow('COMMAND_LICENSE_SCOPE_DENIED');
 });
 it.each(['disabled','expired','generation','key','tenant'])('denies %s authority before any transition',variant=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),binding=snapshot.binding as CommandLicenseWriteBinding;
  if(variant==='disabled')binding.enabled=false;if(variant==='expired')binding.expiresAt=new Date(licenseNow).toISOString();if(variant==='generation')binding.generation++;if(variant==='key')binding.keyIds=['different_key'];if(variant==='tenant')snapshot.tenant={id:'wrong_tenant'};
  expect(()=>evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow)).toThrow(/COMMAND_LICENSE_(SCOPE_DENIED|TENANT_UNAVAILABLE)/);
 });
 it('keeps an exact historical receipt after expiration and a subsequent revision',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),next=licenseExtension(request,first),second=evaluateLicenseApply(licenseAfter(snapshot,first,false),next,licensePrincipal(),licenseBodyHash(next),licenseNow);
  const latest={...licenseAfter(snapshot,second),receipt:first.result.receipt};
  const duplicate=evaluateLicenseApply(latest,request,licensePrincipal(),licenseBodyHash(request),Date.parse('2027-02-01T00:00:00.000Z'));
  expect(duplicate.mutation).toBeNull();expect(duplicate.result).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{revision:1},current:{revision:2,integrity:'CONSISTENT'}});
  expect(evaluateLicenseReceipt(latest,licenseReceiptRequest(request),licensePrincipal(),licenseNow).receipt).toEqual(first.result.receipt);
 });
 it('does not require a mapping to remain grantable to recognize an authenticated historical receipt',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),after=licenseAfter(snapshot,first);
  (after.binding as CommandLicenseWriteBinding).planBinding={...request.plan_binding,catalog_version:'unknown_new_catalog'};
  expect(evaluateLicenseApply(after,request,licensePrincipal(),licenseBodyHash(request),licenseNow).result.outcome).toBe('ALREADY_APPLIED');
 });
 it('never exposes a historical receipt after revocation or accepts a changed body under the same id',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),after=licenseAfter(snapshot,first);
  expect(()=>evaluateLicenseApply(after,{...request,license_id:'other_license'},licensePrincipal(),licenseBodyHash(request),licenseNow)).toThrow('COMMAND_LICENSE_IDEMPOTENCY_CONFLICT');
  expect(()=>evaluateLicenseApply(after,request,licensePrincipal(),'a'.repeat(64),licenseNow)).toThrow('COMMAND_LICENSE_IDEMPOTENCY_CONFLICT');
  (after.binding as CommandLicenseWriteBinding).enabled=false;
  expect(()=>evaluateLicenseReceipt(after,licenseReceiptRequest(request),licensePrincipal(),licenseNow)).toThrow('COMMAND_LICENSE_SCOPE_DENIED');
 });
 it('rejects reuse of an operation across two authorized local tenants',()=>{
  const request=licenseRequest(),first=evaluateLicenseApply(licenseEmptySnapshot(),request,licensePrincipal(),licenseBodyHash(request),licenseNow),other=licenseRequest(licenseScope('license_beta')),snapshot=licenseEmptySnapshot(other.scope);
  other.command_id=request.command_id;snapshot.receipt=first.result.receipt;
  expect(()=>evaluateLicenseApply(snapshot,other,licensePrincipal(),licenseBodyHash(other),licenseNow)).toThrow('COMMAND_LICENSE_IDEMPOTENCY_CONFLICT');
 });
 it.each(['future','expired','financial-gap','financial-end'])('rejects incompatible %s initial periods',kind=>{
  const request=licenseRequest();
  if(kind==='future')request.period_start='2026-12-01T00:00:00.000Z';if(kind==='expired')request.period_end=new Date(licenseNow).toISOString();if(kind==='financial-gap')request.settlement_reference.period_start='2026-11-15T00:00:00.000Z';if(kind==='financial-end')request.settlement_reference.period_end='2026-12-15T00:00:00.000Z';
  expect(()=>evaluateLicenseApply(licenseEmptySnapshot(),request,licensePrincipal(),licenseBodyHash(request),licenseNow)).toThrow(/COMMAND_LICENSE_(PERIOD_INVALID|SETTLEMENT_INVALID|ADOPTION_INVALID)/);
 });
 it.each(['unknown-catalog','changed-hash','changed-mapping','changed-plan'])('rejects %s before granting new rights',kind=>{
  const request=licenseRequest();if(kind==='unknown-catalog')request.plan_binding.catalog_version='unknown';if(kind==='changed-hash')request.plan_binding.catalog_sha256='b'.repeat(64);if(kind==='changed-mapping')request.plan_binding.mapping_revision=2;if(kind==='changed-plan')request.plan_binding.local_plan_code='PREMIUM';
  expect(()=>evaluateLicenseApply(licenseEmptySnapshot(),request,licensePrincipal(),licenseBodyHash(request),licenseNow)).toThrow('COMMAND_LICENSE_PLAN_CONFLICT');
 });
 it('extends a currently active grant only with contiguous paid coverage and the same mapping',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),next=licenseExtension(request,first),after=licenseAfter(snapshot,first,false);
  const second=evaluateLicenseApply(after,next,licensePrincipal(),licenseBodyHash(next),licenseNow);
  expect(second.mutation?.subscription).toMatchObject({id:first.mutation?.subscription.id,createdAt:first.mutation?.subscription.createdAt,periodStart:request.period_start,periodEnd:next.period_end});
  expect(()=>evaluateLicenseApply(after,next,licensePrincipal(),licenseBodyHash(next),Date.parse(request.period_end))).toThrow('COMMAND_LICENSE_REVISION_CONFLICT');
  next.settlement_reference.period_start='2026-12-02T00:00:00.000Z';expect(()=>evaluateLicenseApply(after,next,licensePrincipal(),licenseBodyHash(next),licenseNow)).toThrow('COMMAND_LICENSE_EXTENSION_INVALID');
  next.settlement_reference.period_start='2026-11-30T00:00:00.000Z';expect(()=>evaluateLicenseApply(after,next,licensePrincipal(),licenseBodyHash(next),licenseNow)).toThrow('COMMAND_LICENSE_EXTENSION_INVALID');
 });
 it.each(['revision','fingerprint','external-write','missing-state','changed-origin'])('rejects %s while retaining the existing projection',kind=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),next=licenseExtension(request,first),after=licenseAfter(snapshot,first,false);
  if(kind==='revision'){next.expected_revision=2;next.revision=3;}if(kind==='fingerprint')next.expected_projection_sha256='a'.repeat(64);if(kind==='external-write')(after.subscription as Subscription).periodEnd='2026-12-02T00:00:00.000Z';if(kind==='missing-state')after.state=null;if(kind==='changed-origin')(after.state as CommandLicenseState).scope={...request.scope,command_customer_id:'different_customer'};
  const before=structuredClone(after);expect(()=>evaluateLicenseApply(after,next,licensePrincipal(),licenseBodyHash(next),licenseNow)).toThrow(/COMMAND_LICENSE_(REVISION_CONFLICT|PROJECTION_CONFLICT)/);expect(after).toEqual(before);
 });
 it('requires a specific current adoption, preserves ids and consumes the authorization with the mutation',()=>{
  const request=licenseRequest(),subscription=licenseLegacySubscription(),adoption=licenseAdoption(request,subscription),snapshot={...licenseEmptySnapshot(),subscription,adoption};
  request.expected_projection_sha256=licenseProjectionFingerprint(subscription);request.adoption_reference={adoption_id:adoption.id,version:adoption.version};
  const result=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow);
  expect(result.mutation?.subscription).toMatchObject({id:subscription.id,createdAt:subscription.createdAt,source:'COMMAND_C04'});expect(result.mutation?.adoption).toMatchObject({state:'CONSUMED',version:2,consumedByCommandId:request.command_id});
  const history=licenseAfter(snapshot,result);expect(evaluateLicenseApply(history,request,licensePrincipal(),licenseBodyHash(request),Date.parse('2026-12-02T00:00:00.000Z')).mutation).toBeNull();
 });
 it.each(['absent','revoked','expired-ticket','wrong-version','wrong-fingerprint','wrong-license','inactive','expired-subscription','custom-limits','partial-consumption','overflow'])('rejects %s adoption without reactivation or normalization',kind=>{
  const request=licenseRequest(),subscription=licenseLegacySubscription(),adoption=licenseAdoption(request,subscription),snapshot={...licenseEmptySnapshot(),subscription,adoption:adoption as CommandLicenseAdoption|null};
  request.expected_projection_sha256=licenseProjectionFingerprint(subscription);request.adoption_reference={adoption_id:adoption.id,version:adoption.version};
  if(kind==='absent')snapshot.adoption=null;if(kind==='revoked')adoption.state='REVOKED';if(kind==='expired-ticket')adoption.expiresAt=new Date(licenseNow).toISOString();if(kind==='wrong-version')request.adoption_reference.version=2;if(kind==='wrong-fingerprint')adoption.expectedProjectionSha256='b'.repeat(64);if(kind==='wrong-license')adoption.licenseId='wrong_license';
  if(kind==='inactive')subscription.status='CANCELLED';if(kind==='expired-subscription')subscription.periodEnd=new Date(licenseNow).toISOString();if(kind==='custom-limits')subscription.effectiveLimits={aiActionsPerMonth:50001};
  if(kind==='partial-consumption')adoption.consumedByCommandId=request.command_id;if(kind==='overflow'){adoption.version=Number.MAX_SAFE_INTEGER;request.adoption_reference.version=adoption.version;}
  request.expected_projection_sha256=licenseProjectionFingerprint(subscription);adoption.expectedProjectionSha256=kind==='wrong-fingerprint'?'b'.repeat(64):request.expected_projection_sha256;
  const before=structuredClone(snapshot);expect(()=>evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow)).toThrow('COMMAND_LICENSE_ADOPTION_INVALID');expect(snapshot).toEqual(before);
 });
 it('fingerprints recognized fields deterministically and refuses unknown or incoherent state',()=>{
  const a=licenseLegacySubscription(),b=Object.fromEntries(Object.entries(a).reverse());expect(licenseProjectionFingerprint(a)).toBe(licenseProjectionFingerprint(b));
  expect(()=>licenseProjectionFingerprint({...a,private_note:'do not silently drop'})).toThrow('COMMAND_LICENSE_SOURCE_INVALID');
  expect(()=>licenseProjectionFingerprint({...a,source:'COMMAND_C04'})).toThrow('COMMAND_LICENSE_SOURCE_INVALID');
  expect(()=>licenseProjectionFingerprint({...a,source:undefined,catalogRef:undefined})).toThrow('COMMAND_LICENSE_SOURCE_INVALID');
 });
 it('does not coerce arrays or objects into recognized enums',()=>{
  const request=licenseRequest(),subscription=licenseLegacySubscription(),adoption=licenseAdoption(request,subscription);
  expect(validLicensePlanBinding({...request.plan_binding,local_plan_code:['PRO']})).toBe(false);
  expect(validLicenseAdoption({...adoption,state:['APPROVED']})).toBe(false);
  expect(()=>licenseProjectionFingerprint({...subscription,planCode:['PRO']})).toThrow('COMMAND_LICENSE_SOURCE_INVALID');
  expect(()=>licenseProjectionFingerprint({...subscription,status:['ACTIVE']})).toThrow('COMMAND_LICENSE_SOURCE_INVALID');
 });
 it('reports absent receipts and integrity divergence without claiming a new grant',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot();expect(evaluateLicenseReceipt(snapshot,licenseReceiptRequest(request),licensePrincipal(),licenseNow)).toEqual({outcome:'NOT_FOUND',receipt:null,current:{revision:null,projection_sha256:null,integrity:'ABSENT'}});
  const first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),after=licenseAfter(snapshot,first);(after.subscription as Subscription).updatedAt='2026-11-30T12:00:01.000Z';
  expect(evaluateLicenseReceipt(after,licenseReceiptRequest(request),licensePrincipal(),licenseNow)).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{command_id:request.command_id},current:{integrity:'MISMATCH'}});
  const missing={...licenseReceiptRequest(request),command_id:randomUUID()};expect(evaluateLicenseReceipt({...after,receipt:null},missing,licensePrincipal(),licenseNow).outcome).toBe('NOT_FOUND');
 });
 it('reports catalog or tenant divergence as integrity mismatch while retaining the exact receipt',()=>{
  const request=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,request,licensePrincipal(),licenseBodyHash(request),licenseNow),after=licenseAfter(snapshot,first);
  (after.state as CommandLicenseState).planBinding={...request.plan_binding,catalog_version:'unknown_new_catalog'};
  expect(evaluateLicenseReceipt(after,licenseReceiptRequest(request),licensePrincipal(),licenseNow)).toMatchObject({outcome:'ALREADY_APPLIED',receipt:first.result.receipt,current:{integrity:'MISMATCH'}});
  const legacy=licenseLegacySubscription({...request.scope,local_tenant_id:'foreign_tenant'});
  expect(evaluateLicenseReceipt({...snapshot,subscription:legacy},licenseReceiptRequest(request),licensePrincipal(),licenseNow)).toMatchObject({outcome:'NOT_FOUND',current:{integrity:'MISMATCH'}});
 });
});

 describe('C06 explicit paid renewal',()=>{
 it('renews a managed same-plan license at and after exclusive expiration without extending unpaid coverage',()=>{
  const initial=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,initial,licensePrincipal(),licenseBodyHash(initial),licenseNow),after=licenseAfter(snapshot,first,false);
  const renewal={...licenseExtension(initial,first),schema_version:COMMAND_LICENSE_RENEW_SCHEMA as typeof COMMAND_LICENSE_RENEW_SCHEMA};
  for(const now of [Date.parse(initial.period_end),Date.parse(initial.period_end)+86400000]){
   const next=evaluateLicenseApply(after,renewal,licensePrincipal(),licenseBodyHash(renewal),now);
   expect(next.mutation?.subscription).toMatchObject({id:first.mutation?.subscription.id,status:'ACTIVE',periodStart:initial.period_start,periodEnd:renewal.period_end});
   expect(next.result.receipt?.revision).toBe(2);
  }
  expect(()=>evaluateLicenseApply(after,renewal,licensePrincipal(),licenseBodyHash(renewal),Date.parse(renewal.period_end))).toThrow('COMMAND_LICENSE_PERIOD_INVALID');
  const gap={...renewal,settlement_reference:{...renewal.settlement_reference,period_start:'2026-12-02T00:00:00.000Z'}};
  expect(()=>evaluateLicenseApply(after,gap,licensePrincipal(),licenseBodyHash(gap),Date.parse(initial.period_end))).toThrow('COMMAND_LICENSE_EXTENSION_INVALID');
 });
 it('refuses first grant, adoption, changed fingerprint and explicit inactive states',()=>{
  const initial=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,initial,licensePrincipal(),licenseBodyHash(initial),licenseNow),after=licenseAfter(snapshot,first,false);
  const renewal={...licenseExtension(initial,first),schema_version:COMMAND_LICENSE_RENEW_SCHEMA as typeof COMMAND_LICENSE_RENEW_SCHEMA};
  expect(()=>evaluateLicenseApply(snapshot,{...initial,schema_version:COMMAND_LICENSE_RENEW_SCHEMA},licensePrincipal(),licenseBodyHash(initial),licenseNow)).toThrow('COMMAND_LICENSE_RENEWAL_INVALID');
  for(const status of ['PAST_DUE','CANCELLED','EXPIRED'] as const){
   const subscription={...(after.subscription as Subscription),status};
   const hash=licenseProjectionFingerprint(subscription);
   const inactive={...after,subscription,state:{...(after.state as CommandLicenseState),projectionSha256:hash}};
   expect(()=>evaluateLicenseApply(inactive,{...renewal,expected_projection_sha256:hash},licensePrincipal(),licenseBodyHash(renewal),Date.parse(initial.period_end))).toThrow('COMMAND_LICENSE_REVISION_CONFLICT');
  }
 });
});

describe('C06 local entitlement transition authority',()=>{
 function setup(){
  const initial=licenseRequest(),snapshot=licenseEmptySnapshot(),first=evaluateLicenseApply(snapshot,initial,licensePrincipal(),licenseBodyHash(initial),licenseNow);
  const after=licenseAfter(snapshot,first,false),at=Date.parse(initial.period_end)+1;
  return {initial,first,after,at};
 }
 const sha=(request:unknown)=>commandLicenseSha256(JSON.stringify(request));
 it('requires explicit versioned policy; validates exact signed transition schema',()=>{
  const h=setup(),request=licenseTransition(h.initial,h.first.result,'SUSPEND',h.at);
  expect(parseCommandLicenseMutationBody(Buffer.from(JSON.stringify(request)))).toEqual(request);
  expect(()=>parseCommandLicenseTransitionBody(Buffer.from(JSON.stringify({...request,settlement_reference:{}})))).toThrow();
  expect(()=>parseCommandLicenseTransitionBody(Buffer.from(JSON.stringify({...request,financial_reference:{...request.financial_reference,kind:'settled_verified'}})))).toThrow();
  expect(()=>evaluateLicenseTransition(h.after,request,licensePrincipal(),sha(request),h.at)).toThrow('COMMAND_LICENSE_LIFECYCLE_POLICY_DENIED');
  const binding=h.after.binding as CommandLicenseWriteBinding;binding.lifecyclePolicy=lifecyclePolicy();
  expect(()=>evaluateLicenseTransition(h.after,{...request,policy_version:2},licensePrincipal(),sha(request),h.at)).toThrow('COMMAND_LICENSE_LIFECYCLE_POLICY_DENIED');
  expect(()=>evaluateLicenseTransition(h.after,request,licensePrincipal(),sha(request),h.at-2)).toThrow('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
  expect(()=>evaluateLicenseTransition(h.after,request,licensePrincipal(),sha(request),h.at+300001)).toThrow('COMMAND_LICENSE_LIFECYCLE_EVIDENCE_STALE');
 });
 it('suspends only expired paid coverage and reactivates PAST_DUE only with a new paid period',()=>{
  const h=setup(),binding=h.after.binding as CommandLicenseWriteBinding;binding.lifecyclePolicy=lifecyclePolicy();
  const suspend=licenseTransition(h.initial,h.first.result,'SUSPEND',h.at),held=evaluateLicenseTransition(h.after,suspend,licensePrincipal(),sha(suspend),h.at);
  expect(held.mutation?.subscription).toMatchObject({status:'PAST_DUE',periodStart:h.initial.period_start,periodEnd:h.initial.period_end});
  const after=licenseAfter(h.after,held,false),reactivate=licenseTransition(suspend,held.result,'REACTIVATE',h.at);
  const active=evaluateLicenseTransition(after,reactivate,licensePrincipal(),sha(reactivate),h.at);
  expect(active.mutation?.subscription).toMatchObject({id:h.first.mutation?.subscription.id,status:'ACTIVE',periodStart:h.initial.period_end,periodEnd:reactivate.period_end});
  const bad={...reactivate,period_start:h.initial.period_start,effective_at:h.initial.period_start};
  expect(()=>evaluateLicenseTransition(after,bad,licensePrincipal(),sha(bad),h.at)).toThrow('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
 });
 it('migrates only a permitted plan at the next paid cycle; preserves identity and moves the binding in the same mutation',()=>{
  const h=setup(),binding=h.after.binding as CommandLicenseWriteBinding;binding.lifecyclePolicy=lifecyclePolicy();
  const change=licenseTransition(h.initial,h.first.result,'MIGRATE_PLAN',h.at),result=evaluateLicenseTransition(h.after,change,licensePrincipal(),sha(change),h.at);
  expect(result.mutation?.subscription).toMatchObject({id:h.first.mutation?.subscription.id,planCode:'PREMIUM',status:'ACTIVE',periodStart:h.initial.period_end});
  expect(result.mutation?.binding).toMatchObject({version:2,planBinding:change.plan_binding});
  expect(result.result.receipt?.binding_version).toBe(2);
  expect(()=>evaluateLicenseTransition(h.after,{...change,plan_binding:{...change.plan_binding,mapping_id:'foreign'}},licensePrincipal(),sha(change),h.at)).toThrow('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
 });
 it.each(['CANCEL','REFUND_REVOKE'] as const)('keeps %s terminal without inventing or rewriting payment history',action=>{
  const h=setup(),binding=h.after.binding as CommandLicenseWriteBinding;binding.lifecyclePolicy=lifecyclePolicy();
  const at=action==='REFUND_REVOKE'?licenseNow:h.at,request=licenseTransition(h.initial,h.first.result,action,at);
  const ended=evaluateLicenseTransition(h.after,request,licensePrincipal(),sha(request),at);
  expect(ended.mutation?.subscription).toMatchObject({status:'CANCELLED',periodEnd:h.initial.period_end});
  const after=licenseAfter(h.after,ended,false),reactivate=licenseTransition(request,ended.result,'REACTIVATE',h.at);
  expect(()=>evaluateLicenseTransition(after,reactivate,licensePrincipal(),sha(reactivate),h.at)).toThrow('COMMAND_LICENSE_LIFECYCLE_TERMS_INVALID');
 });
});
