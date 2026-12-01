import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import * as currentCatalog from '../src/plans/catalog';
import type {PlanCatalogReference,PlanCode,Subscription} from '../src/plans/model';
import {FeatureEntitlementService} from '../src/plans/service';
import {T12_CATALOG_V1_CANONICAL_JSON,T12_CATALOG_V1_REFERENCE,T12_CATALOG_V1_SHA256,T12_CATALOG_V1_VERSION,getVersionedPlanDefinition,resolveSubscriptionLimits,resolveSubscriptionPlan} from '../src/plans/versionedCatalog';
import {activePlan,planAllows} from '../src/retail/plan';
import {buildCommandCommercialSnapshot} from '../src/command/readModel';

const now='2026-11-30T12:00:00.000Z';
const codes:PlanCode[]=['BASIC','STANDARD','PRO','PREMIUM'];
const subscription=(extra:Record<string,unknown>={}):Subscription=>({id:'sub_catalog',tenantId:'tenant_catalog',planCode:'PRO',status:'ACTIVE',periodStart:'2020-01-01T00:00:00.000Z',periodEnd:'2099-01-01T00:00:00.000Z',createdAt:'2020-01-01T00:00:00.000Z',updatedAt:'2026-11-01T00:00:00.000Z',...extra} as Subscription);
const granted=(extra:Record<string,unknown>={})=>subscription({source:'COMMAND_C04',catalogRef:{...T12_CATALOG_V1_REFERENCE},...extra});
const service=(sub:Subscription)=>new FeatureEntitlementService({findByTenant:async()=>sub,upsert:async value=>value});
const read=(sub:Subscription)=>buildCommandCommercialSnapshot([sub.tenantId],[{tenantId:sub.tenantId,subscription:sub}],now);
afterEach(()=>vi.restoreAllMocks());

describe('C04 immutable T12 catalogue and every entitlement reader',()=>{
 it('publishes exactly the existing four plans with stable canonical bytes and a pinned digest',()=>{
  const published=readFileSync(new URL('../src/plans/catalogs/t12-v1.json',import.meta.url));
  expect(published.toString('utf8')).toBe(T12_CATALOG_V1_CANONICAL_JSON);
  expect(T12_CATALOG_V1_VERSION).toBe('atendevendeia.t12.v1');
  expect(published.byteLength).toBe(1061);
  expect(createHash('sha256').update(published).digest('hex')).toBe('b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918');
  expect(T12_CATALOG_V1_SHA256).toBe(T12_CATALOG_V1_REFERENCE.sha256);
  expect(JSON.parse(T12_CATALOG_V1_CANONICAL_JSON)).toMatchObject({schema_version:'atendevendeia.plan-catalog.v1',version:T12_CATALOG_V1_VERSION,product_code:'ATENDEVENDEIA'});
  for(const code of codes)expect(getVersionedPlanDefinition(T12_CATALOG_V1_REFERENCE,code)).toEqual(currentCatalog.getPlanDefinition(code));
 });
 it('does not expose mutable snapshot, feature, limit or reference objects to a caller',()=>{
  const plan=getVersionedPlanDefinition(T12_CATALOG_V1_REFERENCE,'BASIC');
  expect(Reflect.set(plan,'code','PREMIUM')).toBe(false);
  expect(Reflect.set(plan.features,0,'AUTONOMOUS_SALES')).toBe(false);
  expect(Reflect.set(plan.limits,'aiActionsPerMonth',Number.MAX_SAFE_INTEGER)).toBe(false);
  expect(Reflect.set(T12_CATALOG_V1_REFERENCE,'version','future')).toBe(false);
  expect(plan.features).not.toContain('AUTONOMOUS_SALES');
  expect(plan.limits.aiActionsPerMonth).toBe(500);
 });
 it.each([
  undefined,null,{}, {version:T12_CATALOG_V1_VERSION},
  {...T12_CATALOG_V1_REFERENCE,version:'unpublished'},
  {...T12_CATALOG_V1_REFERENCE,sha256:'a'.repeat(64)},
  {...T12_CATALOG_V1_REFERENCE,sha256:T12_CATALOG_V1_SHA256.toUpperCase()},
  {...T12_CATALOG_V1_REFERENCE,features:['AUTONOMOUS_SALES']},
  {version:'atendevendeia.t12.catalog.v1',sha256:'5bb33458e08138eabff9bc56ee6f4da6fb24adba9c6f9715b1cbe9909ecd4025'},
 ])('never falls back to the default catalogue for an invalid published reference: %j',reference=>{
  expect(()=>getVersionedPlanDefinition(reference as PlanCatalogReference,'PRO')).toThrowError(expect.objectContaining({code:'SUBSCRIPTION_CATALOG_INVALID'}));
 });
 it.each([
  {source:'COMMAND_C04'},
  {source:undefined},
  {catalogRef:undefined},
  {source:undefined,catalogRef:undefined},
  {source:'COMMAND_C04',catalogRef:undefined},
  {catalogRef:T12_CATALOG_V1_REFERENCE},
  {source:'LOCAL',catalogRef:T12_CATALOG_V1_REFERENCE},
  {source:null},
  {source:'COMMAND_C04',catalogRef:null},
  {source:'COMMAND_C04',catalogRef:{...T12_CATALOG_V1_REFERENCE,version:'future'}},
 ])('rejects incomplete or inconsistent provenance across service, T12 and C08: %j',async change=>{
  const sub=subscription(change);
  expect(()=>resolveSubscriptionPlan(sub)).toThrowError(expect.objectContaining({code:'SUBSCRIPTION_CATALOG_INVALID'}));
  expect(activePlan(sub,sub.tenantId,Date.parse(now))).toBeNull();
  expect(()=>read(sub)).toThrow('COMMAND_READ_SOURCE_INVALID');
  await expect(service(sub).getPlan(sub.tenantId)).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
  await expect(service(sub).getLimits(sub.tenantId)).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
 });
 it.each([
  {commandCatalog:undefined},
  {commandLicense:undefined},
  {commandCatalog:T12_CATALOG_V1_REFERENCE},
  {commandLicense:{revision:1}},
  {commandCatalog:T12_CATALOG_V1_REFERENCE,commandLicense:{revision:1}},
 ])('rejects foreign metadata in both local and C04 records without a mutable fallback: %j',async foreign=>{
  const mutable=vi.spyOn(currentCatalog,'getPlanDefinition');
  for(const sub of [subscription(foreign),granted(foreign)]){
   expect(()=>resolveSubscriptionPlan(sub)).toThrowError(expect.objectContaining({code:'SUBSCRIPTION_CATALOG_INVALID'}));
   expect(planAllows(sub,sub.tenantId,Date.parse(now),'AI_CHAT')).toBe(false);
   expect(()=>read(sub)).toThrow('COMMAND_READ_SOURCE_INVALID');
   await expect(service(sub).getPlan(sub.tenantId)).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
   await expect(service(sub).getLimits(sub.tenantId)).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
  }
  expect(mutable).not.toHaveBeenCalled();
 });
 it.each([
  {aiActionsPerMonth:10001}, {aiActionsPerMonth:-1}, {aiActionsPerMonth:0.5},
  {unknown:1}, {aiActionsPerMonth:Infinity}, null, ['aiActionsPerMonth'],
 ])('rejects a C04 limit override even when the period, plan and reference are valid: %j',effectiveLimits=>{
  const sub=granted({effectiveLimits});
  expect(()=>resolveSubscriptionLimits(sub)).toThrowError(expect.objectContaining({code:'SUBSCRIPTION_CATALOG_INVALID'}));
  expect(planAllows(sub,sub.tenantId,Date.parse(now),'AI_CHAT')).toBe(false);
  expect(()=>read(sub)).toThrow('COMMAND_READ_SOURCE_INVALID');
 });
 it('accepts only canonical repeated limits for C04 and preserves local legacy overrides until adoption',async()=>{
  const managed=granted({effectiveLimits:{aiActionsPerMonth:10000}}),legacy=subscription({effectiveLimits:{aiActionsPerMonth:3}});
  expect(await service(managed).getLimits(managed.tenantId)).toEqual({aiActionsPerMonth:10000,followUpsPerMonth:3000,recoveryActionsPerMonth:1000});
  expect(await service(legacy).getLimits(legacy.tenantId)).toEqual({aiActionsPerMonth:3,followUpsPerMonth:3000,recoveryActionsPerMonth:1000});
  expect(read(legacy).entitlements[0].limits.aiActionsPerMonth).toBe(3);
 });
 it('keeps purchased rights immutable across a later default catalogue change, including T12, Evolution gating and C08',async()=>{
  const sub=granted(),legacy=subscription();
  const before=resolveSubscriptionPlan(sub);
  vi.spyOn(currentCatalog,'getPlanDefinition').mockImplementation(code=>({code,features:['QUOTE'],limits:{aiActionsPerMonth:1,followUpsPerMonth:0,recoveryActionsPerMonth:0}}));
  expect(resolveSubscriptionPlan(sub)).toEqual(before);
  expect(resolveSubscriptionPlan(legacy).features).toEqual(['QUOTE']);
  expect(await service(sub).canUse(sub.tenantId,'PAYMENTS')).toBe(true);
  expect(await service(sub).getLimits(sub.tenantId)).toEqual(before.limits);
  expect(planAllows(sub,sub.tenantId,Date.parse(now),'MULTISECTOR_OPERATIONS')).toBe(true);
  expect(planAllows(sub,sub.tenantId,Date.parse(now),'AI_CHAT')).toBe(true);
  expect(planAllows(legacy,legacy.tenantId,Date.parse(now),'AI_CHAT')).toBe(false);
  expect(read(sub).entitlements[0]).toMatchObject({active:true,features:[...before.features],limits:{...before.limits}});
  // C08's global catalogue is current inventory, not the authority of a grant.
  expect(read(sub).catalog.find(plan=>plan.code==='PRO')?.limits.aiActionsPerMonth).toBe(1);
 });
 it('preserves the four plan feature boundaries and does not bypass tenancy or lifecycle',async()=>{
  for(const code of codes){
   const sub=granted({planCode:code}),entitlements=service(sub);
   expect(await entitlements.canUse(sub.tenantId,'MULTISECTOR_OPERATIONS')).toBe(true);
   expect(await entitlements.canUse(sub.tenantId,'PAYMENTS')).toBe(code!=='BASIC');
   expect(await entitlements.canUse(sub.tenantId,'AUTONOMOUS_SALES')).toBe(code==='PREMIUM');
   expect(planAllows(sub,'foreign',Date.parse(now),'AI_CHAT')).toBe(false);
  }
  for(const change of [{status:'EXPIRED'},{status:'CANCELLED'},{periodEnd:now},{periodStart:'2098-01-01T00:00:00.000Z'}]){
   const sub=granted(change);
   expect(planAllows(sub,sub.tenantId,Date.parse(now),'AI_CHAT')).toBe(false);
   expect(read(sub).entitlements[0].active).toBe(false);
  }
  const wrong=granted({tenantId:'foreign'});
  await expect(service(wrong).getPlan('tenant_catalog')).rejects.toMatchObject({code:'SUBSCRIPTION_OUT_OF_PERIOD'});
 });
 it('never grants plan features with a forged reference through the public entitlement service',async()=>{
  const sub=granted({catalogRef:{...T12_CATALOG_V1_REFERENCE,sha256:'0'.repeat(64)}});
  await expect(service(sub).getPlan(sub.tenantId)).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
  await expect(service(sub).getLimits(sub.tenantId)).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
 });
});
