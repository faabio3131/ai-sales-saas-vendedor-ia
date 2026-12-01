import {describe,it,expect} from 'vitest';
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
  await h.db.collection('usageCounters').doc(quotaCounterId(h.tenantId,'aiActions',quotaPeriod(now))).update({tenantId:'foreign'});
  await expect(h.reserve('second')).rejects.toMatchObject({code:'USAGE_COUNTER_INVALID'});
  expect((await h.db.collection('usageOperations').doc(quotaOperationId(h.input('second'))).get()).exists).toBe(false);
 },60000);
 it('does not resurrect an operation on month rollover',async()=>{
  const h=await setup(1);await h.repository.reserve(h.input('prior'),()=>Date.parse('2026-11-30T23:59:59Z'));
  expect((await h.reserve('prior')).fresh).toBe(false);expect((await h.reserve('new')).fresh).toBe(true);
  expect(await h.repository.find(h.tenantId,'aiActions','2026-12')).toMatchObject({value:1});
 },60000);
});
