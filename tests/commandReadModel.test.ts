import {describe,it,expect} from 'vitest';
import {buildCommandCommercialSnapshot,buildCommandUsageSnapshot,CommandReadService} from '../src/command/readModel';
import {COMMAND_READ_LIMITS,COMMAND_READ_SCHEMA,type CommandReadBinding} from '../src/command/contracts';

const asOf='2026-11-30T12:00:00.000Z',tenant='local_alpha';
const subscription=(extra:Record<string,unknown>={})=>({id:'subscription_alpha',tenantId:tenant,planCode:'PRO',status:'ACTIVE',periodStart:'2026-11-01T00:00:00Z',periodEnd:'2026-12-01T00:00:00Z',createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-20T00:00:00Z',...extra});
const event=(extra:Record<string,unknown>={})=>({tenantId:tenant,requestId:'internal_request',capability:'FAST_CHAT',provider:'gemini',model:'gemini-test',outcome:'SUCCESS',occurredAt:'2026-11-30T11:00:00.000Z',inputTokens:10,outputTokens:4,cost:{status:'UNKNOWN'},...extra});

describe('Command C08 read model boundaries',()=>{
 it('exports verified account identifiers and local subscription authority without money, contacts or provider credentials',()=>{
  const data=buildCommandCommercialSnapshot([tenant,'local_beta'],[{tenantId:tenant,subscription:subscription({effectiveLimits:{aiActionsPerMonth:123},email:'never-export@example.invalid',phone:'5511999999999',prompt:'NEVER_EXPORT_PROMPT',amountMinor:123000,secret:'NEVER_EXPORT_SECRET'})},{tenantId:'local_beta',subscription:null}],asOf);
  expect(data.customers).toEqual([{external_id:tenant,kind:'LOCAL_TENANT'},{external_id:'local_beta',kind:'LOCAL_TENANT'}]);
  expect(data.summary).toEqual({local_tenant_count:2,subscription_count:1,active_subscription_count:1,inactive_subscription_count:0,missing_subscription_count:1});
  expect(data.entitlements[0]).toMatchObject({active:true,limits:{aiActionsPerMonth:123},authority:'LOCAL_SUBSCRIPTION_SNAPSHOT'});
  expect(data.entitlements[1]).toMatchObject({active:false,features:[],limits:{},reason:'MISSING_SUBSCRIPTION'});
  expect(data.product_accounts).toEqual([]);expect(data.trials).toEqual([]);expect(data.billing_transactions).toEqual([]);
  expect(data.coverage).toMatchObject({product_accounts:'NOT_INTEGRATED',trials:'NOT_RECORDED',billing_transactions:'FM_COMMAND_AUTHORITY',quotas:'NOT_INTEGRATED'});
  expect(data.catalog.map(x=>x.code)).toEqual(['BASIC','STANDARD','PRO','PREMIUM']);expect(data.catalog[0].features).toContain('QUOTE');expect(data.catalog[0].features).not.toContain('PAYMENTS');
  const text=JSON.stringify(data);for(const privateValue of ['never-export@example.invalid','5511999999999','NEVER_EXPORT_PROMPT','NEVER_EXPORT_SECRET','123000'])expect(text).not.toContain(privateValue);
  expect(data.facts).toHaveLength(1);expect(data.facts[0]).toMatchObject({fact_type:'atendevendeia.subscription.snapshot',payload:data.subscriptions[0],source_timestamp:'2026-11-20T00:00:00.000Z'});
 });
 it.each(['PAST_DUE','CANCELLED','EXPIRED'])('does not invent a grace grant for %s',status=>{
  const data=buildCommandCommercialSnapshot([tenant],[{tenantId:tenant,subscription:subscription({status})}],asOf);
  expect(data.entitlements[0]).toMatchObject({active:false,reason:'INACTIVE_STATUS',features:[],limits:{}});expect(data.summary.inactive_subscription_count).toBe(1);
 });
 it.each([{periodEnd:asOf},{periodStart:'2026-12-01T00:00:00Z',periodEnd:'2026-12-31T00:00:00Z'}])('preserves exact local period validity %j',change=>{
  expect(buildCommandCommercialSnapshot([tenant],[{tenantId:tenant,subscription:subscription(change)}],asOf).entitlements[0]).toMatchObject({active:false,reason:'OUTSIDE_PERIOD'});
 });
 it('uses deterministic immutable facts for the same source and changes identity when canonical facts change',()=>{
  const first=buildCommandCommercialSnapshot([tenant],[{tenantId:tenant,subscription:subscription()}],asOf);
  const second=buildCommandCommercialSnapshot([tenant],[{tenantId:tenant,subscription:subscription()}],'2026-11-30T12:01:00.000Z');
  const changed=buildCommandCommercialSnapshot([tenant],[{tenantId:tenant,subscription:subscription({status:'CANCELLED'})}],asOf);
  expect(second.facts).toEqual(first.facts);expect(changed.facts[0].external_id).not.toBe(first.facts[0].external_id);
 });
 it.each([
  {tenantId:'other'}, {id:'../bad'}, {planCode:'ENTERPRISE'}, {status:'TRIAL'},
  {periodStart:'2026-02-30T00:00:00Z'}, {periodEnd:'2026-11-01T00:00:00Z'}, {updatedAt:'yesterday'}, {updatedAt:'2026-12-01T00:00:00.000Z'},
  {effectiveLimits:{secret:123}}, {effectiveLimits:{aiActionsPerMonth:-1}}, {effectiveLimits:{aiActionsPerMonth:0.1}},
 ])('rejects corrupt subscription rather than manufacturing an account summary %j',change=>{
  expect(()=>buildCommandCommercialSnapshot([tenant],[{tenantId:tenant,subscription:subscription(change)}],asOf)).toThrow('COMMAND_READ_SOURCE_INVALID');
 });
 it('rejects missing, duplicate or extra account rows and oversized scope',()=>{
  for(const rows of [[],[{tenantId:'other',subscription:null}],[{tenantId:tenant,subscription:null},{tenantId:tenant,subscription:null}]])expect(()=>buildCommandCommercialSnapshot([tenant],rows,asOf)).toThrow('COMMAND_READ_SOURCE_INVALID');
  expect(()=>buildCommandCommercialSnapshot(Array.from({length:101},(_,i)=>'tenant_'+i),[],asOf)).toThrow('COMMAND_READ_SOURCE_INVALID');
 });
 it('counts persisted usage events with missing metrics explicit and no billing or quota assertion',()=>{
  const data=buildCommandUsageSnapshot([tenant,'local_beta'],[
   event({inputTokens:20,cost:{status:'ESTIMATED_CATALOG',modelCostMicroUsd:23,priceSnapshotId:'snapshot_01'},customerEmail:'never-export@example.invalid',input:'NEVER_EXPORT_PROMPT'}),
   event({tenantId:'local_beta',inputTokens:undefined,outputTokens:undefined,cost:undefined}),
   event({provider:'fm-cognitive',model:'commercial-baseline-v1',inputTokens:null,outputTokens:0,cost:{status:'NO_PAID_MODEL',modelCostMicroUsd:0},outcome:'FAILED'}),
  ],asOf,7);
  expect(data.groups).toHaveLength(2);expect(data.totals).toEqual({event_count:3,input_tokens_known:20,input_tokens_missing_events:2,output_tokens_known:4,output_tokens_missing_events:1,estimated_cost_micro_usd:23,estimated_cost_events:1,unknown_cost_events:1,no_paid_model_events:1});
  expect(data).toMatchObject({window_start:'2026-11-23T12:00:00.000Z',metering:'RECORDED_EVENTS_ONLY',quota_enforcement:'NOT_INTEGRATED',cost_currency:'USD',cost_unit:'MICRO_USD'});
  expect(JSON.stringify(data)).not.toContain(tenant);expect(JSON.stringify(data)).not.toContain('local_beta');expect(JSON.stringify(data)).not.toContain('NEVER_EXPORT_PROMPT');expect(JSON.stringify(data)).not.toContain('never-export@example.invalid');
 });
 it('includes the exact window boundaries and exposes an empty verified window honestly',()=>{
  const data=buildCommandUsageSnapshot([tenant],[event({occurredAt:asOf}),event({occurredAt:'2026-11-23T12:00:00.000Z'})],asOf,7);expect(data.totals.event_count).toBe(2);
  const empty=buildCommandUsageSnapshot([tenant],[],asOf,1);expect(empty.groups).toEqual([]);expect(empty.totals.event_count).toBe(0);expect(empty.coverage.events).toBe('PERSISTED_EVENTS_ONLY');
 });
 it.each([
  {tenantId:'other'}, {capability:'INVENTED'}, {provider:'attacker'}, {model:'never-export@example.invalid'}, {outcome:'INVENTED'},
  {occurredAt:'2026-11-01T00:00:00Z'}, {occurredAt:'2026-11-30T12:00:01Z'}, {occurredAt:'2026-11-31T00:00:00Z'},
  {inputTokens:-1}, {outputTokens:0.1}, {cost:{status:'NO_PAID_MODEL',modelCostMicroUsd:0}},
  {cost:{status:'ESTIMATED_CATALOG',modelCostMicroUsd:1}}, {cost:{status:'ESTIMATED_CATALOG',modelCostMicroUsd:-1,priceSnapshotId:'snapshot'}}, {cost:{status:'INVENTED'}},
 ])('fails the entire usage snapshot for invalid scoped source data %j',change=>{
  expect(()=>buildCommandUsageSnapshot([tenant],[event(),event(change)],asOf,7)).toThrow('COMMAND_READ_SOURCE_INVALID');
 });
 it('fails globally at row, group or arithmetic capacity instead of returning a partial total',()=>{
  expect(()=>buildCommandUsageSnapshot([tenant],Array.from({length:COMMAND_READ_LIMITS.maxUsageEvents+1},()=>event()),asOf,7)).toThrow('COMMAND_READ_CAPACITY_EXCEEDED');
  expect(()=>buildCommandUsageSnapshot([tenant],Array.from({length:COMMAND_READ_LIMITS.maxUsageGroups+1},(_,i)=>event({model:'model-'+i})),asOf,7)).toThrow('COMMAND_READ_CAPACITY_EXCEEDED');
  expect(()=>buildCommandUsageSnapshot([tenant],[event({inputTokens:Number.MAX_SAFE_INTEGER}),event()],asOf,7)).toThrow('COMMAND_READ_CAPACITY_EXCEEDED');
 });
 it('rejects unsupported windows and propagates source failure without a synthetic empty result',async()=>{
  for(const n of [0,32,0.5])expect(()=>buildCommandUsageSnapshot([tenant],[],asOf,n)).toThrow('COMMAND_READ_SOURCE_INVALID');
  const service=new CommandReadService({subscriptions:async()=>{throw Error('private repository failure');},usage:async()=>{throw Error('private metering failure');}},()=>Date.parse(asOf));
  const binding:CommandReadBinding={keyId:'key_test',commandTenantId:'fm_test',commandProductId:'product_test',commandSourceId:'source_test',localTenantIds:[tenant],secretFile:'/unused',enabled:true,expiresAt:'2026-12-01T00:00:00.000Z',kinds:['health','commercial']};
  await expect(service.read(binding,{schema_version:COMMAND_READ_SCHEMA,kind:'commercial'})).rejects.toThrow('private repository failure');
  await expect(service.read({...binding,keyId:'usage_key',commandSourceId:'usage_source',secretFile:'/unused-usage',kinds:['health','usage']},{schema_version:COMMAND_READ_SCHEMA,kind:'usage'})).rejects.toThrow('private metering failure');
 });
});
