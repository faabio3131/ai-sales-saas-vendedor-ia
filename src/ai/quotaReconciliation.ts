import {FieldValue,type Firestore} from 'firebase-admin/firestore';
import {AI_QUOTA_RECONCILE_AFTER_MS,quotaCounterId,quotaOperationId,quotaPeriod,scopeId,validateQuotaCounter} from '../plans/quotaModel';
import type {UsageCounter} from '../plans/model';
import {ApplicationError} from '../infrastructure/errors';

const MAX_BATCH=100;
const MAX_ATTEMPTS=16;
class QuotaReconciliationIntegrityError extends Error{constructor(){super('AI_QUOTA_RECONCILIATION_INVALID');}}
function invalid():never{throw new QuotaReconciliationIntegrityError();}
function iso(v:unknown):v is string{return typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;}
/** A crash may leave a reservation or provider attempt without a terminal
 * acknowledgment. Reconcile only durable evidence; never dispatch, refund,
 * debit again, infer a provider invoice, or remove the original counter.
 * A successful attempt with an atomic metering event proves logical use.
 * All other stale operations remain held as UNKNOWN. */
export async function reconcileStaleAIQuota(db:Firestore,now:number,limit=MAX_BATCH){
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(limit)||limit<1||limit>MAX_BATCH)return invalid();
 const at=new Date(now).toISOString();
 const pending=await db.collection('usageOperations').where('reconcileAfter','<=',at).orderBy('reconcileAfter','asc').limit(limit).get();
 let consumed=0,unknown=0,skipped=0,blocked=0;
 for(const row of pending.docs){
  const result=await db.runTransaction(async tx=>{
   const current=await tx.get(row.ref),v=current.data();
   if(!current.exists||!v||v.resolution!==undefined||v.reconciliationBlocked===true||!iso(v.reconcileAfter)||v.reconcileAfter>at)return 'skipped' as const;
   try{
   if(v.id!==row.id||v.metric!=='aiActions'||v.state!=='RESERVED'||v.amount!==1||!scopeId(v.tenantId)||!scopeId(v.operationId)||quotaOperationId(v as {tenantId:string;metric:'aiActions';operationId:string})!==row.id||!iso(v.createdAt)||v.periodKey!==quotaPeriod(Date.parse(v.createdAt))||Date.parse(v.reconcileAfter)!==Date.parse(v.createdAt)+AI_QUOTA_RECONCILE_AFTER_MS)return invalid();
   const [counter,attempts]=await Promise.all([tx.get(db.collection('usageCounters').doc(quotaCounterId(v.tenantId,'aiActions',v.periodKey))),tx.get(row.ref.collection('attempts').limit(MAX_ATTEMPTS+1))]);
   if(validateQuotaCounter(counter.data() as UsageCounter,v.tenantId,'aiActions',v.periodKey).value<1||attempts.size>MAX_ATTEMPTS)return invalid();
   let allRecorded=true,hasSuccess=false;
   for(const attempt of attempts.docs){
    const a=attempt.data();
    if(a.requestId!==attempt.id||a.tenantId!==v.tenantId||a.operationId!==row.id||a.capability!==v.capability||!scopeId(a.provider)||!['STARTED','RECORDED'].includes(a.state))return invalid();
    if(a.state==='STARTED'){allRecorded=false;continue;}
    const event=(await tx.get(db.collection('cognitiveUsageEvents').doc('c05_'+attempt.id))).data();
    if(!event||event.quotaOperationId!==row.id||event.requestId!==attempt.id||event.tenantId!==v.tenantId||event.capability!==v.capability||event.provider!==a.provider||event.outcome!==a.outcome||!['SUCCESS','FAILED','TIMEOUT'].includes(event.outcome))return invalid();
    hasSuccess ||= event.outcome==='SUCCESS';
   }
   const resolution=allRecorded&&hasSuccess?'CONSUMED':'UNKNOWN';
   tx.update(row.ref,{resolution,resolvedAt:at,reconciled:true,reconcileAfter:FieldValue.delete()});
   return resolution==='CONSUMED'?'consumed' as const:'unknown' as const;
   }catch(error){
    // Quarantine deterministic integrity failures only. Database/transport
    // failures propagate for retry; never mistake unavailability for corruption.
    if(!(error instanceof QuotaReconciliationIntegrityError)&&!(error instanceof ApplicationError&&error.code==='USAGE_COUNTER_INVALID'))throw error;
    tx.update(row.ref,{reconciliationBlocked:true,reconciliationBlockedAt:at,reconciliationBlockedReason:error instanceof ApplicationError?error.code:'AI_QUOTA_RECONCILIATION_INVALID',reconciliationOriginalDeadline:v.reconcileAfter,reconcileAfter:FieldValue.delete()});
    return 'blocked' as const;
   }
  });
  if(result==='consumed')consumed++;else if(result==='unknown')unknown++;else if(result==='blocked')blocked++;else skipped++;
 }
 const outstanding=await db.collection('usageOperations').where('reconciliationBlocked','==',true).limit(1).get();
 return {examined:pending.size,consumed,unknown,skipped,blocked,blockedOutstanding:!outstanding.empty};
}
