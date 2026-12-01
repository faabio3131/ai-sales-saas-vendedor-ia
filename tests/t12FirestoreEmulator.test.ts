import {NFCoreBridge} from '../src/fiscal/nfcoreBridge';
import {FirestoreNFCoreJournal,NFCoreReadinessService,NFCoreSalePreparationService,type FiscalSourceSelector} from '../src/fiscal/nfcoreJournal';
import {SALES_PREPARATION_CONTRACT,type ReviewedSaleFacts} from '../src/fiscal/nfcoreSaleContract';
import {FirestoreSyntheticAttemptJournal,NFCoreSyntheticAttemptService} from '../src/fiscal/nfcoreSyntheticAttempt';
import {fiscalFood,nfcoreFixture,capabilityReply,preparedReply,fiscalJurisdiction} from './nfcoreBridgeSupport';
import {describe,it,expect,vi} from 'vitest';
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
import {T12_CATALOG_V1_REFERENCE} from '../src/plans/versionedCatalog';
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
import {QuoteService} from '../src/quotes/service';
import {FirestoreQuoteRepository,FirestoreQuoteItemRepository} from '../src/quotes/firestoreRepository';
import {FirestoreCatalogRepository} from '../src/catalog/firestoreRepository';
import {FirestoreOpportunityRepository} from '../src/leads/firestoreRepository';
import {FirestorePaymentRepository,FirestorePaymentWebhookEventRepository} from '../src/payments/firestoreRepository';
import {FirestorePaymentCreationIntentRepository} from '../src/payments/creationIntent';
import {FirestoreProviderIdentityLookup} from '../src/payments/providerIdentity';
import {readTenantFinanceReconciliation} from '../src/finance/reconciliationInventory';
import {HorizontalFinanceService} from '../src/finance/horizontalService';
import {createHorizontalFinanceRouter} from '../src/finance/horizontalRoutes';
import {createCustomersRouter} from '../src/customers/routes';
import {createLeadsRouter} from '../src/leads/routes';
import {createDashboardRouter} from '../src/dashboard/routes';
import {createSalesRouter} from '../src/sales/routes';
import {attendanceHash} from '../src/channels/evolutionAttendance';
import {PaymentService} from '../src/payments/service';
import {FirestorePaymentMethodsRepository,PaymentMethodsService} from '../src/payments/methods';
import type {PaymentProviderInterface} from '../src/payments/contracts';
import type {ProviderPaymentRequest,ProviderPaymentResult} from '../src/payments/model';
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
 it('resolves the C04 snapshot inside onboarding and rejects forged references before writes',async()=>{
  const h=await setup(),binding={...T12_CATALOG_V1_REFERENCE},capabilities=new FirestoreCapabilityRepository();
  const denied:Subscription={...h.sub,source:'COMMAND_C04',catalogRef:{...binding,sha256:'a'.repeat(64)}};
  await h.subs.upsert(denied);
  await expect(h.onboarding.create(h.ctx,h.u,input())).rejects.toMatchObject({code:'ONBOARDING_ACTIVE_PLAN_REQUIRED'});
  expect((await h.db.collection('businessProfiles').doc(key(h.t,h.u)).get()).exists).toBe(false);
  expect((await h.db.collection('unitCapabilityAssignments').doc(key(h.t,h.u)).get()).exists).toBe(false);
  const valid:Subscription={...h.sub,source:'COMMAND_C04',catalogRef:binding};
  await h.subs.upsert(valid);
  await h.onboarding.create(h.ctx,h.u,input());
  expect(await capabilities.planEligible(h.t,h.u,Date.now())).toBe(true);
  await h.subs.upsert({...valid,effectiveLimits:{aiActionsPerMonth:2001}});
  expect(await capabilities.planEligible(h.t,h.u,Date.now())).toBe(false);
  expect((await h.db.collection('businessProfiles').doc(key(h.t,h.u)).get()).exists).toBe(true);
  expect((await h.db.collection('multisectorOnboarding').doc(key(h.t,h.u)).get()).exists).toBe(true);
 },60000);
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
  app.use('/api/finance-horizontal',auth,tenant,express.json(),createHorizontalFinanceRouter());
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
   const horizontal='/api/finance-horizontal/units/main/report?period=month';
   const hr=await get(horizontal,b.t,owner);expect(hr.status).toBe(200);
   expect(await hr.json()).toMatchObject({ok:true,data:{tenantId:b.t,unitId:'main',source:'HORIZONTAL_CANONICAL_RECONSTRUCTION'}});
   expect((await get(horizontal,a.t,staff)).status).toBe(403);
   expect((await get(horizontal,b.t)).status).toBe(401);
   // Rollback denies both horizontal read methods while keeping the original
   // T05 and T12 authorized paths alive. No data or authority is migrated.
   vi.stubEnv('HORIZONTAL_FINANCE_READ_MODE','DISABLED');
   try{
    const disabled=await get(horizontal,b.t,owner);
    expect(disabled.status).toBe(503);expect(await disabled.json()).toMatchObject({ok:false,error:{code:'HORIZONTAL_FINANCE_READ_DISABLED'}});
    const deniedAsk=await fetch(origin+'/api/finance-horizontal/units/main/ask',{method:'POST',headers:{'x-tenant-id':b.t,
     cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:owner}),'content-type':'application/json'},body:JSON.stringify({question:'Quanto recebi?'})});
    expect(deniedAsk.status).toBe(503);
    expect((await get(path,a.t,owner)).status).toBe(200);
    expect((await get(cohort,b.t,owner)).status).toBe(200);
   }finally{vi.unstubAllEnvs();}
   const restored=await get(horizontal,b.t,owner);
   expect(restored.status).toBe(200);expect(restored.headers.get('cache-control')).toBe('no-store');
   expect((await get(cohort,a.t,staff)).status).toBe(403);
   expect((await get(path,a.t,staff)).status).toBe(403);
   expect((await get(cohort,'foreign_'+randomUUID(),owner)).status).toBe(403);
   expect((await get('/api/onboarding/units/unconfigured/report',a.t,owner)).status).toBe(409);
   await membership.update({status:'INACTIVE'});
   expect((await get(path,a.t,owner)).status).toBe(403);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
 },60000);
});

describe.skipIf(!enabled)('FH-01 horizontal financial source binding',()=>{
 async function quoteFixture(template='general',mode='NATIVE_OPERATIONS'){
  const h=await setup();await h.activate();await h.onboarding.create(h.ctx,h.u,input(template,mode));
  const member=h.db.collection('users').doc(h.ctx.userId!);
  await member.create({authUserId:'fixture-'+h.t,tenantId:h.t,status:'ACTIVE',role:'OWNER'});
  const catalog=new FirestoreCatalogRepository(),itemId='item-'+h.t,now=new Date().toISOString();
  await catalog.create({id:itemId,tenantId:h.t,type:'PRODUCT',name:'Item',active:true,priceMinor:5000,currency:'BRL',createdAt:now,updatedAt:now});
  const quotes=new FirestoreQuoteRepository(),items=new FirestoreQuoteItemRepository(),
   service=new QuoteService(quotes,items,catalog,new FirestoreCustomerRepository(),new FirestoreOpportunityRepository());
  const req={unitId:h.u,customerId:'customer-'+h.t,items:[{catalogItemId:itemId,quantity:1}]};
  return {...h,member,quotes,items,service,req};
 }
 it.each(['restaurant','retail','services','salon','aesthetics','general'])('binds quote and atomic items in %s, in both modes',async(template)=>{
  for(const mode of ['NATIVE_OPERATIONS','INTEGRATED_OPERATIONS']){
   const h=await quoteFixture(template,mode);
   const created=await h.service.create(h.ctx,h.req),q=created.quote;
   expect(q).toMatchObject({tenantId:h.t,unitId:h.u,version:1,unitBinding:{profileVersion:1,assignmentVersion:1,operationMode:mode,boundBy:h.ctx.userId}});
   expect(created.items[0]).toMatchObject({quoteId:q.id,unitId:h.u,totalMinor:5000});
   expect(await h.service.get(h.ctx,q.id)).toEqual(created);
   const sent=await h.service.send(h.ctx,q.id);
   const accepted=await h.service.accept(h.ctx,q.id);
   expect(accepted).toMatchObject({status:'ACCEPTED',version:3,unitBinding:q.unitBinding});
   expect(sent.version).toBe(2);
   const report=await new HorizontalFinanceService().report(h.ctx,h.u,{period:'month'});
   expect(report).toMatchObject({vertical:q.unitBinding!.vertical,mode,totals:{pspReceiptsMinor:0,manualReceiptsMinor:0,refundsMinor:0,netReceiptsMinor:0}});
   const ref=h.db.collection('quotes').doc(q.id);
   expect((await ref.collection('versions').get()).size).toBe(3);
   await expect(h.quotes.update({...accepted,unitId:'unconfigured'},h.ctx)).rejects.toMatchObject({code:'QUOTE_VERSION_CONFLICT'});
  }
 },60000);
 it('denies missing unit, foreign profile, viewer, inactive membership, inactive plan and mass assignment',async()=>{
  const h=await quoteFixture();
  const {unitId:_unit,...without}=h.req;
  await expect(h.service.create(h.ctx,without)).rejects.toMatchObject({code:'COMMERCIAL_UNIT_REQUIRED'});
  await expect(h.service.create(h.ctx,{...h.req,unitId:'unconfigured'})).rejects.toMatchObject({code:'COMMERCIAL_UNIT_NOT_CONFIGURED'});
  await expect(h.service.create({...h.ctx,role:'VIEWER'},h.req)).rejects.toMatchObject({code:'COMMERCIAL_OPERATOR_REQUIRED'});
  await expect(h.service.create(h.ctx,{...h.req,unitBinding:{}} as typeof h.req)).rejects.toMatchObject({code:'QUOTE_FIELDS_INVALID'});
  await h.member.update({status:'INACTIVE'});
  await expect(h.service.create(h.ctx,h.req)).rejects.toMatchObject({code:'COMMERCIAL_MEMBERSHIP_REQUIRED'});
  await h.member.update({status:'ACTIVE'});
  await h.subs.upsert({...h.sub,status:'EXPIRED'});
  await expect(h.service.create(h.ctx,h.req)).rejects.toMatchObject({code:'COMMERCIAL_PLAN_FEATURE_REQUIRED'});
  expect((await h.db.collection('quotes').where('tenantId','==',h.t).get()).empty).toBe(true);
 },60000);
 it('serializes quote transitions and denies stale catalog/immutable snapshots',async()=>{
  const h=await quoteFixture(),q=(await h.service.create(h.ctx,h.req)).quote;
  const attempts=await Promise.allSettled([h.service.send(h.ctx,q.id),h.service.send(h.ctx,q.id)]);
  expect(attempts.filter(a=>a.status==='fulfilled')).toHaveLength(1);
  const sent=await h.quotes.findById(h.t,q.id);
  expect(sent?.version).toBe(2);
  await expect(h.quotes.update({...sent!,status:'ACCEPTED',totalMinor:1},h.ctx)).rejects.toMatchObject({code:'QUOTE_VERSION_CONFLICT'});
  const legacy={...q,id:'legacy-'+h.t};delete legacy.unitId;delete legacy.unitBinding;delete legacy.version;
  await h.db.collection('quotes').doc(legacy.id).create(legacy);
  await expect(h.service.send(h.ctx,legacy.id)).rejects.toMatchObject({code:'COMMERCIAL_LEGACY_QUOTE_READ_ONLY'});
 },60000);
 it('reserves one scoped PSP payment, verifies settlement/refund and persists immutable events, no real traffic',async()=>{
  const h=await quoteFixture(),q=(await h.service.create(h.ctx,h.req)).quote;
  await h.service.send(h.ctx,q.id);const accepted=await h.service.accept(h.ctx,q.id);
  let request:ProviderPaymentRequest|undefined,calls=0,status:ProviderPaymentResult['status']='CONFIRMED',wrong=false;
  const result=():ProviderPaymentResult=>({provider:'ASAAS',providerPaymentId:'synthetic-'+h.t,status,amountMinor:request!.amountMinor+(wrong?1:0),referenceId:h.t+':'+request!.referenceId});
  const provider={id:'ASAAS',createPix:async(r:ProviderPaymentRequest)=>{calls++;request=r;return result();},getPaymentStatus:async()=>result()} as unknown as PaymentProviderInterface;
  const payRepo=new FirestorePaymentRepository(),payment=new PaymentService(payRepo,new FirestorePaymentWebhookEventRepository(),
   h.quotes,provider,undefined,undefined,{forNewPayment:async()=>provider,forNewPaymentWithBinding:async()=>({provider,bindingHash:'a'.repeat(64)}),forRecordedPayment:async()=>provider},
   new FirestorePaymentCreationIntentRepository());
  const req={unitId:h.u,quoteId:q.id,method:'PIX' as const,idempotencyKey:'pay-one'};
  await expect(payment.create(h.ctx,{...req,unitId:'other'})).rejects.toMatchObject({code:'PAYMENT_SCOPED_QUOTE_REQUIRED'});
  await h.subs.upsert({...h.sub,planCode:'BASIC'});
  await expect(payment.create(h.ctx,req)).rejects.toMatchObject({code:'COMMERCIAL_PLAN_FEATURE_REQUIRED'});
  expect(calls).toBe(0);
  await h.activate();
  const results=await Promise.allSettled([payment.create(h.ctx,req),payment.create(h.ctx,{...req,idempotencyKey:'pay-two'})]);
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(calls).toBe(1);
  const winner=results.find(x=>x.status==='fulfilled')!;if(winner.status!=='fulfilled')throw Error('missing payment');
  const p=winner.value;
  expect(p).toMatchObject({tenantId:h.t,unitId:h.u,quoteVersion:accepted.version,version:1,status:'PENDING',amountMinor:5000,unitBinding:accepted.unitBinding});
  const events=h.db.collection('fiscalPaymentEvents').where('paymentId','==',p.id);
  expect((await events.get()).empty).toBe(true);
  wrong=true;await expect(payment.refresh(h.ctx,p.id)).rejects.toMatchObject({code:'PAYMENT_PROVIDER_RECONCILIATION_FAILED'});wrong=false;
  const paid=await payment.refresh(h.ctx,p.id);
  expect(paid).toMatchObject({version:2,status:'CONFIRMED',verificationSource:'PSP_GET'});
  expect((await events.get()).docs[0].data()).toMatchObject({unitId:h.u,quoteVersion:3,paymentVersion:2,verificationSource:'PSP_GET',amountMinor:5000});
  status='REFUNDED';const refunded=await payment.refresh(h.ctx,p.id);
  expect(refunded).toMatchObject({status:'REFUNDED',version:3,confirmedAt:paid.confirmedAt});
  expect((await events.get()).size).toBe(2);
  expect((await h.db.collection('payments').doc(p.id).collection('versions').get()).size).toBe(3);
  const horizontal=new HorizontalFinanceService(()=>new Date(Date.parse(refunded.updatedAt)+1000));
  const report=await horizontal.report(h.ctx,h.u,{period:'month'});
  expect(report).toMatchObject({totals:{pspReceiptsMinor:5000,manualReceiptsMinor:0,refundsMinor:5000,netReceiptsMinor:0},foodParity:'NOT_APPLICABLE'});
  const proof=(await events.get()).docs.find(d=>d.get('status')==='REFUNDED')!;
  const original=proof.data();await proof.ref.update({amountMinor:1});
  await expect(horizontal.report(h.ctx,h.u,{period:'month'})).rejects.toMatchObject({code:'HORIZONTAL_QUOTE_EVENT_INVALID'});
  await proof.ref.set(original);
  await expect(payRepo.update({...refunded,unitId:'other'},'REFUNDED')).rejects.toMatchObject({code:'PAYMENT_FINANCIAL_IDENTITY_CONFLICT'});
 },60000);
 it('keeps manual payment pending and does not attribute legacy accepted quotes',async()=>{
  const h=await quoteFixture(),q=(await h.service.create(h.ctx,h.req)).quote;
  await h.service.send(h.ctx,q.id);const accepted=await h.service.accept(h.ctx,q.id);
  const methodSettings=new PaymentMethodsService(new FirestorePaymentMethodsRepository());
  await methodSettings.update(h.ctx,{pixManualEnabled:false,cardOnDeliveryEnabled:false,cashOnDeliveryEnabled:true});
  const provider={} as PaymentProviderInterface;
  const payment=new PaymentService(new FirestorePaymentRepository(),new FirestorePaymentWebhookEventRepository(),
   h.quotes,provider,undefined,methodSettings,undefined,new FirestorePaymentCreationIntentRepository());
  const req={unitId:h.u,quoteId:q.id,method:'CASH_ON_DELIVERY' as const,idempotencyKey:'manual-one'};
  const p=await payment.create(h.ctx,req);
  expect(p).toMatchObject({unitId:h.u,provider:'OFFLINE',status:'PENDING',version:1});
  expect(await payment.create(h.ctx,req)).toEqual(p);
  expect((await h.db.collection('fiscalPaymentEvents').where('paymentId','==',p.id).get()).empty).toBe(true);
  const legacy={...accepted,id:'legacy-'+h.t};delete legacy.unitId;delete legacy.unitBinding;delete legacy.version;
  await h.db.collection('quotes').doc(legacy.id).create(legacy);
  await expect(payment.create(h.ctx,{...req,quoteId:legacy.id,idempotencyKey:'legacy'})).rejects.toMatchObject({code:'PAYMENT_SCOPED_QUOTE_REQUIRED'});
 },60000);

 it('FH-02 recovers an uncertain reserved charge using only PSP GET, preserves identity and refuses a second create',async()=>{
  const h=await quoteFixture(),q=(await h.service.create(h.ctx,h.req)).quote;
  await h.service.send(h.ctx,q.id);await h.service.accept(h.ctx,q.id);
  let creates=0,gets=0,wrong=true,providerState:ProviderPaymentResult['status']='CONFIRMED';
  const pid='recovery-'+h.t;
  const provider={id:'ASAAS',createPix:async(_r:ProviderPaymentRequest)=>{creates++;throw Error('simulated timeout after provider accepted');},
   getPaymentStatus:async(ref:string)=>{gets++;return {provider:'ASAAS',providerPaymentId:ref,status:providerState,
    amountMinor:wrong?1:5000,referenceId:h.t+':'+q.id} satisfies ProviderPaymentResult;}} as unknown as PaymentProviderInterface;
  const lookup=new FirestoreProviderIdentityLookup(),payRepo=new FirestorePaymentRepository();
  const payment=new PaymentService(payRepo,new FirestorePaymentWebhookEventRepository(),h.quotes,provider,undefined,undefined,
   {forNewPayment:async()=>provider,forNewPaymentWithBinding:async()=>({provider,bindingHash:'a'.repeat(64)}),forRecordedPayment:async()=>provider},
   new FirestorePaymentCreationIntentRepository(),lookup);
  const req={unitId:h.u,quoteId:q.id,method:'PIX' as const,idempotencyKey:'recover-one'};
  const id=key(h.t,req.idempotencyKey);
  await expect(payment.create(h.ctx,req)).rejects.toMatchObject({code:'PAYMENT_PROVIDER_ERROR'});
  await expect(payment.create(h.ctx,req)).rejects.toMatchObject({code:'PAYMENT_CREATION_UNCERTAIN'});
  expect(creates).toBe(1);
  const before=await readTenantFinanceReconciliation(h.ctx);
  expect(before.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'PAYMENT_RESERVATION_UNRESOLVED',unitId:h.u})]));
  await expect(payment.recoverScoped({...h.ctx,role:'STAFF'},h.u,id,pid)).rejects.toMatchObject({code:'PAYMENT_RECOVERY_AUTHORITY_REQUIRED'});
  await expect(payment.recoverScoped(h.ctx,'other',id,pid)).rejects.toMatchObject({code:'PAYMENT_RECOVERY_SCOPE_UNPROVEN'});
  expect(gets).toBe(0);
  await expect(payment.recoverScoped(h.ctx,h.u,id,pid)).rejects.toMatchObject({code:'PAYMENT_PROVIDER_RECONCILIATION_FAILED'});
  wrong=false;providerState='REFUNDED';
  await expect(payment.recoverScoped(h.ctx,h.u,id,pid)).rejects.toMatchObject({code:'PAYMENT_REFUND_ORIGIN_REQUIRED'});
  expect(await payRepo.findById(h.t,id)).toBeNull();
  providerState='CONFIRMED';
  const recovered=await payment.recoverScoped(h.ctx,h.u,id,pid);
  expect(recovered).toMatchObject({status:'CONFIRMED',version:2,unitId:h.u,verificationSource:'PSP_GET'});
  expect(await lookup.locate(h.t,'ASAAS',pid)).toMatchObject({domain:'QUOTE_PAYMENT',sourceId:id,unitId:h.u});
  expect(await payment.recoverScoped(h.ctx,h.u,id,pid)).toEqual(recovered);
  expect((await h.db.collection('fiscalPaymentEvents').where('paymentId','==',id).get()).size).toBe(1);
  expect(creates).toBe(1);
  const after=await readTenantFinanceReconciliation(h.ctx);
  expect(after.issues.some(i=>i.code==='PAYMENT_RESERVATION_UNRESOLVED')).toBe(false);
 },60000);
});

describe.skipIf(!enabled)('T13.7 CRM real authenticated HTTP and Firestore journey',()=>{
 it('creates and edits customer, lead and opportunity with sessions, rejects foreign references and stale revisions',async()=>{
  const a=await setup(),b=await setup(),owner='crm_owner_'+randomUUID(),admin='crm_admin_'+randomUUID(),staff='crm_staff_'+randomUUID();
  const ownerDoc=a.db.collection('users').doc('crm_member_'+randomUUID());
  await ownerDoc.create({authUserId:owner,tenantId:a.t,status:'ACTIVE',role:'OWNER'});
  await a.db.collection('users').doc('crm_member_'+randomUUID()).create({authUserId:admin,tenantId:a.t,status:'ACTIVE',role:'ADMIN'});
  await a.db.collection('users').doc('crm_member_'+randomUUID()).create({authUserId:staff,tenantId:b.t,status:'ACTIVE',role:'STAFF'});
  const foreignAdmin='crm_foreign_'+randomUUID();
  await a.db.collection('users').doc('crm_member_'+randomUUID()).create({authUserId:foreignAdmin,tenantId:b.t,status:'ACTIVE',role:'ADMIN'});
  const roles=['MANAGER','ATTENDANT','OPERATOR','STAFF','CASHIER','VIEWER','DELIVERY','UNKNOWN'] as const;
  const memberships=new Map<string,string>();
  for(const role of roles){const principal='crm_'+role+'_'+randomUUID();memberships.set(role,principal);await a.db.collection('users').doc('crm_member_'+randomUUID()).create({authUserId:principal,tenantId:a.t,status:'ACTIVE',role});}
  const sessions=new SessionService(randomUUID()+randomUUID()),auth=createAuthenticationMiddleware(sessions),tenant=createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository());
  const app=express();app.use(express.json());
  app.use('/api/customers',auth,tenant,createCustomersRouter());
  app.use('/api/leads',auth,tenant,createLeadsRouter());
  app.use('/api/dashboard',auth,tenant,createDashboardRouter());
  app.use('/api/sales',auth,tenant,createSalesRouter());app.use(errorHandler);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
   async function req(path:string,method='GET',data?:unknown,principal=owner,t=a.t){
    const response=await fetch(origin+'/api'+path,{method,headers:{'x-tenant-id':t,'x-role':'OWNER',...(principal?{cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:principal})}:{}),...(data===undefined?{}:{'content-type':'application/json'})},...(data===undefined?{}:{body:JSON.stringify(data)})});
    return {status:response.status,body:await response.json() as {ok:boolean;data:any;error?:{code:string}}};
   }
   expect((await req('/customers','GET',undefined,'')).status).toBe(401);
   expect((await req('/customers','GET',undefined,staff,a.t)).status).toBe(403);
   expect((await req('/customers','GET',undefined,staff,b.t)).body.data).toEqual([expect.objectContaining({tenantId:b.t})]);
   const created=await req('/customers','POST',{name:'Cliente CRM',phone:'5511990000000',email:'crm@example.test'});
   expect(created.status).toBe(201);const c=created.body.data;
   expect(c).toMatchObject({tenantId:a.t,name:'Cliente CRM',status:'ACTIVE'});
   expect((await req('/customers/'+c.id,'GET',undefined,staff,b.t)).status).toBe(404);
   expect((await req('/customers/'+c.id,'PATCH',{name:'Invasão'},staff,b.t)).status).toBe(403);
   expect((await req('/customers/'+c.id,'PATCH',{name:'Invasão',expectedUpdatedAt:c.updatedAt},foreignAdmin,b.t)).status).toBe(404);
   expect((await req('/customers/'+c.id,'PATCH',{name:'Sem revisão'})).status).toBe(400);
   expect((await req('/customers/'+c.id,'PATCH',{name:'Invasão',role:'OWNER',expectedUpdatedAt:c.updatedAt})).status).toBe(400);
   const changed=await req('/customers/'+c.id,'PATCH',{name:'Cliente revisado',email:null,expectedUpdatedAt:c.updatedAt},admin);
   expect(changed.status).toBe(200);expect(changed.body.data.name).toBe('Cliente revisado');expect(changed.body.data.email).toBeUndefined();
   expect((await req('/customers/'+c.id,'PATCH',{name:'Antigo',expectedUpdatedAt:c.updatedAt})).status).toBe(409);
   expect((await req('/leads','POST',{customerId:'customer-'+b.t})).status).toBe(404);
   const lead=await req('/leads','POST',{customerId:c.id,candidate:{interest:'Plano',budgetMinor:12345,nextAction:'Demonstração'}});
   expect(lead.status).toBe(201);const l=lead.body.data;
   expect(l).toMatchObject({tenantId:a.t,customerId:c.id,budgetMinor:12345,stage:'NOVO'});
   const duplicate=await req('/leads','POST',{customerId:c.id});
   expect(duplicate.body.data.id).toBe(l.id);
   const edited=await req('/leads/'+l.id,'PATCH',{stage:'QUALIFICADO',budgetMinor:null,expectedUpdatedAt:l.updatedAt},admin);
   expect(edited.status).toBe(200);expect(edited.body.data).toMatchObject({stage:'QUALIFICADO',interest:'Plano'});expect(edited.body.data.budgetMinor).toBeUndefined();
   expect((await req('/leads/'+l.id,'PATCH',{stage:'PERDIDO',expectedUpdatedAt:l.updatedAt})).status).toBe(409);
   const opp=await req('/leads/opportunities','POST',{leadId:l.id,title:'Proposta CRM',estimatedValueMinor:12345,nextAction:'Enviar',nextActionAt:'2026-12-01T14:00-03:00'});
   expect(opp.status).toBe(201);const o=opp.body.data;
   expect(o).toMatchObject({tenantId:a.t,customerId:c.id,leadId:l.id,stage:'QUALIFICADO',currency:'BRL',nextActionAt:'2026-12-01T17:00:00.000Z'});
   const moved=await req('/leads/opportunities/'+o.id,'PATCH',{stage:'PERDIDO',lostReason:'Sem orçamento',estimatedValueMinor:null,expectedUpdatedAt:o.updatedAt},admin);
   expect(moved.status).toBe(200);expect(moved.body.data).toMatchObject({stage:'PERDIDO',lostReason:'Sem orçamento',title:'Proposta CRM',nextAction:'Enviar'});expect(moved.body.data.estimatedValueMinor).toBeUndefined();
   expect((await req('/leads/opportunities/'+o.id,'PATCH',{stage:'FECHADO',expectedUpdatedAt:o.updatedAt})).status).toBe(409);
   expect((await req('/leads/opportunities/'+o.id,'GET',undefined,staff,b.t)).status).toBe(403);
   expect((await req('/leads/opportunities/'+o.id,'GET',undefined,foreignAdmin,b.t)).status).toBe(404);
   expect((await req('/leads/opportunities','POST',{leadId:l.id},staff,b.t)).status).toBe(403);
   expect((await req('/leads/opportunities','POST',{leadId:l.id},foreignAdmin,b.t)).status).toBe(404);
   expect((await req('/leads/opportunities/list','GET',undefined,staff,b.t)).status).toBe(403);
   expect((await req('/leads/opportunities/list','GET',undefined,foreignAdmin,b.t)).body.data).toEqual([]);
   expect((await req('/leads/opportunities/list')).body.data).toEqual([moved.body.data]);
   // Every approved role has a real same-tenant membership; attempts must
   // fail before repository lookup even when a forged OWNER header is present.
   const phone='5511990000001',foodId='evo_'+attendanceHash(a.t,'main',phone),otherId='evo_'+attendanceHash(a.t,'filial',phone);
   for(const [id,unit] of [[foodId,'main'],[otherId,'filial']]){
    await a.db.collection('customers').doc(id).create({id,tenantId:a.t,name:'Contato fixture',phone,email:'private@example.test',status:'ACTIVE',externalIdentities:[{source:'evolution',value:unit+':'+phone},{source:'private',value:'internal'}],createdAt:c.createdAt,updatedAt:c.updatedAt});
   }
   const expectedDirectory={id:c.id,tenantId:a.t,name:'Cliente revisado',status:'ACTIVE'};
   for(const role of roles){
    const actor=memberships.get(role)!;
    const allowed=['MANAGER','ATTENDANT','OPERATOR','STAFF','CASHIER'].includes(role);
    const directory=await req('/customers','GET',undefined,actor);
    expect(directory.status,role).toBe(allowed?200:403);
    const single=await req('/customers/'+c.id,'GET',undefined,actor);
    expect(single.status,role).toBe(allowed?200:403);
    if(allowed){
     expect(directory.body.data).toContainEqual(expectedDirectory);
     expect(single.body.data).toEqual(expectedDirectory);
     for(const row of directory.body.data)expect(Object.keys(row).sort()).toEqual(['id','name','status','tenantId']);
    }
    const food=await req('/customers?view=food&unitId=main','GET',undefined,actor);
    const foodAllowed=allowed&&role!=='CASHIER';
    expect(food.status,role).toBe(foodAllowed?200:403);
    if(foodAllowed)expect(food.body.data).toEqual([{id:foodId,tenantId:a.t,name:'Contato fixture',status:'ACTIVE',phone,externalIdentities:[{source:'evolution',value:'main:'+phone}]}]);
    for(const [path,method,data] of [
     ['/customers','POST',{name:'Forbidden'}],
     ['/customers/'+c.id,'PATCH',{name:'Forbidden',expectedUpdatedAt:changed.body.data.updatedAt}],
     ['/customers/'+c.id+'/memory','GET',undefined],
     ['/customers/'+c.id+'/memory','PATCH',{summary:'Forbidden',expectedUpdatedAt:null}],
     ['/leads','GET',undefined],['/leads','POST',{customerId:c.id}],['/leads/'+l.id,'GET',undefined],
     ['/leads/'+l.id,'PATCH',{stage:'FECHADO',expectedUpdatedAt:edited.body.data.updatedAt}],
     ['/leads/analyze/unknown','POST',{}],
     ['/leads/opportunities/list','GET',undefined],['/leads/opportunities','POST',{leadId:l.id}],
     ['/leads/opportunities/'+o.id,'GET',undefined],
     ['/leads/opportunities/'+o.id,'PATCH',{stage:'FECHADO',expectedUpdatedAt:moved.body.data.updatedAt}],
     ['/dashboard','GET',undefined],['/sales/decision','POST',{leadId:l.id}],
    ] as const){const result=await req(path,method,data,actor);expect(result.status,role+' '+method+' '+path).toBe(403);expect(result.body.error?.code).toBe('CRM_ROLE_DENIED');}
   }
   expect((await req('/customers?view=directory','GET',undefined,admin)).body.data).toContainEqual(expectedDirectory);
   expect((await req('/customers?view=full','GET',undefined,admin)).status).toBe(400);
   expect((await req('/customers/'+foodId+'?view=food&unitId=filial','GET',undefined,admin)).status).toBe(404);
   expect((await req('/leads/'+l.id,'PATCH',{stage:'FECHADO'})).status).toBe(400);
   expect((await req('/leads/opportunities/'+o.id,'PATCH',{stage:'FECHADO'})).status).toBe(400);
   expect((await req('/dashboard','GET',undefined,admin)).status).toBe(200);
   const memoryPath='/customers/'+c.id+'/memory';
   const blank=await req(memoryPath);
   expect(blank.body).toMatchObject({ok:true,revision:null});
   expect((await req(memoryPath,'PATCH',{summary:'Sem revisão'})).status).toBe(400);
   const memory=await req(memoryPath,'PATCH',{summary:'Memória legada fixture',expectedUpdatedAt:null});
   expect(memory.status).toBe(200);expect(memory.body.data.summary).toBe('Memória legada fixture');
   expect((await req(memoryPath,'PATCH',{summary:'Stale',expectedUpdatedAt:null})).status).toBe(409);
   const memory2=await req(memoryPath,'PATCH',{summary:'Revisada',expectedUpdatedAt:memory.body.data.updatedAt},admin);
   expect(memory2.status).toBe(200);
   expect((await req(memoryPath,'PATCH',{summary:'Stale',expectedUpdatedAt:memory.body.data.updatedAt})).status).toBe(409);
   expect((await req(memoryPath,'GET',undefined,admin)).body.data.summary).toBe('Revisada');
   expect((await a.db.collection('scopedCustomerMemories').where('tenantId','==',a.t).get()).empty).toBe(true);
   // A still-valid cookie is insufficient after a role change or revocation.
   await ownerDoc.update({role:'STAFF'});
   expect((await req('/customers')).body.data).toContainEqual(expectedDirectory);
   expect((await req('/leads')).status).toBe(403);
   expect((await req('/customers/'+c.id,'PATCH',{name:'Downgrade',expectedUpdatedAt:changed.body.data.updatedAt})).status).toBe(403);
   await ownerDoc.update({status:'INACTIVE'});
   expect((await req('/customers')).status).toBe(403);
   expect((await req('/leads/'+l.id,'PATCH',{stage:'FECHADO'})).status).toBe(403);
   expect((await a.db.collection('opportunities').doc(o.id).get()).data()).toEqual(moved.body.data);
   expect((await a.db.collection('customers').doc(c.id).get()).get('name')).toBe('Cliente revisado');
   expect((await a.db.collection('leads').doc(l.id).get()).get('stage')).toBe('QUALIFICADO');
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
 },60000);
});

describe.skipIf(!enabled)('T13.5 NFCore isolated fiscal journal and HTTP transport',()=>{
 it('persists exact source and readiness, rejects foreign scope and stale/refunded source after network round trip',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),scope={tenantId:'nfcore_'+randomUUID().replaceAll('-',''),unitId:'main'};
  const {order,payment}=fiscalFood(scope.tenantId,scope.unitId,'order-'+randomUUID());
  await db.collection('orders').doc(order.id).create(order);
  const p=db.collection('orderPayments').doc(payment.id);await p.create(payment);
  const selector:FiscalSourceSelector={...scope,domain:'FOOD_ORDER',recordId:payment.id};
  const journal=new FirestoreNFCoreJournal(db);
  let refund=false;
  const fixture=await nfcoreFixture(async c=>{
   if(refund)await p.update({status:'REFUNDED',version:payment.version+1});
   return capabilityReply(c);
  });
  try{
   const bridge=new NFCoreBridge({origin:fixture.origin,scope,credentialId:'fixture-nfcore',secret:'s'.repeat(40)});
   const service=new NFCoreReadinessService(journal,bridge);
   const result=await service.inspect(selector,fiscalJurisdiction);
   expect(result).toMatchObject({tenantId:scope.tenantId,unitId:scope.unitId,automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,receipt:{readiness:'HOMOLOGATION_READY'}});
   expect((await db.collection('nfcoreCapabilityObservations').doc(result.id).get()).data()).toEqual(result);
   expect((await journal.capture(selector)).id).toBe(result.sourceSnapshotId);
   expect((await db.collection('nfcoreSourceSnapshots').doc(result.sourceSnapshotId).get()).get('amountMinor')).toBe(5000);
   await expect(journal.capture({...selector,unitId:'other'})).rejects.toMatchObject({code:'NFCORE_SOURCE_SCOPE_DENIED'});
   refund=true;
   await expect(service.inspect(selector,fiscalJurisdiction)).rejects.toMatchObject({code:'NFCORE_SOURCE_INVALID'});
   expect((await db.collection('nfcoreCapabilityObservations').where('tenantId','==',scope.tenantId).get()).size).toBe(1);
   expect((await p.get()).get('status')).toBe('REFUNDED');
   expect(fixture.calls).toHaveLength(2);
  }finally{await fixture.close();}
 },60000);
 it('reserves an attempt before HTTP, never reissues an uncertain mutation, reconciles the same synthetic prepared reference and persists acknowledgement',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),scope={tenantId:'nfcore_'+randomUUID().replaceAll('-',''),unitId:'main'};
  const {order,payment}=fiscalFood(scope.tenantId,scope.unitId,'order-'+randomUUID());
  await db.collection('orders').doc(order.id).create(order);
  await db.collection('orderPayments').doc(payment.id).create(payment);
  const selector:FiscalSourceSelector={...scope,domain:'FOOD_ORDER',recordId:payment.id};
  const fixture=await nfcoreFixture(c=>c.path==='/v1/capabilities/query'?capabilityReply(c):c.path==='/v1/issuances'?{status:202,disconnect:true}:preparedReply(c));
  try{
   const bridge=new NFCoreBridge({origin:fixture.origin,scope,credentialId:'fixture-nfcore',secret:'s'.repeat(40),syntheticMutationTest:true});
   const service=new NFCoreSyntheticAttemptService(new FirestoreNFCoreJournal(db),new FirestoreSyntheticAttemptJournal(db),bridge);
   await expect(service.reconcile(selector,fiscalJurisdiction,'fixture-doc')).rejects.toMatchObject({code:'NFCORE_PREPARED_BINDING_CONFLICT'});
   await expect(service.issue(selector,fiscalJurisdiction,'fixture-doc')).rejects.toMatchObject({code:'NFCORE_REMOTE_UNCONFIRMED'});
   const pending=await service.issue(selector,fiscalJurisdiction,'fixture-doc');
   expect(pending).toMatchObject({phase:'ISSUE_UNCERTAIN',synthetic:true,externalFiscalDocumentId:null,automaticIssuanceAuthorized:false});
   expect(fixture.calls.filter(c=>c.path==='/v1/issuances')).toHaveLength(1);
   await expect(service.issue(selector,fiscalJurisdiction,'other-doc')).rejects.toMatchObject({code:'NFCORE_PREPARED_BINDING_CONFLICT'});
   await expect(service.reconcile(selector,fiscalJurisdiction,'other-doc')).rejects.toMatchObject({code:'NFCORE_PREPARED_BINDING_CONFLICT'});
   const result=await service.reconcile(selector,fiscalJurisdiction,'fixture-doc');
   expect(result).toMatchObject({phase:'TEST_AUTHORIZED',externalFiscalDocumentId:null,automaticIssuanceAuthorized:false,lastReceipt:{documentId:'fixture-doc',status:'authorized'}});
   expect((await db.collection('nfcoreSyntheticAttempts').doc(result.id).get()).data()).toEqual(result);
   expect(await service.issue(selector,fiscalJurisdiction,'fixture-doc')).toEqual(result);
   expect(await service.reconcile(selector,fiscalJurisdiction,'fixture-doc')).toEqual(result);
   expect(fixture.calls.filter(c=>c.path==='/v1/reconciliations')).toHaveLength(1);
   expect(fixture.calls.filter(c=>c.path==='/v1/issuances')).toHaveLength(1);
   expect(fixture.calls.find(c=>c.path==='/v1/issuances')?.headers['idempotency-key']).toBe(result.issueKey);
   expect((await db.collection('orderPayments').doc(payment.id).get()).data()).toEqual(payment);
  }finally{await fixture.close();}
 },60000);
});

describe.skipIf(!enabled)('T13.5 source-bound NFCore preparation journal',()=>{
 it('reserves before HTTP, retries only identical uncertain preparation and stores the non-issued reference',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),scope={tenantId:'nfcore_'+randomUUID().replaceAll('-',''),unitId:'main'};
  const {order,payment}=fiscalFood(scope.tenantId,scope.unitId,'order-'+randomUUID());
  await db.collection('orders').doc(order.id).create(order);
  await db.collection('orderPayments').doc(payment.id).create(payment);
  const selector:FiscalSourceSelector={...scope,domain:'FOOD_ORDER',recordId:payment.id};
  const journal=new FirestoreNFCoreJournal(db),source=await journal.capture(selector);
  const review:ReviewedSaleFacts={sourceSnapshotId:source.id,sourceFingerprint:source.sourceFingerprint,documentKind:'nfce',stateCode:'SP',municipalityIbgeCode:'3509205',policySha256:'c'.repeat(64),issuedAt:'2026-11-30T12:00:00.000Z',recipient:null,
   lineMappings:order.lines.map(l=>({sourceItemId:l.catalogItemId,fiscalProductId:'fiscal-product',discountMinor:0,freightMinor:0}))};
  let first=true;
  const fixture=await nfcoreFixture(async c=>{
   const pending=await db.collection('nfcoreSalePreparations').where('tenantId','==',scope.tenantId).get();
   expect(pending.size).toBe(1);expect(pending.docs[0].get('phase')).toBe('SENDING');
   if(first){first=false;return {status:200,disconnect:true};}
   return {status:200,body:{contract_version:SALES_PREPARATION_CONTRACT,source:c.body.source,document_kind:c.body.document_kind,document_id:'native-sale-'+'d'.repeat(40),status:'ready_to_transmit',replay:true,environment:'homologation',transmitted:false}};
  });
  try{
   const bridge=new NFCoreBridge({origin:fixture.origin,scope,credentialId:'fixture-sales',secret:'s'.repeat(40),salesPreparationEnabled:true});
   const service=new NFCoreSalePreparationService(journal,bridge);
   await expect(service.prepare(selector,review)).rejects.toMatchObject({code:'NFCORE_REMOTE_UNCONFIRMED'});
   const uncertain=(await db.collection('nfcoreSalePreparations').where('tenantId','==',scope.tenantId).get()).docs[0];
   expect(uncertain.get('phase')).toBe('UNCONFIRMED');expect(uncertain.get('receipt')).toBeNull();
   await expect(service.prepare(selector,{...review,policySha256:'e'.repeat(64)})).rejects.toMatchObject({code:'NFCORE_SALE_PREPARATION_CONFLICT'});
   const result=await service.prepare(selector,review);
   expect(result).toMatchObject({phase:'PREPARED',automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,receipt:{preparedDocumentId:'native-sale-'+'d'.repeat(40),transmitted:false}});
   expect(await service.prepare(selector,review)).toEqual(result);
   expect(fixture.calls).toHaveLength(2);
   expect(fixture.calls[0].headers['idempotency-key']).toBe(fixture.calls[1].headers['idempotency-key']);
   expect(fixture.calls[0].body).toEqual(fixture.calls[1].body);
   expect((await uncertain.ref.get()).data()).toEqual(result);
   expect((await db.collection('orderPayments').doc(payment.id).get()).data()).toEqual(payment);
  }finally{await fixture.close();}
 },60000);
 it('persists an exact remote acknowledgement as review-required if source changed during HTTP',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),scope={tenantId:'nfcore_'+randomUUID().replaceAll('-',''),unitId:'main'};
  const {order,payment}=fiscalFood(scope.tenantId,scope.unitId,'order-'+randomUUID());
  await db.collection('orders').doc(order.id).create(order);
  const payRef=db.collection('orderPayments').doc(payment.id);await payRef.create(payment);
  const selector:FiscalSourceSelector={...scope,domain:'FOOD_ORDER',recordId:payment.id};
  const journal=new FirestoreNFCoreJournal(db),source=await journal.capture(selector);
  const review:ReviewedSaleFacts={sourceSnapshotId:source.id,sourceFingerprint:source.sourceFingerprint,documentKind:'nfce',stateCode:'SP',municipalityIbgeCode:'3509205',policySha256:'c'.repeat(64),issuedAt:'2026-11-30T12:00:00.000Z',recipient:null,
   lineMappings:order.lines.map(l=>({sourceItemId:l.catalogItemId,fiscalProductId:'fiscal-product',discountMinor:0,freightMinor:0}))};
  const fixture=await nfcoreFixture(async c=>{
   await payRef.update({status:'REFUNDED',version:payment.version+1});
   return {status:200,body:{contract_version:SALES_PREPARATION_CONTRACT,source:c.body.source,document_kind:c.body.document_kind,document_id:'native-sale-'+'f'.repeat(40),status:'ready_to_transmit',replay:false,environment:'homologation',transmitted:false}};
  });
  try{
   const service=new NFCoreSalePreparationService(journal,new NFCoreBridge({origin:fixture.origin,scope,credentialId:'fixture-sales',secret:'s'.repeat(40),salesPreparationEnabled:true}));
   const result=await service.prepare(selector,review);
   expect(result).toMatchObject({phase:'SOURCE_CHANGED_REVIEW',automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,receipt:{preparedDocumentId:'native-sale-'+'f'.repeat(40)}});
   expect((await db.collection('nfcoreSalePreparations').doc(result.id).get()).data()).toEqual(result);
   await expect(service.prepare(selector,review)).rejects.toMatchObject({code:'NFCORE_SOURCE_INVALID'});
   expect(fixture.calls).toHaveLength(1);
  }finally{await fixture.close();}
 },60000);
});
