import {AI_QUOTA_RECONCILE_AFTER_MS,QUOTA_METRICS,type QuotaReadTenant} from './quotaModel';
import type {Firestore,Transaction} from 'firebase-admin/firestore';
import type {Subscription,UsageCounter} from './model';
import {assertActiveSubscription} from './service';
import {resolveSubscriptionPlan,resolveSubscriptionLimits} from './versionedCatalog';
import {nextQuotaCounter,quotaCounterId,quotaDefinition,quotaError,quotaOperationId,quotaPeriod,quotaSummary,scopeId,validateQuotaCounter,validateQuotaInput,type QuotaInput,type QuotaOperation,type QuotaReservation} from './quotaModel';

/** Call after other domain reads, before writes. One transaction for subscription,
 * counter, idempotency record and threshold markers. Reserved capacity is held
 * conservatively; a replay cannot acquire a second dispatch permit. */
export async function reserveUsageInTransaction(db:Firestore,tx:Transaction,i:QuotaInput,now:number):Promise<QuotaReservation>{
 validateQuotaInput(i);
 const p=quotaPeriod(now),at=new Date(now).toISOString(),def=quotaDefinition(i.metric);
 const id=quotaOperationId(i),opRef=db.collection('usageOperations').doc(id);
 const [subRow,opRow]=await tx.getAll(db.collection('subscriptions').doc(i.tenantId),opRef);
 const sub=assertActiveSubscription(subRow.data() as Subscription|undefined,i.tenantId,now);
 if(!scopeId(sub.id))return quotaError('USAGE_SUBSCRIPTION_INVALID','CONFLICT');
 if(!resolveSubscriptionPlan(sub).features.includes(def.feature))return quotaError('USAGE_FEATURE_DENIED');
 const limit=resolveSubscriptionLimits(sub)[def.limitKey];quotaSummary(i.metric,0,limit);
 const previous=opRow.data() as QuotaOperation|undefined;
 if(previous){
  if(previous.id!==id||previous.tenantId!==i.tenantId||previous.metric!==i.metric||previous.operationId!==i.operationId||previous.amount!==i.amount||previous.unitId!==i.unitId||previous.capability!==i.capability||previous.state!==i.state||!/^\d{4}-(0[1-9]|1[0-2])$/.test(previous.periodKey))return quotaError('USAGE_IDEMPOTENCY_CONFLICT','CONFLICT');
  const row=await tx.get(db.collection('usageCounters').doc(quotaCounterId(i.tenantId,i.metric,previous.periodKey)));
  if(!row.exists)return quotaError('USAGE_COUNTER_INVALID','CONFLICT');
  return {fresh:false,operation:previous,counter:validateQuotaCounter(row.data() as UsageCounter,i.tenantId,i.metric,previous.periodKey)};
 }
 const ref=db.collection('usageCounters').doc(quotaCounterId(i.tenantId,i.metric,p)),row=await tx.get(ref);
 const existing=(row.data() as UsageCounter|undefined)??null,counter=nextQuotaCounter(existing,i,p,limit,at);
 const operation:QuotaOperation={id,tenantId:i.tenantId,metric:i.metric,operationId:i.operationId,amount:i.amount,state:i.state,...(i.unitId===undefined?{}:{unitId:i.unitId}),...(i.capability===undefined?{}:{capability:i.capability}),periodKey:p,createdAt:at,subscriptionId:sub.id,limit};
 const markers=quotaSummary(i.metric,counter.value,limit).thresholds.map(threshold=>({threshold,ref:db.collection('usageThresholds').doc(quotaOperationId({tenantId:i.tenantId,metric:i.metric,operationId:p+':'+threshold}))}));
 const prior=markers.length?await tx.getAll(...markers.map(m=>m.ref)):[];
 tx.set(ref,counter);tx.create(opRef,i.metric==='aiActions'&&i.state==='RESERVED'?{...operation,reconcileAfter:new Date(now+AI_QUOTA_RECONCILE_AFTER_MS).toISOString()}:operation);
 for(let n=0;n<markers.length;n++){const m=markers[n];if(!prior[n].exists)tx.create(m.ref,{id:m.ref.id,tenantId:i.tenantId,metric:i.metric,periodKey:p,threshold:m.threshold,used:counter.value,limit,occurredAt:at});}
 return {fresh:true,operation,counter};
}

/** A consistent snapshot of subscription and all counters. Missing subscription
 * is not a zero-valued plan. Inactive subscriptions cannot dispatch. */
export async function readQuotaTenantInTransaction(db:Firestore,tx:Transaction,tenantId:string,now:number):Promise<QuotaReadTenant>{
 if(!scopeId(tenantId))return quotaError('USAGE_INPUT_INVALID','VALIDATION');
 const periodKey=quotaPeriod(now);
 const [tenant,sub,...counters]=await tx.getAll(db.collection('tenants').doc(tenantId),db.collection('subscriptions').doc(tenantId),...QUOTA_METRICS.map(metric=>db.collection('usageCounters').doc(quotaCounterId(tenantId,metric,periodKey))));
 if(!tenant.exists||tenant.get('id')!==tenantId||tenant.get('tenantId')!==undefined&&tenant.get('tenantId')!==tenantId)return quotaError('USAGE_TENANT_UNAVAILABLE');
 const subscription=sub.data() as Subscription|undefined;
 if(subscription&&(subscription.tenantId!==tenantId||!scopeId(subscription.id)||!['ACTIVE','PAST_DUE','CANCELLED','EXPIRED'].includes(subscription.status)||!Number.isFinite(Date.parse(subscription.periodStart))||!Number.isFinite(Date.parse(subscription.periodEnd))||Date.parse(subscription.periodStart)>=Date.parse(subscription.periodEnd)))return quotaError('USAGE_SUBSCRIPTION_INVALID','CONFLICT');
 const plan=subscription?resolveSubscriptionPlan(subscription):null;
 const active=!!subscription&&subscription.status==='ACTIVE'&&Date.parse(subscription.periodStart)<=now&&now<Date.parse(subscription.periodEnd);
 const limits=subscription&&active?resolveSubscriptionLimits(subscription):null;
 return {tenantId,active,metrics:QUOTA_METRICS.map((metric,index)=>{
  const row=counters[index],used=row.exists?validateQuotaCounter(row.data() as UsageCounter,tenantId,metric,periodKey).value:0;
  if(!limits||!plan)return {metric,used,limit:null,remaining:null,thresholds:[],blocked:true};
  return quotaSummary(metric,used,plan.features.includes(quotaDefinition(metric).feature)?limits[quotaDefinition(metric).limitKey]:0);
 })};
}
