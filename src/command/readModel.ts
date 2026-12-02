import {createHash} from 'node:crypto';
import {getPlanDefinition} from '../plans/catalog';
import type {PlanCode,PlanDefinition,Subscription,SubscriptionStatus} from '../plans/model';
import {resolveSubscriptionPlan} from '../plans/versionedCatalog';
import type {AICapability} from '../ai/contracts';
import {COMMAND_READ_LIMITS,type CommandCommercialSnapshot,type CommandEntitlementSnapshot,type CommandHealthSnapshot,type CommandReadBinding,type CommandReadRepository,type CommandReadRequest,type CommandSubscriptionSnapshot,type CommandUsageCounters,type CommandUsageGroup,type CommandUsageSnapshot,type CommandQuotaSnapshot} from './contracts';
import {commandFailure,commandId,commandIso,commandObject} from './security';

const plans:readonly PlanCode[]=['BASIC','STANDARD','PRO','PREMIUM'];
const statuses:readonly SubscriptionStatus[]=['ACTIVE','PAST_DUE','CANCELLED','EXPIRED'];
const limits=['aiActionsPerMonth','followUpsPerMonth','recoveryActionsPerMonth'];
const capabilities:readonly AICapability[]=['FAST_CHAT','LEAD_CLASSIFICATION','DATA_EXTRACTION','GENERAL_REASONING','ADVANCED_REASONING','VISION','AUDIO','TOOL_USE'];
const counters=['event_count','input_tokens_known','input_tokens_missing_events','output_tokens_known','output_tokens_missing_events','estimated_cost_micro_usd','estimated_cost_events','unknown_cost_events','no_paid_model_events'] as const;
const invalid=():never=>commandFailure('COMMAND_READ_SOURCE_INVALID');
const capacity=():never=>commandFailure('COMMAND_READ_CAPACITY_EXCEEDED');
const timestamp=(raw:unknown):string=>{
 if(typeof raw!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(raw)||!Number.isFinite(Date.parse(raw)))return invalid();
 const normalized=new Date(raw).toISOString();
 if(normalized!==raw&&normalized!==raw.replace(/Z$/,'.000Z'))return invalid();
 return normalized;
};
function scopedTenants(tenantIds:readonly string[]):Set<string>{
 if(tenantIds.length<1||tenantIds.length>COMMAND_READ_LIMITS.maxLocalTenants||!tenantIds.every(commandId)||new Set(tenantIds).size!==tenantIds.length)return invalid();
 return new Set(tenantIds);
}
function effectiveLimits(raw:unknown,plan:PlanDefinition):Record<string,number>{
 if(raw!==undefined&&(!commandObject(raw)||Object.keys(raw).some(k=>!limits.includes(k))||Object.values(raw).some(x=>!Number.isSafeInteger(x)||Number(x)<0)))return invalid();
 return {...plan.limits,...(raw as Record<string,number>|undefined)};
}

/** Project only account identifiers and canonical subscription facts. No
 * consumer/customer collection, business money, contact, prompt or credential
 * is read or spread into this DTO. Missing local records stay explicit. */
export function buildCommandCommercialSnapshot(tenantIds:readonly string[],rows:readonly {tenantId:string;subscription:unknown|null}[],asOf:string):CommandCommercialSnapshot {
 const allowed=scopedTenants(tenantIds),seen=new Set<string>();
 if(!commandIso(asOf)||rows.length!==tenantIds.length)return invalid();
 const subscriptions:CommandSubscriptionSnapshot[]=[],entitlements:CommandEntitlementSnapshot[]=[];
 for(const row of rows){
  if(!allowed.has(row.tenantId)||seen.has(row.tenantId))return invalid();seen.add(row.tenantId);
  const raw=row.subscription;
  if(raw===null){entitlements.push({customer_external_id:row.tenantId,subscription_external_id:null,plan_code:null,active:false,features:[],limits:{},valid_until:null,reason:'MISSING_SUBSCRIPTION',authority:'LOCAL_SUBSCRIPTION_SNAPSHOT'});continue;}
  if(!commandObject(raw)||raw.tenantId!==row.tenantId||!commandId(raw.id)||!plans.includes(raw.planCode as PlanCode)||!statuses.includes(raw.status as SubscriptionStatus))return invalid();
  const planCode=raw.planCode as PlanCode,status=raw.status as SubscriptionStatus,periodStart=timestamp(raw.periodStart),periodEnd=timestamp(raw.periodEnd),updatedAt=timestamp(raw.updatedAt);
  if(Date.parse(periodStart)>=Date.parse(periodEnd)||updatedAt>asOf)return invalid();
  let plan:PlanDefinition;
  try{plan=resolveSubscriptionPlan(raw as unknown as Subscription);}catch{return invalid();}
  const localLimits=effectiveLimits(raw.effectiveLimits,plan);
  const subscription:CommandSubscriptionSnapshot={external_id:raw.id,customer_external_id:row.tenantId,plan_code:planCode,status,period_start:periodStart,period_end:periodEnd,updated_at:updatedAt};
  subscriptions.push(subscription);
  const active=status==='ACTIVE'&&periodStart<=asOf&&asOf<periodEnd;
  entitlements.push({customer_external_id:row.tenantId,subscription_external_id:raw.id,plan_code:planCode,active,features:active?[...plan.features]:[],limits:active?localLimits:{},valid_until:periodEnd,
   reason:active?'ACTIVE':status!=='ACTIVE'?'INACTIVE_STATUS':'OUTSIDE_PERIOD',authority:'LOCAL_SUBSCRIPTION_SNAPSHOT'});
 }
 subscriptions.sort((a,b)=>a.customer_external_id.localeCompare(b.customer_external_id));entitlements.sort((a,b)=>a.customer_external_id.localeCompare(b.customer_external_id));
 const active=entitlements.filter(x=>x.active).length;
 return {schema_version:'atendevendeia.fmcc.commercial.v1',product_code:'ATENDEVENDEIA',as_of:asOf,
  customers:[...tenantIds].sort().map(external_id=>({external_id,kind:'LOCAL_TENANT' as const})),product_accounts:[],trials:[],subscriptions,billing_transactions:[],entitlements,
  catalog:plans.map(code=>({code,features:[...getPlanDefinition(code).features],limits:{...getPlanDefinition(code).limits}})),
  summary:{local_tenant_count:tenantIds.length,subscription_count:subscriptions.length,active_subscription_count:active,inactive_subscription_count:subscriptions.length-active,missing_subscription_count:tenantIds.length-subscriptions.length},
  coverage:{customers:'CONFIGURED_LOCAL_TENANTS_ONLY',product_accounts:'NOT_INTEGRATED',trials:'NOT_RECORDED',subscriptions:'LOCAL_SUBSCRIPTION_SNAPSHOT',billing_transactions:'FM_COMMAND_AUTHORITY',entitlements:'LOCAL_VALIDITY_ONLY',catalog:'LOCAL_PLAN_CATALOG',prices:'NOT_EXPORTED',quotas:'NOT_INTEGRATED'},
  facts:subscriptions.map(payload=>({external_id:'atendevendeia-subscription:'+createHash('sha256').update(JSON.stringify(payload)).digest('hex'),fact_type:'atendevendeia.subscription.snapshot',payload:{...payload},source_timestamp:payload.updated_at}))};
}

export function emptyCommandUsageCounters():CommandUsageCounters{return {event_count:0,input_tokens_known:0,input_tokens_missing_events:0,output_tokens_known:0,output_tokens_missing_events:0,estimated_cost_micro_usd:0,estimated_cost_events:0,unknown_cost_events:0,no_paid_model_events:0};}
function add(row:CommandUsageCounters,key:typeof counters[number],value:number):void {
 if(!Number.isSafeInteger(value)||value<0||!Number.isSafeInteger(row[key]+value))return capacity();
 row[key]+=value;
}
function token(row:CommandUsageCounters,raw:unknown,key:'input'|'output'){
 if(raw===undefined||raw===null){add(row,key+'_tokens_missing_events' as 'input_tokens_missing_events'|'output_tokens_missing_events',1);return;}
 if(!Number.isSafeInteger(raw)||Number(raw)<0)return invalid();
 add(row,key+'_tokens_known' as 'input_tokens_known'|'output_tokens_known',Number(raw));
}
export function commandUsageWindow(asOf:string,days:number):string {
 if(!commandIso(asOf)||!Number.isSafeInteger(days)||days<1||days>31)return invalid();
 return new Date(Date.parse(asOf)-days*86400000).toISOString();
}
/** Counts persisted metering events, including fallback/failure records. It
 * does not infer attempts, customer billing, quota use or provider settlement. */
export function buildCommandUsageSnapshot(tenantIds:readonly string[],rows:readonly unknown[],asOf:string,days:number):CommandUsageSnapshot {
 const allowed=scopedTenants(tenantIds),start=commandUsageWindow(asOf,days),groups=new Map<string,CommandUsageGroup>(),totals=emptyCommandUsageCounters();
 if(rows.length>COMMAND_READ_LIMITS.maxUsageEvents)return capacity();
 for(const value of rows){
  if(!commandObject(value)||typeof value.tenantId!=='string'||!allowed.has(value.tenantId)||!capabilities.includes(value.capability as AICapability)||typeof value.provider!=='string'||!['gemini','openai','fm-cognitive'].includes(value.provider)||
   typeof value.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value.model)||typeof value.outcome!=='string'||!['SUCCESS','FAILED','TIMEOUT','SKIPPED'].includes(value.outcome))return invalid();
  const occurredAt=timestamp(value.occurredAt);
  if(occurredAt<start||occurredAt>asOf)return invalid();
  const key=JSON.stringify([value.capability,value.provider,value.model,value.outcome]);
  let group=groups.get(key);
  if(!group){
   if(groups.size>=COMMAND_READ_LIMITS.maxUsageGroups)return capacity();
   group={capability:value.capability as AICapability,provider:value.provider as string,model:value.model,outcome:value.outcome as CommandUsageGroup['outcome'],...emptyCommandUsageCounters()};groups.set(key,group);
  }
  add(group,'event_count',1);token(group,value.inputTokens,'input');token(group,value.outputTokens,'output');
  const cost=value.cost;
  if(cost===undefined||cost===null||commandObject(cost)&&cost.status==='UNKNOWN'){add(group,'unknown_cost_events',1);}
  else if(commandObject(cost)&&cost.status==='NO_PAID_MODEL'){
   if(value.provider!=='fm-cognitive'||value.model!=='commercial-baseline-v1'||cost.modelCostMicroUsd!==0)return invalid();
   add(group,'no_paid_model_events',1);
  }else if(commandObject(cost)&&cost.status==='ESTIMATED_CATALOG'){
   if(!Number.isSafeInteger(cost.modelCostMicroUsd)||Number(cost.modelCostMicroUsd)<0||typeof cost.priceSnapshotId!=='string'||!cost.priceSnapshotId.trim()||cost.priceSnapshotId.length>128)return invalid();
   add(group,'estimated_cost_events',1);add(group,'estimated_cost_micro_usd',Number(cost.modelCostMicroUsd));
  }else{return invalid();}
 }
 const result=[...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,value])=>value);
 for(const group of result)for(const counter of counters)add(totals,counter,group[counter]);
 return {schema_version:'atendevendeia.fmcc.operational-usage.v1',product_code:'ATENDEVENDEIA',as_of:asOf,window_start:start,window_days:days,metering:'RECORDED_EVENTS_ONLY',quota_enforcement:'NOT_INTEGRATED',cost_currency:'USD',cost_unit:'MICRO_USD',groups:result,totals,
  coverage:{tenant_scope:'CONFIGURED_LOCAL_TENANTS_ONLY',events:'PERSISTED_EVENTS_ONLY',tokens:'KNOWN_VALUES_AND_MISSING_COUNTS',cost:'ESTIMATES_AND_EXPLICIT_UNAVAILABILITY',billing:'NOT_A_BILLING_MEASUREMENT'}};
}

export class CommandReadService {
 constructor(private readonly repository:CommandReadRepository,private readonly clock:()=>number=Date.now){}
 async read(binding:CommandReadBinding,request:CommandReadRequest):Promise<{asOf:string;data:CommandHealthSnapshot|CommandCommercialSnapshot|CommandUsageSnapshot|CommandQuotaSnapshot}>{
  scopedTenants(binding.localTenantIds);
  if(request.kind==='health')return {asOf:new Date(this.clock()).toISOString(),data:{status:'ok',product_code:'ATENDEVENDEIA',read_only:true,capabilities:binding.kinds.filter(k=>k!=='quota')}};
  if(request.kind==='commercial'){
   const rows=await this.repository.subscriptions(binding.localTenantIds),asOf=new Date(this.clock()).toISOString();
   return {asOf,data:buildCommandCommercialSnapshot(binding.localTenantIds,rows,asOf)};
  }
  if(request.kind==='quota'){
   if(!binding.kinds.includes('quota')||!this.repository.quotas)return commandFailure('COMMAND_READ_SCOPE_DENIED',403);
   const now=this.clock(),asOf=new Date(now).toISOString(),tenants=await this.repository.quotas(binding.localTenantIds,now);
   if(tenants.length!==binding.localTenantIds.length||new Set(tenants.map(t=>t.tenantId)).size!==tenants.length||tenants.some(t=>!binding.localTenantIds.includes(t.tenantId)))return invalid();
   return {asOf,data:{schema_version:'atendevendeia.fmcc.quota.v1',product_code:'ATENDEVENDEIA',as_of:asOf,period_key:asOf.slice(0,7),authority:'LOCAL_TRANSACTIONAL_COUNTERS',tenants}};
  }
  const asOf=new Date(this.clock()).toISOString(),days=request.window_days??7,start=commandUsageWindow(asOf,days);
  const rows=await this.repository.usage(binding.localTenantIds,start,asOf,COMMAND_READ_LIMITS.maxUsageEvents);
  return {asOf,data:buildCommandUsageSnapshot(binding.localTenantIds,rows,asOf,days)};
 }
}
