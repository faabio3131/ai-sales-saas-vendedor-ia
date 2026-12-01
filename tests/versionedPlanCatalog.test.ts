import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {getPlanDefinition} from '../src/plans/catalog';
import type {PlanCode,PlanDefinition,Subscription} from '../src/plans/model';
import {T12_PLAN_CATALOG_V1,T12_PLAN_CATALOG_V1_CANONICAL,T12_PLAN_CATALOG_V1_REFERENCE,getSubscriptionPlanDefinition,getVersionedPlanDefinition} from '../src/plans/versionedCatalog';
import {FeatureEntitlementService} from '../src/plans/service';
import {activePlan,planAllows} from '../src/retail/plan';
import {buildCommandCommercialSnapshot} from '../src/command/readModel';

const now=Date.parse('2026-12-01T00:00:00.000Z');
const plans:PlanCode[]=['BASIC','STANDARD','PRO','PREMIUM'];
const subscription=(extra:Partial<Subscription>={}):Subscription=>({
 id:'license_local',tenantId:'local',planCode:'BASIC',status:'ACTIVE',
 periodStart:'2026-11-01T00:00:00.000Z',periodEnd:'2027-01-01T00:00:00.000Z',
 createdAt:'2026-11-01T00:00:00.000Z',updatedAt:'2026-11-01T00:00:00.000Z',...extra,
});
const entitlement=(row:Subscription)=>new FeatureEntitlementService({findByTenant:async()=>row,upsert:async s=>s});
const snapshot=(row:Subscription)=>buildCommandCommercialSnapshot(['local'],[{tenantId:'local',subscription:row}],new Date(now).toISOString());
afterEach(()=>vi.restoreAllMocks());

describe('immutable Command T12 catalog and entitlement resolution',()=>{
 it('pins canonical UTF-8 bytes and SHA independently of the mutable local catalog',()=>{
  const raw=readFileSync(new URL('./fixtures/command-c04/t12-catalog-v1.canonical.json',import.meta.url));
  expect(raw.toString('utf8')).toBe(T12_PLAN_CATALOG_V1_CANONICAL);
  expect(createHash('sha256').update(raw).digest('hex')).toBe('b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918');
  expect(T12_PLAN_CATALOG_V1_REFERENCE).toEqual({version:'atendevendeia.t12.v1',sha256:createHash('sha256').update(raw).digest('hex')});
  expect(JSON.parse(raw.toString())).toEqual(T12_PLAN_CATALOG_V1);
  for(const code of plans){
   const plan=getVersionedPlanDefinition(code,T12_PLAN_CATALOG_V1_REFERENCE)!;
   expect(plan).toEqual(getPlanDefinition(code));expect(plan).not.toBe(getPlanDefinition(code));
   expect(Object.isFrozen(plan)).toBe(true);expect(Object.isFrozen(plan.features)).toBe(true);expect(Object.isFrozen(plan.limits)).toBe(true);
  }
  expect(Object.isFrozen(T12_PLAN_CATALOG_V1)).toBe(true);expect(Object.isFrozen(T12_PLAN_CATALOG_V1.plans)).toBe(true);
  expect(()=>{(T12_PLAN_CATALOG_V1.plans.BASIC.limits as Record<string,number>).aiActionsPerMonth=1;}).toThrow();
 });
 it.each([undefined,null,[],{},
  {version:'atendevendeia.t12.v2',sha256:T12_PLAN_CATALOG_V1_REFERENCE.sha256},
  {version:T12_PLAN_CATALOG_V1_REFERENCE.version,sha256:'0'.repeat(64)},
  {...T12_PLAN_CATALOG_V1_REFERENCE,sha256:T12_PLAN_CATALOG_V1_REFERENCE.sha256.toUpperCase()},
  {...T12_PLAN_CATALOG_V1_REFERENCE,extra:true},
 ])('fails closed for present invalid/unknown catalog references: %j',async reference=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const row={...subscription(),commandCatalog:reference} as Subscription;
  expect(getVersionedPlanDefinition('BASIC',reference)).toBeNull();
  expect(getSubscriptionPlanDefinition(row)).toBeNull();expect(activePlan(row,'local',now)).toBeNull();
  expect(planAllows(row,'local',now,'AI_CHAT')).toBe(false);
  await expect(entitlement(row).getPlan('local')).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
  await expect(entitlement(row).getLimits('local')).rejects.toMatchObject({code:'SUBSCRIPTION_CATALOG_INVALID'});
  expect(()=>snapshot(row)).toThrowError(expect.objectContaining({code:'COMMAND_READ_SOURCE_INVALID'}));
 });
 it('does not interpret unknown plan codes or Command metadata without a catalog as a local subscription',()=>{
  for(const code of ['UNKNOWN','basic','__proto__','constructor'])expect(getVersionedPlanDefinition(code,T12_PLAN_CATALOG_V1_REFERENCE)).toBeNull();
  const row={...subscription(),commandLicense:{license_id:'license'}};
  expect(getSubscriptionPlanDefinition(row)).toBeNull();
  expect(getSubscriptionPlanDefinition(subscription())).toEqual(getPlanDefinition('BASIC'));
 });
 it.each([null,{aiActionsPerMonth:501},{unexpected:0},{aiActionsPerMonth:NaN},{aiActionsPerMonth:'500'}])('rejects mutable overrides on pinned rights: %j',effectiveLimits=>{
  const row=subscription({commandCatalog:T12_PLAN_CATALOG_V1_REFERENCE,effectiveLimits:effectiveLimits as unknown as Subscription['effectiveLimits']});
  expect(getSubscriptionPlanDefinition(row)).toBeNull();
  expect(()=>snapshot(row)).toThrowError(expect.objectContaining({code:'COMMAND_READ_SOURCE_INVALID'}));
 });
 it.each(plans)('uses exactly the published %s features and limits across entitlement readers',async planCode=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const expected=getVersionedPlanDefinition(planCode,T12_PLAN_CATALOG_V1_REFERENCE)!;
  const row=subscription({planCode,commandCatalog:T12_PLAN_CATALOG_V1_REFERENCE,effectiveLimits:{...expected.limits}}),service=entitlement(row);
  expect(await service.getPlan('local')).toEqual(expected);expect(await service.getLimits('local')).toEqual(expected.limits);
  expect(await service.canUse('local','AUTONOMOUS_SALES')).toBe(planCode==='PREMIUM');
  expect(activePlan(row,'local',now)).toEqual(expected);expect(planAllows(row,'other',now,'AI_CHAT')).toBe(false);
  const commercial=snapshot(row);
  expect(commercial.entitlements[0]).toMatchObject({features:expected.features,limits:expected.limits,authority:'LOCAL_SUBSCRIPTION_SNAPSHOT'});
  expect(commercial.coverage.billing_transactions).toBe('FM_COMMAND_AUTHORITY');
  expect(JSON.stringify(commercial)).not.toContain('commandCatalog');
 });
 it('keeps a pinned license unchanged if the local catalog evolves while preserving unpinned behavior',async()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const live=getPlanDefinition('BASIC'),before={...live};
  const pinned=subscription({commandCatalog:T12_PLAN_CATALOG_V1_REFERENCE}),local=subscription({effectiveLimits:{aiActionsPerMonth:3}});
  try{
   Object.assign(live,{features:['ADVANCED_ANALYTICS'],limits:{aiActionsPerMonth:99,followUpsPerMonth:0,recoveryActionsPerMonth:0}} satisfies Partial<PlanDefinition>);
   expect(await entitlement(pinned).canUse('local','AI_CHAT')).toBe(true);
   expect((await entitlement(pinned).getLimits('local')).aiActionsPerMonth).toBe(500);
   expect(planAllows(pinned,'local',now,'AI_CHAT')).toBe(true);
   expect(snapshot(pinned).entitlements[0].limits.aiActionsPerMonth).toBe(500);
   expect(snapshot(pinned).entitlements[0].features).toContain('AI_CHAT');
   expect(await entitlement(local).canUse('local','ADVANCED_ANALYTICS')).toBe(true);
   expect(await entitlement(local).canUse('local','AI_CHAT')).toBe(false);
   expect((await entitlement(local).getLimits('local')).aiActionsPerMonth).toBe(3);
   expect(snapshot(local).entitlements[0].limits.aiActionsPerMonth).toBe(3);
  }finally{Object.assign(live,before);}
 });
});
