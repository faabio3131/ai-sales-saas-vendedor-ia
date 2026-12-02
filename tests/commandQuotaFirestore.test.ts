import {describe,it,expect,vi} from 'vitest';
import {reconcileStaleAIQuota} from '../src/ai/quotaReconciliation';
import {FirestoreCognitiveQuota} from '../src/ai/quota';
import {ResilientAIRouter} from '../src/ai/resilientRouter';
import type {AIProviderInterface,AIRequest} from '../src/ai/contracts';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreUsageRepository} from '../src/plans/firestoreRepository';
import {quotaCounterId,quotaOperationId,quotaPeriod,quotaSummary,type QuotaInput} from '../src/plans/quotaModel';
const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('C05_UNSAFE_EMULATOR_TARGET');
const now=Date.parse('2026-12-01T12:00:00.000Z');
async function setup(limit=10){
 const db=getFirestore(ensureFirebaseAdminApp()),tenantId='quota_'+randomUUID().replaceAll('-',''),repository=new FirestoreUsageRepository();
 await db.collection('subscriptions').doc(tenantId).create({id:'sub_'+tenantId,tenantId,planCode:'PRO',status:'ACTIVE',periodStart:'2026-01-01T00:00:00.000Z',periodEnd:'2027-01-01T00:00:00.000Z',effectiveLimits:{aiActionsPerMonth:limit},createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString()});
 const input=(operationId:string,extra:Partial<QuotaInput>={}):QuotaInput=>({tenantId,metric:'aiActions',amount:1,operationId,state:'RESERVED',...extra});
 return {db,tenantId,repository,input,reserve:(id:string,extra:Partial<QuotaInput>={})=>repository.reserve(input(id,extra),()=>now),subscription:db.collection('subscriptions').doc(tenantId)};
}
describe('C05 integer quota thresholds',()=>{
 it('does not round up before the exact boundary',()=>{
  expect(quotaSummary('aiActions',69,100).thresholds).toEqual([]);
  expect(quotaSummary('aiActions',70,100).thresholds).toEqual([70]);
  expect(quotaSummary('aiActions',90,100).thresholds).toEqual([70,90]);
  expect(quotaSummary('aiActions',100,100).thresholds).toEqual([70,90,100]);
  expect(quotaSummary('aiActions',0,0)).toMatchObject({blocked:true,remaining:0,thresholds:[100]});
 });
});
describe.skipIf(!enabled)('C05 real Firestore quota admission',()=>{
 it('serializes distinct requests at the ceiling and records thresholds',async()=>{
  const h=await setup(10);
  for(let i=0;i<8;i++)await h.reserve('seed_'+i);
  const results=await Promise.allSettled(Array.from({length:4},(_,i)=>h.reserve('request_'+i)));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(2);
  for(const r of results)if(r.status==='rejected')expect(r.reason).toMatchObject({code:'USAGE_LIMIT_EXCEEDED'});
  expect(await h.repository.find(h.tenantId,'aiActions',quotaPeriod(now))).toMatchObject({value:10});
  const alerts=await h.db.collection('usageThresholds').where('tenantId','==',h.tenantId).get();
  expect(alerts.docs.map(d=>d.get('threshold')).sort((a,b)=>a-b)).toEqual([70,90,100]);
 },60000);
 it('replays exactly once, rejects altered scope and isolates tenants',async()=>{
  const h=await setup(),other=await setup();
  const results=await Promise.all(Array.from({length:4},()=>h.reserve('stable',{unitId:'main',capability:'FAST_CHAT'})));
  expect(results.filter(r=>r.fresh)).toHaveLength(1);
  await expect(h.reserve('stable',{unitId:'foreign',capability:'FAST_CHAT'})).rejects.toMatchObject({code:'USAGE_IDEMPOTENCY_CONFLICT'});
  expect((await other.reserve('stable',{unitId:'main',capability:'FAST_CHAT'})).fresh).toBe(true);
  expect(await h.repository.find(h.tenantId,'aiActions',quotaPeriod(now))).toMatchObject({value:1});
  expect(await other.repository.find(other.tenantId,'aiActions',quotaPeriod(now))).toMatchObject({value:1});
 },60000);
 it('rechecks subscription and rejects corrupt counters',async()=>{
  const h=await setup(1);await h.reserve('first');
  await h.subscription.update({status:'PAST_DUE'});
  await expect(h.reserve('second')).rejects.toMatchObject({code:'SUBSCRIPTION_INACTIVE'});
  await h.subscription.update({status:'ACTIVE',effectiveLimits:{aiActionsPerMonth:2}});
  const counter=h.db.collection('usageCounters').doc(quotaCounterId(h.tenantId,'aiActions',quotaPeriod(now)));
  await counter.update({tenantId:'foreign'});
  try{
   await expect(h.reserve('second')).rejects.toMatchObject({code:'USAGE_COUNTER_INVALID'});
   expect((await h.db.collection('usageOperations').doc(quotaOperationId(h.input('second'))).get()).exists).toBe(false);
  }finally{await counter.update({tenantId:h.tenantId});}
 },60000);
 it('does not resurrect an operation on month rollover',async()=>{
  const h=await setup(1);await h.repository.reserve(h.input('prior'),()=>Date.parse('2026-11-30T23:59:59Z'));
  expect((await h.reserve('prior')).fresh).toBe(false);expect((await h.reserve('new')).fresh).toBe(true);
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
 },60000);
});

describe.skipIf(!enabled)('C05 metered provider admission and recovery boundaries',()=>{
 const request=(tenantId:string,id:string):AIRequest=>({tenantId,capability:'FAST_CHAT',input:'synthetic',quotaScope:{operationId:id,unitId:'main'}});
 function provider(id:string,success:boolean):AIProviderInterface{
  return {id,supports:()=>true,healthCheck:async()=>({ok:true}),generate:vi.fn(async()=>success?{ok:true,data:{provider:id,model:'fixture-model',content:'ok',inputTokens:3,outputTokens:5}}:{ok:false})};
 }
 it('reserves one logical action, meters each fallback, denies replay and ceiling before I/O',async()=>{
  const h=await setup(1),first=provider('gemini',false),fallback=provider('openai',true),quota=new FirestoreCognitiveQuota(()=>h.db,()=>now);
  const router=new ResilientAIRouter([first,fallback],{quota,now:()=>now,priceSnapshots:[{provider:'openai',model:'fixture-model',currency:'USD',priceSnapshotId:'synthetic-price-v1',inputMicroUsdPerMillionTokens:1000000,outputMicroUsdPerMillionTokens:2000000}]});
  expect(await router.execute(request(h.tenantId,'action'))).toMatchObject({ok:true,data:{provider:'openai'}});
  expect(await router.execute(request(h.tenantId,'action'))).toMatchObject({ok:false,error:{code:'AI_QUOTA_REPLAY_REQUIRES_RECONCILIATION'}});
  expect(await router.execute(request(h.tenantId,'new'))).toMatchObject({ok:false,error:{code:'USAGE_LIMIT_EXCEEDED'}});
  expect(first.generate).toHaveBeenCalledTimes(1);expect(fallback.generate).toHaveBeenCalledTimes(1);
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
  const events=(await h.db.collection('cognitiveUsageEvents').where('tenantId','==',h.tenantId).get()).docs.map(d=>d.data());
  expect(events).toHaveLength(2);
  expect(events.find(x=>x.provider==='gemini')).toMatchObject({outcome:'FAILED',cost:{status:'UNKNOWN'},unitId:'main'});
  expect(events.find(x=>x.provider==='openai')).toMatchObject({outcome:'SUCCESS',fallbackUsed:true,cost:{status:'ESTIMATED_CATALOG',modelCostMicroUsd:13,priceSnapshotId:'synthetic-price-v1'}});
  const ops=(await h.db.collection('usageOperations').where('tenantId','==',h.tenantId).get()).docs;
  expect(ops).toHaveLength(1);expect(ops[0].data()).toMatchObject({resolution:'CONSUMED'});
  expect((await ops[0].ref.collection('attempts').get()).size).toBe(2);
 },60000);
 it('suspension during a failed first call prevents fallback',async()=>{
  const h=await setup(2),first=provider('gemini',false),fallback=provider('openai',true);
  first.generate=vi.fn(async()=>{await h.subscription.update({status:'PAST_DUE'});return {ok:false};});
  const router=new ResilientAIRouter([first,fallback],{quota:new FirestoreCognitiveQuota(()=>h.db,()=>now),now:()=>now});
  expect(await router.execute(request(h.tenantId,'suspend'))).toMatchObject({ok:false,error:{code:'SUBSCRIPTION_INACTIVE'}});
  expect(fallback.generate).not.toHaveBeenCalled();
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
 },60000);
 it('denies a provider if durable attempt recording is unavailable and keeps capacity held',async()=>{
  const h=await setup(2),first=provider('gemini',true),fallback=provider('openai',true);
  const quota=new FirestoreCognitiveQuota(()=>h.db,()=>now);
  vi.spyOn(quota,'begin').mockRejectedValueOnce(Error('fixture database failure'));
  const router=new ResilientAIRouter([first,fallback],{quota,now:()=>now});
  expect(await router.execute(request(h.tenantId,'unavailable'))).toMatchObject({ok:false,error:{code:'AI_USAGE_RECONCILIATION_REQUIRED'}});
  expect(first.generate).not.toHaveBeenCalled();expect(fallback.generate).not.toHaveBeenCalled();
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
 },60000);
});

describe.skipIf(!enabled)('C05 stale reservation reconciliation',()=>{
 it('retains capacity and never redispatches an unacknowledged attempt',async()=>{
  const h=await setup(2),quota=new FirestoreCognitiveQuota(()=>h.db,()=>now);
  const req:AIRequest={tenantId:h.tenantId,capability:'FAST_CHAT',input:'synthetic',quotaScope:{operationId:'crash',unitId:'main'}};
  const op=await quota.reserve(req);
  await quota.begin(op,{tenantId:h.tenantId,requestId:'attempt-crash',provider:'gemini',capability:'FAST_CHAT',occurredAt:new Date(now).toISOString(),fallbackUsed:false});
  const before=await h.repository.find(h.tenantId,'aiActions','2026-12');
  const cutoff=now+15*60_000;
  await reconcileStaleAIQuota(h.db,cutoff);
  const row=await h.db.collection('usageOperations').doc(op.id).get();
  expect(row.data()).toMatchObject({resolution:'UNKNOWN',reconciled:true});
  expect(row.get('reconcileAfter')).toBeUndefined();
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toEqual(before);
  await expect(quota.reserve(req)).rejects.toMatchObject({code:'AI_QUOTA_REPLAY_REQUIRES_RECONCILIATION'});
  await expect(quota.begin(op,{tenantId:h.tenantId,requestId:'new-attempt',provider:'openai',capability:'FAST_CHAT',occurredAt:new Date(now).toISOString(),fallbackUsed:true})).rejects.toThrow();
  await reconcileStaleAIQuota(h.db,cutoff+1000);
  expect((await h.db.collection('usageOperations').doc(op.id).get()).data()).toEqual(row.data());
 },60000);
 it('reconciles a durable success without counting another action',async()=>{
  const h=await setup(1),quota=new FirestoreCognitiveQuota(()=>h.db,()=>now);
  const req:AIRequest={tenantId:h.tenantId,capability:'FAST_CHAT',input:'synthetic',quotaScope:{operationId:'ack-lost'}};
  const op=await quota.reserve(req),attempt={tenantId:h.tenantId,requestId:'ack-'+randomUUID(),provider:'gemini',capability:'FAST_CHAT' as const,occurredAt:new Date(now).toISOString(),fallbackUsed:false};
  await quota.begin(op,attempt);await quota.record(op,{...attempt,model:'fixture',outcome:'SUCCESS',latencyMs:1,cost:{status:'UNKNOWN'}});
  await reconcileStaleAIQuota(h.db,now+15*60_000);
  expect((await h.db.collection('usageOperations').doc(op.id).get()).data()).toMatchObject({resolution:'CONSUMED',reconciled:true});
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
 },60000);
 it('quarantines corrupt evidence without blocking healthy tenants or hiding unresolved integrity failures',async()=>{
  const bad=await setup(2),healthy=await setup(2);
  const badQuota=new FirestoreCognitiveQuota(()=>bad.db,()=>now),healthyQuota=new FirestoreCognitiveQuota(()=>healthy.db,()=>now);
  const req=(tenantId:string,id:string):AIRequest=>({tenantId,capability:'FAST_CHAT',input:'synthetic',quotaScope:{operationId:id}});
  const badOp=await badQuota.reserve(req(bad.tenantId,'poisoned')),healthyOp=await healthyQuota.reserve(req(healthy.tenantId,'healthy'));
  const counter=bad.db.collection('usageCounters').doc(quotaCounterId(bad.tenantId,'aiActions','2026-12'));
  await counter.update({tenantId:'foreign'});
  const corruptBefore=(await counter.get()).data(),cutoff=now+15*60_000;
  const result=await reconcileStaleAIQuota(bad.db,cutoff);
  expect(result).toMatchObject({blocked:1,blockedOutstanding:true});
  const badRef=bad.db.collection('usageOperations').doc(badOp.id),healthyRef=healthy.db.collection('usageOperations').doc(healthyOp.id);
  const quarantined=(await badRef.get()).data();
  expect(quarantined).toMatchObject({tenantId:bad.tenantId,state:'RESERVED',reconciliationBlocked:true,reconciliationBlockedReason:'USAGE_COUNTER_INVALID',reconciliationOriginalDeadline:new Date(cutoff).toISOString()});
  expect(quarantined?.resolution).toBeUndefined();expect(quarantined?.reconcileAfter).toBeUndefined();
  expect((await counter.get()).data()).toEqual(corruptBefore);
  expect((await healthyRef.get()).data()).toMatchObject({tenantId:healthy.tenantId,resolution:'UNKNOWN',reconciled:true});
  expect(await healthy.repository.find(healthy.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
  await expect(badQuota.finish(badOp,'CONSUMED')).rejects.toMatchObject({code:'AI_QUOTA_RECONCILIATION_BLOCKED'});
  const repeat=await reconcileStaleAIQuota(bad.db,cutoff+1000);
  expect(repeat).toMatchObject({blocked:0,blockedOutstanding:true});
  expect((await badRef.get()).data()).toEqual(quarantined);
 },60000);
});
