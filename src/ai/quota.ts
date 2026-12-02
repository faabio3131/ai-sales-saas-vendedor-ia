import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {getFirestore,FieldValue,type Firestore,type DocumentData} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {assertActiveSubscription} from '../plans/service';
import {resolveSubscriptionPlan,resolveSubscriptionLimits} from '../plans/versionedCatalog';
import {reserveUsageInTransaction} from '../plans/quotaFirestore';
import {quotaCounterId,quotaError,quotaPeriod,scopeId,validateQuotaCounter,type QuotaOperation} from '../plans/quotaModel';
import type {Subscription,UsageCounter} from '../plans/model';
import type {AIRequest} from './contracts';
import type {CognitiveMeteringEvent} from './cognitiveFinops';

export const aiQuotaIdentity=(source:string,...parts:string[])=>source+':'+createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Attempt=Pick<CognitiveMeteringEvent,'tenantId'|'requestId'|'capability'|'provider'|'occurredAt'|'fallbackUsed'>;
export interface CognitiveQuotaPort{
 reserve(request:AIRequest):Promise<QuotaOperation>;
 begin(op:QuotaOperation,attempt:Attempt):Promise<void>;
 record(op:QuotaOperation,event:CognitiveMeteringEvent):Promise<void>;
 finish(op:QuotaOperation,resolution:'CONSUMED'|'UNKNOWN'):Promise<void>;
}
/** Reserve before I/O; persist each attempt before dispatch and its metering
 * event atomically on completion. Uncertainty cannot authorize another send. */
export class FirestoreCognitiveQuota implements CognitiveQuotaPort{
 constructor(private readonly database:()=>Firestore=()=>getFirestore(ensureFirebaseAdminApp()),private readonly clock:()=>number=Date.now){}
 async reserve(request:AIRequest){
  const scope=request.quotaScope;
  if(!scope||!scopeId(scope.operationId))return quotaError('AI_QUOTA_SCOPE_REQUIRED');
  const db=this.database(),r=await db.runTransaction(tx=>reserveUsageInTransaction(db,tx,{tenantId:request.tenantId,metric:'aiActions',operationId:scope.operationId,amount:1,state:'RESERVED',capability:request.capability,...(scope.unitId===undefined?{}:{unitId:scope.unitId})},this.clock()));
  if(!r.fresh)return quotaError('AI_QUOTA_REPLAY_REQUIRES_RECONCILIATION','CONFLICT');
  return r.operation;
 }
 private same(row:DocumentData|undefined,op:QuotaOperation){
  if(!row||row.id!==op.id||row.tenantId!==op.tenantId||row.metric!=='aiActions'||row.state!=='RESERVED'||row.operationId!==op.operationId||row.subscriptionId!==op.subscriptionId||row.periodKey!==op.periodKey||row.unitId!==op.unitId||row.capability!==op.capability||row.amount!==1)return quotaError('AI_QUOTA_SCOPE_CHANGED','CONFLICT');
  return row;
 }
 async begin(op:QuotaOperation,attempt:Attempt){
  if(attempt.tenantId!==op.tenantId||attempt.capability!==op.capability||!scopeId(attempt.requestId)||!scopeId(attempt.provider))return quotaError('AI_QUOTA_SCOPE_CHANGED','CONFLICT');
  const db=this.database(),ref=db.collection('usageOperations').doc(op.id);
  await db.runTransaction(async tx=>{
   const [operation,subscription,counter]=await tx.getAll(ref,db.collection('subscriptions').doc(op.tenantId),db.collection('usageCounters').doc(quotaCounterId(op.tenantId,op.metric,op.periodKey)));
   const now=this.clock(),row=this.same(operation.data(),op),sub=assertActiveSubscription(subscription.data() as Subscription|undefined,op.tenantId,now);
   if(row.resolution!==undefined||typeof row.reconcileAfter!=='string'||!Number.isFinite(Date.parse(row.reconcileAfter))||Date.parse(row.reconcileAfter)<=now||sub.id!==op.subscriptionId||quotaPeriod(now)!==op.periodKey||!resolveSubscriptionPlan(sub).features.includes('AI_CHAT'))return quotaError('AI_QUOTA_AUTHORITY_CHANGED');
   const value=validateQuotaCounter(counter.data() as UsageCounter,op.tenantId,op.metric,op.periodKey).value,limit=resolveSubscriptionLimits(sub).aiActionsPerMonth;
   if(!Number.isSafeInteger(limit)||limit<1||value>limit||value<1)return quotaError('USAGE_LIMIT_EXCEEDED','RATE_LIMIT');
   tx.create(ref.collection('attempts').doc(attempt.requestId),{...attempt,operationId:op.id,state:'STARTED',startedAt:new Date(now).toISOString()});
  });
 }
 async record(op:QuotaOperation,event:CognitiveMeteringEvent){
  const db=this.database(),ref=db.collection('usageOperations').doc(op.id),attempt=ref.collection('attempts').doc(event.requestId),meter=db.collection('cognitiveUsageEvents').doc('c05_'+event.requestId);
  await db.runTransaction(async tx=>{
   const [operation,a,m]=await tx.getAll(ref,attempt,meter);this.same(operation.data(),op);const prior=a.data();
   if(!prior||prior.operationId!==op.id||prior.tenantId!==event.tenantId||event.tenantId!==op.tenantId||prior.capability!==event.capability||prior.provider!==event.provider||prior.requestId!==event.requestId||prior.occurredAt!==event.occurredAt||prior.fallbackUsed!==event.fallbackUsed||event.outcome==='SKIPPED')return quotaError('AI_ATTEMPT_SCOPE_CHANGED','CONFLICT');
   const clean=Object.fromEntries(Object.entries({...event,...(op.unitId===undefined?{}:{unitId:op.unitId}),quotaOperationId:op.id}).filter(([,v])=>v!==undefined));
   if(prior.state==='RECORDED'&&m.exists&&isDeepStrictEqual(m.data(),clean))return;
   if(prior.state!=='STARTED'||m.exists)return quotaError('AI_ATTEMPT_ALREADY_RECORDED','CONFLICT');
   tx.create(meter,clean);tx.update(attempt,{state:'RECORDED',outcome:event.outcome,recordedAt:new Date(this.clock()).toISOString()});
  });
 }
 async finish(op:QuotaOperation,resolution:'CONSUMED'|'UNKNOWN'){
  const db=this.database(),ref=db.collection('usageOperations').doc(op.id);
  await db.runTransaction(async tx=>{
   const row=this.same((await tx.get(ref)).data(),op);
   if(row.reconciliationBlocked===true)return quotaError('AI_QUOTA_RECONCILIATION_BLOCKED','CONFLICT');
   if(row.resolution===resolution)return;
   if(row.resolution!==undefined)return quotaError('AI_QUOTA_RESOLUTION_CONFLICT','CONFLICT');
   tx.update(ref,{resolution,resolvedAt:new Date(this.clock()).toISOString(),reconcileAfter:FieldValue.delete()});
  });
 }
}
