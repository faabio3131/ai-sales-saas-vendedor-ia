import {describe,it,expect} from 'vitest';
import {FirestoreGovernanceRepository} from '../src/governance/repository';
import type {AutonomyPolicy,ToolReceipt} from '../src/governance/model';
import {governanceReceiptKey} from '../src/governance/repository';
import {createHash,randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreMultiSectorOnboarding} from '../src/onboarding/firestoreRepository';
import {MultiSectorOnboarding} from '../src/onboarding/service';
import {FirestoreRetailRepository} from '../src/retail/firestoreRepository';
import {RetailService} from '../src/retail/service';
import {FirestoreCustomerRepository} from '../src/customers/firestoreRepository';
import {FirestoreSubscriptionRepository} from '../src/plans/firestoreRepository';
import type {Subscription} from '../src/plans/model';
import {FirestoreCapabilityRepository} from '../src/capabilities/firestoreRepository';
import {FirestoreBusinessProfileRepository} from '../src/business/firestoreRepository';
import {BusinessProfileService} from '../src/business/service';
import {CapabilityRegistryService} from '../src/capabilities/service';
import {FirestoreScheduleRepository} from '../src/scheduling/firestoreRepository';
import {SchedulingService} from '../src/scheduling/service';
import {multisectorReport} from '../src/onboarding/report';
import {actor} from './t10ScheduleSupport';
import {packConfig,packInput} from './t11PackSupport';
import {cartInput,confirmInput,products} from './t12RetailSupport';
import {readSectorEvidence} from '../src/finance/sectorEvidence';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {FirestoreTenantMembershipRepository} from '../src/tenancy/firebaseMembershipRepository';
import {createMultiSectorOnboardingRouter} from '../src/onboarding/routes';
import {capabilityHttpGate} from '../src/capabilities/httpGuard';
import {createFinanceRouter} from '../src/finance/routes';
import {FinancialService} from '../src/finance/service';
import {FinanceQuestionService} from '../src/finance/questions';
import {FirestoreFinanceSourceRepository,FirestoreFinanceSettingsRepository} from '../src/finance/firestoreRepository';
import {errorHandler} from '../src/api/middleware/errorHandler';
const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('Unsafe emulator configuration');
const key=(...s:string[])=>createHash('sha256').update(JSON.stringify(s)).digest('hex');
const input=(templateId='retail',mode='NATIVE_OPERATIONS')=>({templateId,mode,businessName:'Fixture empresa',assistantName:'Assistente fixture',timezone:'America/Sao_Paulo',memoryRetentionDays:90,contact:'5511990000000',address:'Rua fixture 12',hours:'Segunda a sábado',reason:'Configuração teste'});
async function setup(t='t12_'+randomUUID().replace(/-/g,'').slice(0,20)){
 const db=getFirestore(ensureFirebaseAdminApp()),ctx=actor(t),u='main',subs=new FirestoreSubscriptionRepository(),customers=new FirestoreCustomerRepository();
 const sub:Subscription={id:'sub-'+t,tenantId:t,planCode:'STANDARD',status:'ACTIVE',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 const onboarding=new MultiSectorOnboarding(new FirestoreMultiSectorOnboarding()),retail=new RetailService(new FirestoreRetailRepository(),customers);
 const profiles=new FirestoreBusinessProfileRepository(),profile=new BusinessProfileService(profiles),caps=new CapabilityRegistryService(new FirestoreCapabilityRepository(),profiles);
 const scheduling=new SchedulingService(new FirestoreScheduleRepository(),customers);
 await customers.create({id:'customer-'+t,tenantId:t,name:'Fixture',status:'ACTIVE',externalIdentities:[],createdAt:sub.createdAt,updatedAt:sub.updatedAt});
 return {db,t,ctx,u,subs,sub,onboarding,retail,profile,caps,scheduling,activate:()=>subs.upsert(sub)};
}
describe.skipIf(!enabled)('T12 isolated Firestore onboarding, inventory and multisegment certification',()=>{
 it.each([
  ['restaurant','FOOD_SERVICE'],['retail','RETAIL'],['services','SERVICES'],
  ['salon','BEAUTY'],['barbershop','BEAUTY'],['aesthetics','HEALTH_SERVICE'],['general','OTHER'],
 ])('finance cohort remains scoped for %s in both operational modes',async(template,vertical)=>{
  for(const mode of ['NATIVE_OPERATIONS','INTEGRATED_OPERATIONS']){
   const h=await setup();await h.activate();
   await h.onboarding.create(h.ctx,h.u,input(template,mode));
   for(const period of ['day','week','month']){
    const report=await multisectorReport(h.ctx,h.u,{period});
    expect(report).toMatchObject({tenantId:h.t,unitId:h.u,vertical,profileVersion:1,mode,source:'CANONICAL_CURRENT_STATE_COHORT',commercialGoLiveAuthorized:false,window:{period,timezone:'America/Sao_Paulo'}});
    expect(report.metrics.food.orders).toBe(0);
    expect(report.metrics.retail.orders).toBe(0);
    expect(report.metrics.services.appointments).toBe(0);
   }
   await expect(multisectorReport({...h.ctx,role:'STAFF'},h.u,{period:'month'})).rejects.toMatchObject({code:'BUSINESS_MANAGEMENT_DENIED'});
   await expect(multisectorReport(h.ctx,'unconfigured',{period:'month'})).rejects.toMatchObject({code:'REPORT_PROFILE_REQUIRED'});
  }
 },60000);
 it('atomic profile + assignment onboarding, inactive subscription rejects all writes, parallel retries produce one version',async()=>{
  const h=await setup(),k=key(h.t,h.u);
  await expect(h.onboarding.create(h.ctx,h.u,input())).rejects.toMatchObject({code:'ONBOARDING_ACTIVE_PLAN_REQUIRED'});
  expect((await h.db.collection('businessProfiles').doc(k).get()).exists).toBe(false);
  expect((await h.db.collection('unitCapabilityAssignments').doc(k).get()).exists).toBe(false);
  await h.activate();
  const rows=await Promise.all(Array.from({length:6},()=>h.onboarding.create(h.ctx,h.u,input())));
  expect(new Set(rows.map(r=>r.createdAt)).size).toBe(1);
  expect((await h.db.collection('businessProfiles').doc(k).collection('versions').get()).size).toBe(1);
  expect((await h.db.collection('unitCapabilityAssignments').doc(k).collection('versions').get()).size).toBe(1);
  await expect(h.onboarding.create(h.ctx,h.u,input('salon'))).rejects.toMatchObject({code:'ONBOARDING_ALREADY_EXISTS'});
  expect((await h.caps.resolve(h.ctx,h.u,'RETAIL_CHECKOUT')).authorized).toBe(true);
  await h.subs.upsert({...h.sub,status:'CANCELLED'});
  expect((await h.caps.resolve(h.ctx,h.u,'RETAIL_CHECKOUT')).status).toBe('PLAN_INACTIVE');
  const url='http://127.0.0.1:8089/v1/projects/demo-atendevende-t10/databases/(default)/documents/multisectorOnboarding/'+k;
  expect((await fetch(url)).status).toBe(403);
 },60000);
 it('actual transactions prevent oversell, preserve immutable movement and order versions, retire only after completion/cancellation',async()=>{
  const h=await setup();await h.activate();await h.onboarding.create(h.ctx,h.u,input());
  await h.retail.publish(h.ctx,h.u,{expectedVersion:0,items:products});
  await h.retail.adjust(h.ctx,h.u,'sku-a',{expectedVersion:0,onHand:2,reason:'Inicial'});
  const carts=await Promise.all(Array.from({length:8},(_,i)=>h.retail.createCart(h.ctx,h.u,cartInput(h.t,'cart-'+i,2))));
  const results=await Promise.allSettled(carts.map((b,i)=>h.retail.confirm(h.ctx,h.u,b.id,confirmInput(1,10000,'confirm-'+i))));
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const winner=results.find(x=>x.status==='fulfilled')!;if(winner.status!=='fulfilled')throw Error('No winner');
  const o=winner.value;
  expect((await h.retail.inventory(h.ctx,h.u))[0].stock).toMatchObject({onHand:2,reserved:2});
  const retire={expectedVersion:1,templateId:'RETAIL_STD' as const,templateVersion:1 as const,enabledCapabilities:['CORE_KNOWLEDGE' as const],reason:'Desativação controlada'};
  await expect(h.caps.publish(h.ctx,h.u,retire)).rejects.toMatchObject({code:'CAPABILITY_ACTIVE_RETAIL_ORDERS_BLOCK_CHANGE'});
  const paid=await h.retail.recordManual(h.ctx,h.u,o.id,{expectedVersion:2,idempotencyKey:'cash',method:'CASH',amountMinor:10000,evidenceRef:'Caixa'});
  const done=await h.retail.complete(h.ctx,h.u,o.id,{expectedVersion:paid.version,idempotencyKey:'complete'});
  expect(done.status).toBe('COMPLETED');
  expect((await h.retail.inventory(h.ctx,h.u))[0].stock).toMatchObject({onHand:0,reserved:0});
  const unit=h.db.collection('retailUnits').doc(key(h.t,h.u));
  expect((await unit.collection('orders').doc(o.id).collection('versions').get()).size).toBe(4);
  expect((await unit.collection('movements').get()).size).toBe(3);
  expect((await unit.get()).get('activeOrders')).toBe(0);
  const report=await multisectorReport(h.ctx,h.u,{period:'month'});
  expect(report).toMatchObject({tenantId:h.t,unitId:h.u,vertical:'RETAIL',profileVersion:expect.any(Number),source:'CANONICAL_CURRENT_STATE_COHORT',commercialGoLiveAuthorized:false});
  expect(report.metrics.retail).toMatchObject({completed:1,completedValueMinor:10000,manuallyRecordedCompletedMinor:10000,verifiedCompletedMinor:0});
  expect(report.metrics.services.appointments).toBe(0);
  const evidence=await readSectorEvidence(h.ctx,h.u);
  expect(evidence).toMatchObject({officialLedger:false,review:[],facts:[{source:'RETAIL',kind:'MANUAL_RECEIPT_RECORDED',amountMinor:10000}]});
  const orderRef=unit.collection('orders').doc(o.id),original=(await orderRef.get()).data()!;
  await orderRef.update({'payment.evidenceRef':'tampered'});
  await expect(multisectorReport(h.ctx,h.u,{period:'month'})).rejects.toMatchObject({code:'REPORT_SOURCE_VERSION_MISMATCH'});
  await expect(readSectorEvidence(h.ctx,h.u)).rejects.toMatchObject({code:'FINANCE_HISTORY_VERSION_MISMATCH'});
  await orderRef.set(original);
  await h.caps.publish(h.ctx,h.u,retire);
  await expect(h.retail.createCart(h.ctx,h.u,cartInput(h.t,'after-retire'))).rejects.toMatchObject({code:'RETAIL_CAPABILITY_OR_PLAN_REQUIRED'});
  const url='http://127.0.0.1:8089/v1/projects/demo-atendevende-t10/databases/(default)/documents/retailUnits/'+key(h.t,h.u)+'/orders/'+o.id;
  expect((await fetch(url)).status).toBe(403);
 },60000);
 it('cross-pack onboarding uses actual T10/T11 scheduling and denies new appointments after subscription loss; integrated mode cannot create native operation',async()=>{
  const a=await setup(),b=await setup();await a.activate();await b.activate();
  await a.onboarding.create(a.ctx,a.u,input('salon'));
  await b.onboarding.create(b.ctx,b.u,input('retail','INTEGRATED_OPERATIONS'));
  await a.scheduling.configure(a.ctx,a.u,packConfig('SALON',0,false));
  const day=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
  const bkg=await a.scheduling.reserve(a.ctx,a.u,packInput(a.t,day+'T13:00:00Z'));
  const c=await a.scheduling.confirm(a.ctx,a.u,bkg.id,{expectedVersion:1,idempotencyKey:'confirm'});
  expect(c.status).toBe('CONFIRMED');
  await b.retail.publish(b.ctx,b.u,{expectedVersion:0,items:products.map(p=>({...p,trackStock:false}))});
  await expect(b.retail.createCart(b.ctx,b.u,cartInput(b.t))).rejects.toMatchObject({code:'RETAIL_CAPABILITY_OR_PLAN_REQUIRED'});
  await expect(b.scheduling.get(b.ctx,b.u,bkg.id)).rejects.toMatchObject({code:'SCHEDULE_BOOKING_NOT_FOUND'});
  await a.subs.upsert({...a.sub,status:'EXPIRED'});
  await expect(a.scheduling.availability(a.ctx,a.u,{serviceId:'service-a',professionalId:'pro-a',date:day})).rejects.toMatchObject({code:'SCHEDULE_CAPABILITY_REQUIRED'});
  expect((await a.scheduling.cancel(a.ctx,a.u,c.id,{expectedVersion:c.version,idempotencyKey:'cancel',reason:'Solicitação do cliente'})).status).toBe('CANCELLED');
 },60000);
});

describe.skipIf(!enabled)('T13 production repository policy fencing',()=>{
 it('rejects outdated reservation atomically and preserves a valid completed receipt',async()=>{
  const t='t13_'+randomUUID().replace(/-/g,''),u='main',repo=new FirestoreGovernanceRepository(),now=new Date().toISOString();
  const p:AutonomyPolicy={tenantId:t,unitId:u,version:1,mode:'AUTONOMOUS_GOVERNED',allowedTools:['ORDER_STATUS'],maxOrderMinor:0,maxPaymentMinor:0,updatedAt:now,updatedBy:'owner'};
  await repo.publishPolicy(p,0);
  const make=(k:string):ToolReceipt=>({id:governanceReceiptKey(t,u,k),tenantId:t,unitId:u,actorId:'owner',tool:'ORDER_STATUS',requestHash:'hash-'+k,idempotencyKey:k,policyVersion:1,status:'RESERVED',createdAt:now,updatedAt:now});
  const committed=make('committed');
  await repo.reserve(committed,undefined,0,now);
  await repo.finish(committed,'COMPLETED',now,{ok:true});
  await repo.publishPolicy({...p,version:2,allowedTools:[]},1);
  const stale=make('stale');
  await expect(repo.reserve(stale,undefined,0,now)).rejects.toMatchObject({code:'AUTONOMY_POLICY_VERSION_CONFLICT'});
  expect(await repo.getReceipt(t,u,'stale')).toBeNull();
  expect(await repo.reserve(committed,undefined,0,now)).toMatchObject({created:false,receipt:{status:'COMPLETED'}});
 },60000);
});

describe.skipIf(!enabled)('T13.7 authenticated HTTP financial perimeter',()=>{
 it('checks actual session, membership, capability, unit and admin role before returning data',async()=>{
  const a=await setup(),b=await setup();await a.activate();await b.activate();
  await a.onboarding.create(a.ctx,a.u,input('restaurant'));
  await b.onboarding.create(b.ctx,b.u,input('retail'));
  const sessions=new SessionService(randomUUID()+randomUUID()),owner='auth_'+randomUUID(),staff='auth_'+randomUUID();
  const membership=a.db.collection('users').doc('member_'+randomUUID());
  await membership.create({authUserId:owner,tenantId:a.t,status:'ACTIVE',role:'OWNER'});
  await a.db.collection('users').doc('member_'+randomUUID()).create({authUserId:owner,tenantId:b.t,status:'ACTIVE',role:'OWNER'});
  await a.db.collection('users').doc('member_'+randomUUID()).create({authUserId:staff,tenantId:a.t,status:'ACTIVE',role:'STAFF'});
  const app=express(),auth=createAuthenticationMiddleware(sessions),tenant=createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository());
  const finance=new FinancialService(new FirestoreFinanceSourceRepository(),new FirestoreBusinessProfileRepository(),new FirestoreFinanceSettingsRepository());
  app.use('/api/onboarding',auth,tenant,createMultiSectorOnboardingRouter());
  app.use('/api/finance',auth,tenant,capabilityHttpGate('FOOD_FINANCE'),createFinanceRouter(finance,new FinanceQuestionService(finance)));
  app.use(errorHandler);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
   const get=(path:string,t:string,user?:string)=>fetch(origin+path,{headers:{'x-tenant-id':t,...(user?{cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:user})}:{})}});
   const path='/api/finance/units/main/snapshot?period=day',cohort='/api/onboarding/units/main/report?period=month';
   const ok=await get(path,a.t,owner);expect(ok.status).toBe(200);expect(await ok.json()).toMatchObject({ok:true,data:{tenantId:a.t,unitId:'main',coverage:'T03_T04_ORDER_PAYMENTS_ONLY',metrics:{confirmedReceiptsMinor:0}}});
   const sector=await get(cohort,b.t,owner);expect(sector.status).toBe(200);expect(await sector.json()).toMatchObject({ok:true,data:{tenantId:b.t,vertical:'RETAIL',source:'CANONICAL_CURRENT_STATE_COHORT'}});
   expect((await get(path,b.t,owner)).status).toBe(403);
   expect((await get(path,a.t)).status).toBe(401);
   expect((await get(cohort,a.t,staff)).status).toBe(403);
   expect((await get(path,a.t,staff)).status).toBe(403);
   expect((await get(cohort,'foreign_'+randomUUID(),owner)).status).toBe(403);
   expect((await get('/api/onboarding/units/unconfigured/report',a.t,owner)).status).toBe(409);
   await membership.update({status:'INACTIVE'});
   expect((await get(path,a.t,owner)).status).toBe(403);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
 },60000);
});
