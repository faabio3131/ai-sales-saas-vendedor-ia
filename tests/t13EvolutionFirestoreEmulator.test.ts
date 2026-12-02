import {describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreEvolutionStore,EvolutionPairingService} from '../src/channels/evolutionPairing';
import {FirestoreEvolutionProvisioning,EVOLUTION_PROVISIONING_COLLECTION} from '../src/channels/evolutionProvisioning';
import {FirestoreEvolutionAttendanceStore,recoverEvolutionOnly} from '../src/channels/evolutionAttendanceStore';
import {attendanceHash,attendanceIds,type AttendanceJob,type AttendanceAuthorization} from '../src/channels/evolutionAttendance';
import {evolutionInstance,EvolutionV2Client} from '../src/channels/evolutionClient';
import {channelDocId,FirestoreWhatsAppConnectionStore,type WhatsAppConnection} from '../src/channels/whatsappConnections';
import type {BusinessProfileRevision} from '../src/business/model';
import {FirestoreConversationRepository} from '../src/conversations/firestoreRepository';
import {FirestoreOrderRepository} from '../src/orders/firestoreRepository';
import type {Order} from '../src/orders/model';
import {takeEvolutionConversation} from '../src/channels/evolutionHandoff';
import {FirestoreEvolutionContextReader} from '../src/channels/evolutionContext';
import {verifyEvolutionMemoryReference} from '../src/channels/evolutionMemoryEvidence';
import {verifyEvolutionCommercialConfirmation,evolutionCommercialRiskSignals} from '../src/governance/evolutionTrust';
import {FirestoreScopedMemoryRepository} from '../src/business/firestoreRepository';
import type {ScopedCustomerMemory} from '../src/business/memoryModel';
import {EvolutionCoreDraftAuthority} from '../src/governance/evolutionCoreDraft';
import {foodOrderPreview} from '../src/channels/evolutionFoodOrderPreview';
import {receiptId} from '../src/governance/validation';
import {FirestoreOrderPaymentRepository} from '../src/orderPayments/firestoreRepository';
import {OrderPaymentService} from '../src/orderPayments/service';
import {InMemoryMerchantProviderConnectionRepository,type MerchantProviderConnection} from '../src/payments/connections';
import {TenantPaymentProviderResolver} from '../src/payments/resolver';
import {PaymentMethodsService,FirestorePaymentMethodsRepository} from '../src/payments/methods';
import {fixturePaymentProvider} from './helpers/corePaymentProvider';
import {FirestoreRecoveryActionRepository} from '../src/recovery/firestoreRepository';
import {buildRecoveryAction} from '../src/recovery/service';
import type {RecoveryCandidate} from '../src/recovery/model';
import {CustomerService} from '../src/customers/service';
import {FirestoreCustomerRepository,FirestoreCustomerMemoryRepository} from '../src/customers/firestoreRepository';
import {LeadService} from '../src/leads/service';
import {FirestoreLeadRepository,FirestoreOpportunityRepository} from '../src/leads/firestoreRepository';
import * as currentPlanCatalog from '../src/plans/catalog';
import {T12_CATALOG_V1_REFERENCE} from '../src/plans/versionedCatalog';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('EVOLUTION_EMULATOR_UNSAFE');
// Drain all contenders on failure, preserving every terminal rejection.
async function settleConcurrent<T>(phase:string,operations:Promise<T>[]):Promise<T[]>{
 const settled=await Promise.allSettled(operations);
 console.log('FIRESTORE_CONCURRENCY '+JSON.stringify({phase,results:settled.map(r=>r.status==='fulfilled'?{status:r.status}:{status:r.status,code:r.reason?.code??'UNKNOWN',message:String(r.reason?.message??'').slice(0,240)})}));
 const failures=settled.filter((r):r is PromiseRejectedResult=>r.status==='rejected');
 if(failures.length)throw new AggregateError(failures.map(r=>r.reason),'FIRESTORE_CONCURRENT_PHASE_FAILED:'+phase);
 return settled.map(r=>(r as PromiseFulfilledResult<T>).value);
}
describe.skipIf(!enabled)('Evolution real Firestore atomic inbound, CRM and outbound reservation',()=>{
 it('persists CRM optional fields, rejects stale snapshots and deduplicates concurrent commercial writes',async()=>{
  const database=getFirestore(ensureFirebaseAdminApp()),tenantId='crm_'+randomUUID().replace(/-/g,''),ctx={tenantId,requestId:'fixture',userId:'owner',role:'OWNER'};
  const customers=new FirestoreCustomerRepository(),leads=new FirestoreLeadRepository(),opps=new FirestoreOpportunityRepository();
  const customerService=new CustomerService(customers,new FirestoreCustomerMemoryRepository());
  const leadService=new LeadService(leads,opps,customers,new FirestoreConversationRepository());
  const base=await customerService.create(ctx,{name:'Fixture'});
  expect((await database.collection('customers').doc(base.id).get()).data()).not.toHaveProperty('phone');
  const identities=[{source:'fixture',value:'shared'}];
  const contenders=await Promise.allSettled([customerService.create(ctx,{name:'One',externalIdentities:identities}),customerService.create(ctx,{name:'Two',externalIdentities:identities})]);
  expect(contenders.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const rejected=contenders.find(x=>x.status==='rejected');if(!rejected||rejected.status!=='rejected')throw Error('missing duplicate identity rejection');
  expect(rejected.reason).toMatchObject({code:'CUSTOMER_IDENTITY_ALREADY_EXISTS'});
  expect((await customers.listByTenant(tenantId)).length).toBe(2);
  const versions=await settleConcurrent('crm-active-lead',[leadService.createLead(ctx,{customerId:base.id}),leadService.createLead(ctx,{customerId:base.id})]);
  expect(versions[0].id).toBe(versions[1].id);expect(await leads.listByTenant(tenantId)).toHaveLength(1);
  const original=versions[0],fresh=await leadService.updateLead(ctx,original.id,{stage:'QUALIFICADO',interest:'Fixture interest',expectedUpdatedAt:original.updatedAt});
  await expect(leads.update({...original,stage:'PERDIDO'},original)).rejects.toMatchObject({code:'CRM_CONCURRENT_STATE_CHANGED'});
  expect((await leads.findById(tenantId,original.id))?.stage).toBe('QUALIFICADO');
  const opportunity=await leadService.createOpportunity(ctx,{leadId:fresh.id});
  expect((await database.collection('opportunities').doc(opportunity.id).get()).data()).not.toHaveProperty('estimatedValueMinor');
  const moved=await leadService.updateOpportunity(ctx,opportunity.id,{stage:'PROPOSTA',expectedUpdatedAt:opportunity.updatedAt});
  await expect(opps.update({...opportunity,stage:'PERDIDO'},opportunity)).rejects.toMatchObject({code:'CRM_CONCURRENT_STATE_CHANGED'});
  expect((await opps.findById(tenantId,moved.id))?.stage).toBe('PROPOSTA');
  const contact=await customerService.update(ctx,base.id,{email:'fixture@example.test',expectedUpdatedAt:base.updatedAt});
  await expect(customers.update({...base,name:'stale'},base)).rejects.toMatchObject({code:'CRM_CONCURRENT_STATE_CHANGED'});
  await customerService.update(ctx,base.id,{email:null,expectedUpdatedAt:contact.updatedAt});
  expect((await database.collection('customers').doc(base.id).get()).data()).not.toHaveProperty('email');
  expect(await customers.findById('foreign_'+tenantId,base.id)).toBeNull();
  expect(await opps.findById('foreign_'+tenantId,moved.id)).toBeNull();
 },90000);
 it('prepares a scoped recovery once across competing workers, verifies consent and never creates outbound work',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'recover_'+randomUUID().replace(/-/g,''),unitId:'main'},key=channelDocId(s.tenantId,s.unitId);
  const env={NODE_ENV:'test',EVOLUTION_CORE_AUTONOMY_ENABLED:'true',EVOLUTION_PAIRING_ENABLED:'true',EVOLUTION_INBOUND_ENABLED:'true',EVOLUTION_ATTENDANCE_ENABLED:'true',ATENDEVENDE_PILOT_LIVE_ENABLED:'true',ATENDEVENDE_PILOT_GO_LIVE_APPROVED:'true'};
  const authority=EvolutionCoreDraftAuthority.forEmulator(env),inbound=new FirestoreEvolutionStore(),worker=new FirestoreEvolutionAttendanceStore(db,authority);
  const owner='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=owner==='5511999999999'?'5511888888888':'5511999999999';
  await inbound.acquire(s,'recovery-connect',true,'connect');await inbound.finish(s,'recovery-connect','CONNECTED',owner);
  const startedAt=(await inbound.get(s))!.sessionStartedAt!,at=new Date().toISOString();
  const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'OTHER',capabilities:[],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
  const business=db.collection('businessProfiles').doc(key),caps=db.collection('unitCapabilityAssignments').doc(key);
  await Promise.all([business.create({...s,latestVersion:1}),business.collection('versions').doc('1').create(profile),caps.create({...s,latestVersion:1}),
   caps.collection('versions').doc('1').create({...s,schemaVersion:1,version:1,templateId:'GENERAL_STD',templateVersion:1,vertical:'OTHER',state:'ENABLED_INTERNAL',enabledCapabilities:['CORE_CUSTOMERS','CORE_KNOWLEDGE','CORE_AI_ASSIST'],pendingCapabilities:[],operationMode:'NATIVE_OPERATIONS',profileVersion:1,createdAt:at,createdBy:'owner',reason:'fixture'}),
   db.collection('subscriptions').doc(s.tenantId).create({id:s.tenantId,tenantId:s.tenantId,status:'ACTIVE',planCode:'PREMIUM',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z'}),
   db.collection('governanceUnitPolicies').doc(key).create({...s,version:1,mode:'AUTONOMOUS_GOVERNED',allowedTools:['RECOVERY_PREPARE'],maxOrderMinor:0,maxPaymentMinor:0,updatedAt:at,updatedBy:'owner'})]);
  const event=async(text:string,label:string)=>{
   const e={externalMessageId:label+'_'+randomUUID(),sender,text,occurredAt:new Date(Math.max(Date.now(),Math.floor(Date.parse(startedAt)/1000)*1000+1000)).toISOString()};
   await inbound.persist(s,e.externalMessageId,e);
   const j=(await db.collection('evolutionInboundInbox').doc(attendanceIds(s,e).id).get()).data() as AttendanceJob;
   expect(await worker.claim(j,'claim_'+randomUUID(),Date.now()+2000)).toBeNull();return j;
  };
  const serviceConsent=await event('AUTORIZO ATENDIMENTO WHATSAPP','service');
  const leadId=randomUUID(),opportunityId=randomUUID();
  await Promise.all([db.collection('leads').doc(leadId).create({id:leadId,tenantId:s.tenantId,customerId:serviceConsent.customerId,conversationId:serviceConsent.conversationId,stage:'RECUPERACAO',createdAt:at,updatedAt:at}),
   db.collection('opportunities').doc(opportunityId).create({id:opportunityId,tenantId:s.tenantId,customerId:serviceConsent.customerId,leadId,stage:'PERDIDO',currency:'BRL',createdAt:at,updatedAt:at})]);
  expect(await authority.prepareRecovery(db,opportunityId,Date.now()+2000)).toBe('SKIPPED');
  const optin=await event('AUTORIZO RECEBER OFERTAS','offers');
  const run=()=>authority.prepareRecovery(db,opportunityId,Date.now()+3000);
  const outcomes=await settleConcurrent('core-recovery-prepare-race',[run(),run()]);
  expect(outcomes.sort()).toEqual(['PREPARED','SKIPPED']);
  const candidates=await db.collection('recoveryCandidates').where('tenantId','==',s.tenantId).get(),actions=await db.collection('recoveryActions').where('tenantId','==',s.tenantId).get();
  expect(candidates.size).toBe(1);expect(actions.size).toBe(1);
  expect(candidates.docs[0].data()).toMatchObject({status:'ACTION_PREPARED',opportunityId});
  expect(actions.docs[0].data()).toMatchObject({status:'APPROVAL_REQUIRED',requiresHumanApproval:true,candidateId:candidates.docs[0].id});
  const receipts=await db.collection('governanceToolReceipts').where('tenantId','==',s.tenantId).get();
  expect(receipts.size).toBe(1);expect(receipts.docs[0].data()).toMatchObject({...s,tool:'RECOVERY_PREPARE',actorKind:'SERVICE',status:'COMPLETED',sourceEventId:optin.id,result:{outboundSent:false}});
  const existing=candidates.docs[0].data() as RecoveryCandidate;
  expect(await new FirestoreRecoveryActionRepository().prepareAtomic(existing,buildRecoveryAction(existing,randomUUID(),'fixture',true,at))).toMatchObject({id:actions.docs[0].id});
  await event('CANCELAR OFERTAS','revoke');
  const anotherId=randomUUID();await db.collection('opportunities').doc(anotherId).create({id:anotherId,tenantId:s.tenantId,customerId:optin.customerId,leadId,stage:'RECUPERACAO',currency:'BRL',createdAt:at,updatedAt:at});
  expect(await authority.prepareRecovery(db,anotherId,Date.now()+3000)).toBe('SKIPPED');
  for(const collection of ['evolutionAttendanceOutbox','orderPayments','productionOperations'])expect((await db.collection(collection).where('tenantId','==',s.tenantId).get()).empty).toBe(true);
  expect((await db.collection('recoveryActions').where('tenantId','==',s.tenantId).get()).size).toBe(1);
 },90000);
 it('atomically queues one owner request, preserves Meta exclusion and settles one worker without secrets',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),queue=new FirestoreEvolutionProvisioning(db);
  const s={tenantId:'provision_'+randomUUID().replace(/-/g,''),unitId:'main'},key=channelDocId(s.tenantId,s.unitId);
  const userId='owner_'+randomUUID(),phone='5511'+String(Math.floor(100000000+Math.random()*899999999));
  const req=db.collection(EVOLUTION_PROVISIONING_COLLECTION).doc(key),binding=db.collection('merchantEvolutionConnections').doc(key);
  await db.collection('users').doc(userId).create({tenantId:s.tenantId,role:'OWNER',status:'ACTIVE'});
  expect(await queue.status(s)).toBe('REQUIRED');
  await expect(queue.request({...s,tenantId:'foreign'},userId,phone)).rejects.toMatchObject({code:'EVOLUTION_OWNER_REQUIRED'});
  const results=await settleConcurrent('self-service-create',[queue.request(s,userId,phone),queue.request(s,userId,phone)]);
  expect(results).toEqual(['PENDING','PENDING']);
  expect((await req.get()).data()).toMatchObject({...s,userId,status:'PENDING',expectedOwnerPhone:phone});
  expect((await binding.get()).get('status')).toBe('UNKNOWN');
  await expect(new FirestoreEvolutionStore().acquire(s,'not-ready',true,'connect')).rejects.toMatchObject({code:'EVOLUTION_PROVISION_RECONCILIATION_REQUIRED'});
  await expect(queue.request(s,userId,'5511888888888')).rejects.toMatchObject({code:'EVOLUTION_PROVISION_PHONE_CONFLICT'});
  const now=new Date().toISOString();
  await expect(new FirestoreWhatsAppConnectionStore().write({...s,status:'ACTIVE',phoneNumberId:String(Date.now())+'92',wabaId:'123456789',version:1,createdAt:now,updatedAt:now},0)).rejects.toMatchObject({code:'CHANNEL_EVOLUTION_ACTIVE_CONFLICT'});
  const ensure=vi.fn(async()=>{}),authorize=vi.fn(async()=>{});
  await settleConcurrent('self-service-worker',[queue.runOnce({ensure},authorize),queue.runOnce({ensure},authorize)]);
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(await queue.status(s)).toBe('READY');
  expect((await binding.get()).get('status')).toBe('DISCONNECTED');
  expect((await req.get()).get('apiKey')).toBeUndefined();
  expect((await req.get()).get('webhookToken')).toBeUndefined();
  expect((await db.collection('evolutionPhoneReservations').doc(attendanceHash(phone)).get()).exists).toBe(false);
  expect(await queue.request(s,userId,phone)).toBe('READY');
  const deny=await fetch('http://127.0.0.1:8089/v1/projects/demo-atendevende-t10/databases/(default)/documents/'+EVOLUTION_PROVISIONING_COLLECTION+'/'+key);
  expect(deny.status).toBe(403);
 },60000);
 it('recovers only fenced pre-write and readback-verified interruptions; blocks ambiguous and legacy leases',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),queue=new FirestoreEvolutionProvisioning(db);
  const stamp=randomUUID().replace(/-/g,''),basePhone=100000000+Math.floor(Math.random()*899999900);
  const cases=['AUTHORIZING','REMOTE_STARTED','REMOTE_VERIFIED','legacy','exhausted'] as const;
  const scopes=await Promise.all(cases.map(async (checkpoint,i)=>{
   const s={tenantId:'recovery_'+stamp+'_'+i,unitId:'main'},userId='owner_'+stamp+'_'+i;
   const ref=db.collection(EVOLUTION_PROVISIONING_COLLECTION).doc(channelDocId(s.tenantId,s.unitId));
   await db.collection('users').doc(userId).create({tenantId:s.tenantId,role:'OWNER',status:'ACTIVE'});
   await queue.request(s,userId,'5511'+String(basePhone+i));
   // Simulate interruption using a historical snapshot; never real resources.
   const pending=(await ref.get()).data()!;
   if(checkpoint==='legacy'){
    const {checkpoint:_checkpoint,attempts:_attempts,...legacy}=pending;
    await ref.set({...legacy,status:'PROCESSING',leaseId:'expired',leaseUntil:Date.now()-1});
   }else{
    await ref.update({status:'PROCESSING',checkpoint:checkpoint==='exhausted'?'AUTHORIZING':checkpoint,attempts:checkpoint==='exhausted'?3:1,leaseId:'expired',leaseUntil:Date.now()-1});
   }
   return {s,ref};
  }));
  const ensure=vi.fn(async(_job:import('../src/channels/evolutionProvisioning').ProvisionRequest)=>{});
  const verify=vi.fn(async(_job:import('../src/channels/evolutionProvisioning').ProvisionRequest)=>{});
  expect(await queue.status(scopes[0].s)).toBe('PENDING');
  expect(await queue.status(scopes[1].s)).toBe('BLOCKED');
  expect(await queue.status(scopes[2].s)).toBe('PENDING');
  await queue.runOnce({ensure,verify},async()=>{});
  expect(ensure).toHaveBeenCalledTimes(1);expect(ensure.mock.calls[0][0].tenantId).toBe(scopes[0].s.tenantId);
  expect(verify).toHaveBeenCalledTimes(1);expect(verify.mock.calls[0][0].tenantId).toBe(scopes[2].s.tenantId);
  for(const i of [0,2]){expect(await queue.status(scopes[i].s)).toBe('READY');expect((await scopes[i].ref.get()).get('checkpoint')).toBe('REMOTE_VERIFIED');}
  for(const i of [1,3,4]){
   expect((await scopes[i].ref.get()).get('status')).toBe('BLOCKED');
   const binding=db.collection('merchantEvolutionConnections').doc(channelDocId(scopes[i].s.tenantId,scopes[i].s.unitId));
   expect((await binding.get()).get('status')).toBe('UNKNOWN');
  }
  await queue.runOnce({ensure,verify},async()=>{});
  expect(ensure).toHaveBeenCalledTimes(1);expect(verify).toHaveBeenCalledTimes(1);
 },60000);
 it('fences a delayed authorizer after its lease is reclaimed, without duplicate remote effects',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),queue=new FirestoreEvolutionProvisioning(db);
  const stamp=randomUUID().replace(/-/g,''),s={tenantId:'stale_'+stamp,unitId:'main'},userId='owner_'+stamp;
  const ref=db.collection(EVOLUTION_PROVISIONING_COLLECTION).doc(channelDocId(s.tenantId,s.unitId));
  await db.collection('users').doc(userId).create({tenantId:s.tenantId,role:'OWNER',status:'ACTIVE'});
  await queue.request(s,userId,'5511'+String(Math.floor(100000000+Math.random()*899999999)));
  let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{entered=r;});
  const oldEnsure=vi.fn(async()=>{}),newEnsure=vi.fn(async()=>{});
  const old=queue.runOnce({ensure:oldEnsure},async()=>{entered();await gate;});
  try{
   await started;
   expect((await ref.get()).get('checkpoint')).toBe('AUTHORIZING');
   await ref.update({leaseUntil:Date.now()-1});
   await queue.runOnce({ensure:newEnsure},async()=>{});
   expect(newEnsure).toHaveBeenCalledTimes(1);
   expect(await queue.status(s)).toBe('READY');
  }finally{release();await old;}
  expect(oldEnsure).not.toHaveBeenCalled();
  expect(await queue.status(s)).toBe('READY');
 },60000);
 it('persists one conversation and message under concurrent duplicate webhook delivery, reserves one send',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp());
  const t='evo_test_'+randomUUID().replace(/-/g,'').slice(0,16),u='main';
  const s={tenantId:t,unitId:u},key=channelDocId(t,u);let now=Date.now();const at=new Date(now).toISOString();
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999));
  const b=db.collection('merchantEvolutionConnections').doc(key);
  await b.create({...s,instanceName:evolutionInstance(t,u),ownerPhone,status:'CONNECTED',leaseId:'',leaseUntil:0,updatedAt:at});
  await db.collection('evolutionPhoneReservations').doc(attendanceHash(ownerPhone)).create({...s,instanceName:evolutionInstance(t,u),ownerPhone});
  const event={externalMessageId:'fixture_1',sender:'5511999999999',text:'Olá',occurredAt:at};
  if(ownerPhone===event.sender)throw Error('fixture collision');
  const inbound=new FirestoreEvolutionStore(),store=new FirestoreEvolutionAttendanceStore(db);
  const created=await settleConcurrent('duplicate-inbound',Array.from({length:3},()=>inbound.persist(s,event.externalMessageId,event)));
  expect(created.filter(Boolean)).toHaveLength(1);
  const ids=attendanceIds(s,event);
  const row=db.collection('evolutionInboundInbox').doc(ids.id);
  const job=(await row.get()).data() as AttendanceJob;
  expect(job).toMatchObject({...s,...ids,state:'RECEIVED'});
  expect((await db.collection('customers').doc(ids.customerId).get()).data()).toMatchObject({tenantId:t,phone:event.sender,status:'ACTIVE'});
  expect((await db.collection('conversations').doc(ids.conversationId).get()).data()).toMatchObject({tenantId:t,customerId:ids.customerId,handlingMode:'AI'});
  expect((await db.collection('messages').doc(ids.messageId).get()).data()).toMatchObject({tenantId:t,text:event.text,direction:'INBOUND'});
  now=Date.now();
  const results=await settleConcurrent('claim',[store.claim(job,'claim-a',now+10),store.claim(job,'claim-b',now+10)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const j=results.find(x=>x!==null)!;
  const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'fixture',
   identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'OTHER',capabilities:[],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},
   policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
  const auth:AttendanceAuthorization={profile,capabilityVersion:1};
  await Promise.all([
   db.collection('businessProfiles').doc(key).create({...s,latestVersion:1}),
   db.collection('unitCapabilityAssignments').doc(key).create({...s,latestVersion:1}),
   db.collection('subscriptions').doc(t).create({id:t,tenantId:t,status:'ACTIVE',planCode:'BASIC',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:at,updatedAt:at})
  ]);
  await b.update({reconciliationRequired:true});
  expect(await store.reserve(j,{text:'Olá! Como posso ajudar?',source:'GREETING',profileVersion:1},auth,now+20)).toBe('SUPPRESSED');
  await b.update({reconciliationRequired:false});
  const subscription=db.collection('subscriptions').doc(t);
  await subscription.update({source:'COMMAND_C04',catalogRef:{...T12_CATALOG_V1_REFERENCE,sha256:'a'.repeat(64)}});
  expect(await store.reserve(j,{text:'Olá! Como posso ajudar?',source:'GREETING',profileVersion:1},auth,now+20)).toBe('SUPPRESSED');
  expect((await db.collection('evolutionAttendanceOutbox').doc(j.id).get()).exists).toBe(false);
  await subscription.update({catalogRef:{...T12_CATALOG_V1_REFERENCE},effectiveLimits:{aiActionsPerMonth:501}});
  expect(await store.reserve(j,{text:'Olá! Como posso ajudar?',source:'GREETING',profileVersion:1},auth,now+20)).toBe('SUPPRESSED');
  expect((await db.collection('evolutionAttendanceOutbox').doc(j.id).get()).exists).toBe(false);
  await subscription.update({effectiveLimits:{aiActionsPerMonth:500}});
  const laterCatalogue=vi.spyOn(currentPlanCatalog,'getPlanDefinition').mockImplementation(code=>({code,features:[],limits:{}}));
  try{
   expect(await store.reserve(j,{text:'Olá! Como posso ajudar?',source:'GREETING',profileVersion:1},auth,now+20)).toBe('RESERVED');
  }finally{laterCatalogue.mockRestore();}
  expect(await store.reserve(j,{text:'Olá!',source:'GREETING',profileVersion:1},auth,now+21)).toBe('STALE');
  const concurrent={...event,sender:'5511988888888',externalMessageId:'fixture_concurrent',occurredAt:new Date(now+22).toISOString()};
  expect(await inbound.persist(s,concurrent.externalMessageId,concurrent)).toBe(true);
  const concurrentJob=(await db.collection('evolutionInboundInbox').doc(attendanceIds(s,concurrent).id).get()).data() as AttendanceJob;
  now=Date.now();
  const claimed=await store.claim(concurrentJob,'claim-concurrent',now+23);expect(claimed).not.toBeNull();
  expect(await store.reserve(claimed!,{text:'Olá!',source:'GREETING',profileVersion:1},auth,now+24)).toBe('DEFERRED');
  await store.defer(claimed!,now+25);
  expect((await db.collection('conversations').doc(concurrentJob.conversationId).get()).get('handlingMode')).toBe('AI');
  await store.finish(j,'SENT',now+30,'provider-out-1');
  expect((await row.get()).get('state')).toBe('SENT');
  expect((await db.collection('evolutionAttendanceOutbox').doc(ids.id).get()).data()).toMatchObject({tenantId:t,status:'SENT',externalMessageId:'provider-out-1'});
  expect((await b.get()).get('outboundLeaseId')).toBe('');
  expect(await store.claim(job,'claim-c',now+40)).toBeNull();
  const conversations=new FirestoreConversationRepository();
  const before=(await conversations.findById(t,ids.conversationId))!;
  const newer={...event,externalMessageId:'fixture_newer',occurredAt:event.occurredAt,text:'Nova mensagem no mesmo segundo'};
  expect(await inbound.persist(s,newer.externalMessageId,newer)).toBe(true);
  const newerIds=attendanceIds(s,newer);
  await conversations.update({...before,updatedAt:new Date().toISOString()});
  expect((await conversations.findById(t,ids.conversationId))?.lastInboundMessageId).toBe(newerIds.messageId);
  const latestJob=(await db.collection('evolutionInboundInbox').doc(newerIds.id).get()).data() as AttendanceJob;
  expect(await store.claim(latestJob,'claim-newer',Date.now())).not.toBeNull();
  const second={...event,externalMessageId:'fixture_2',occurredAt:new Date(now+100).toISOString(),text:'PARAR'};
  expect(await inbound.persist(s,second.externalMessageId,second)).toBe(true);
  const secondId=attendanceIds(s,second).id;
  const stop=(await db.collection('evolutionInboundInbox').doc(secondId).get()).data() as AttendanceJob;
  expect(await store.claim(stop,'claim-stop',Date.now()+110)).toBeNull();
  expect((await db.collection('conversations').doc(ids.conversationId).get()).get('handlingMode')).toBe('HUMAN');
  expect((await db.collection('evolutionContactPreferences').doc(attendanceHash(t,u,event.sender)).get()).get('preference')).toBe('OPT_OUT');
  const spoof=await fetch('http://127.0.0.1:8089/v1/projects/demo-atendevende-t10/databases/(default)/documents/evolutionInboundInbox/'+ids.id);
  expect(spoof.status).toBe(403);
 },60000);
 it('preserves Meta exclusivity until verified logout and safely releases the reserved owner',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'evo_meta_'+randomUUID().replace(/-/g,''),unitId:'main'};
  const binding=db.collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId));
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999));
  const phone=db.collection('evolutionPhoneReservations').doc(attendanceHash(ownerPhone));
  const instanceName=evolutionInstance(s.tenantId,s.unitId),at=new Date().toISOString();
  await binding.create({...s,instanceName,ownerPhone,status:'CONNECTED',leaseId:'',leaseUntil:0,updatedAt:at});
  await phone.create({...s,instanceName,ownerPhone});
  const store=new FirestoreEvolutionStore(),meta=new FirestoreWhatsAppConnectionStore();
  const next:WhatsAppConnection={...s,status:'ACTIVE',phoneNumberId:String(Date.now())+'17',wabaId:'123456789',version:1,createdAt:at,updatedAt:at};
  await store.acquire(s,'lease-timeout');
  expect((await binding.get()).get('status')).toBe('CONNECTED');
  await store.finish(s,'lease-timeout');
  await expect(meta.write(next,0)).rejects.toMatchObject({code:'CHANNEL_EVOLUTION_ACTIVE_CONFLICT'});
  const fixtureCredential={...s,instanceName,expectedOwnerPhone:ownerPhone,apiKey:'A'.repeat(40),webhookToken:'B'.repeat(40)};
  const transport=vi.fn<typeof fetch>()
   .mockResolvedValueOnce(new Response('{}',{status:400}))
   .mockResolvedValueOnce(new Response(JSON.stringify({instance:{instanceName,state:'close'}})));
  const client=new EvolutionV2Client('https://evolution-app.atendevendeia.com.br',transport);
  const service=new EvolutionPairingService({store,client,vault:{load:async()=>fixtureCredential},
   authorizeUnit:async()=>{},metaActive:async()=>false,pairingEnabled:()=>true,inboundEnabled:()=>false,
   callback:()=> 'https://app.atendevendeia.com.br/fixture'});
  await expect(service.disconnect({tenantId:s.tenantId,role:'OWNER',userId:'fixture',requestId:'fixture'},s.unitId))
   .rejects.toMatchObject({code:'EVOLUTION_LOGOUT_RECONCILIATION_REQUIRED'});
  expect((await binding.get()).data()).toMatchObject({status:'UNKNOWN',ownerPhone,leaseId:'',leaseUntil:0});
  expect((await binding.get()).get('logoutEvidence')).toBeUndefined();
  expect((await phone.get()).data()).toMatchObject({...s,instanceName,ownerPhone});
  await expect(meta.write(next,0)).rejects.toMatchObject({code:'CHANNEL_EVOLUTION_ACTIVE_CONFLICT'});
  // The remote session may be open during reconciliation, but the pause is sticky.
  await store.acquire(s,'lease-reconnect',true,'connect');
  await store.finish(s,'lease-reconnect','CONNECTED',ownerPhone);
  expect((await binding.get()).data()).toMatchObject({status:'CONNECTED',reconciliationRequired:true,ownerPhone});
  const event={externalMessageId:'paused',sender:ownerPhone==='5511999999999'?'5511888888888':'5511999999999',text:'Oi',occurredAt:at};
  await expect(store.persist(s,event.externalMessageId,event)).rejects.toMatchObject({code:'EVOLUTION_SESSION_BUSY'});
  await expect(meta.write(next,0)).rejects.toMatchObject({code:'CHANNEL_EVOLUTION_ACTIVE_CONFLICT'});
  await store.acquire(s,'not-a-logout',true,'confirm');
  await expect(store.finish(s,'not-a-logout','DISCONNECTED')).rejects.toMatchObject({code:'EVOLUTION_LOGOUT_UNCONFIRMED'});
  expect((await phone.get()).exists).toBe(true);
  await store.finish(s,'not-a-logout');
  transport.mockResolvedValueOnce(new Response(JSON.stringify({status:'SUCCESS',error:false,response:{message:'Instance logged out'}})))
   .mockResolvedValueOnce(new Response(JSON.stringify({instance:{instanceName,state:'close'}})));
  await expect(service.disconnect({tenantId:s.tenantId,role:'OWNER',userId:'fixture',requestId:'fixture'},s.unitId)).resolves.toMatchObject({status:'DISCONNECTED'});
  expect((await binding.get()).get('logoutEvidence')).toMatchObject({kind:'PROVIDER_RECEIPT_AND_CLOSE',instanceName,ownerPhoneHash:attendanceHash(ownerPhone)});
  expect((await binding.get()).get('sessionEpoch')).toBeUndefined();
  expect((await phone.get()).exists).toBe(false);
  expect((await binding.get()).get('ownerPhone')).toBeUndefined();
  expect((await binding.get()).get('reconciliationRequired')).toBeUndefined();
  const before=(await binding.get()).data();
  await expect(store.acquire(s,'stale-logout',false,'logout')).rejects.toMatchObject({code:'EVOLUTION_NO_ACTIVE_BINDING'});
  expect((await binding.get()).data()).toEqual(before);
  const priorEvidence=(await binding.get()).get('logoutEvidence');
  await store.acquire(s,'new-connect',true,'connect');
  expect((await binding.get()).get('logoutEvidence')).toBeUndefined();
  await store.finish(s,'new-connect','CONNECTED',ownerPhone);
  const epoch=(await binding.get()).get('sessionEpoch');
  expect(epoch).toMatch(/^[a-f0-9-]{36}$/);
  expect((await binding.get()).get('logoutEvidence')).toBeUndefined();
  await store.acquire(s,'new-logout',false,'logout');
  await store.finish(s,'new-logout','DISCONNECTED');
  expect((await binding.get()).get('logoutEvidence').operationId).not.toBe(priorEvidence.operationId);
  const absent={tenantId:s.tenantId,unitId:'absent'};
  await expect(store.acquire(absent,'absent-logout',false,'logout')).rejects.toMatchObject({code:'EVOLUTION_NO_ACTIVE_BINDING'});
  expect(await store.get(absent)).toBeNull();
  await meta.write(next,0);
  expect((await meta.get(s.tenantId,s.unitId))?.status).toBe('ACTIVE');
 },60000);
 it('requires authenticated Evolution confirmation in the actual order transaction and fences human takeover',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'food_'+randomUUID().replace(/-/g,''),unitId:'main'},store=new FirestoreEvolutionStore(),orders=new FirestoreOrderRepository();
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=ownerPhone==='5511999999999'?'5511888888888':'5511999999999';
  const orderId='order_'+randomUUID().replace(/-/g,''),at=new Date().toISOString(),prior=new Date(Date.now()-1000).toISOString();
  const event={externalMessageId:'proof_'+randomUUID(),sender,text:'CONFIRMO PEDIDO '+orderId+' TOTAL 2590 CENTAVOS',occurredAt:at};
  const ids=attendanceIds(s,event),userId='owner_'+randomUUID(),ctx={tenantId:s.tenantId,userId,role:'OWNER',requestId:'fixture'};
  await db.collection('users').doc(userId).create({tenantId:s.tenantId,role:'OWNER',status:'ACTIVE'});
  await store.acquire(s,'food-connect',true,'connect');await store.finish(s,'food-connect','CONNECTED',ownerPhone);
  await store.persist(s,event.externalMessageId,event);
  const draft:Order={...s,id:orderId,orderNumber:0,version:0,customerId:ids.customerId,status:'DRAFT',currency:'BRL',catalogVersion:1,businessProfileVersion:1,operationMode:'NATIVE_OPERATIONS',lines:[],fulfillment:{kind:'PICKUP'},subtotalMinor:2590,discountMinor:0,deliveryFeeMinor:0,totalMinor:2590,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED',createdBy:userId,createdAt:prior,updatedAt:prior};
  await expect(orders.createAtomic({...draft,unitId:'foreign'},'fixture_wrong','fingerprint')).rejects.toMatchObject({code:'ORDER_EVOLUTION_EVIDENCE_UNVERIFIED'});
  const created=await orders.createAtomic(draft,'fixture_right','fingerprint');
  const next:Order={...created,status:'CONFIRMED',version:2,customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:'conversation:'+ids.conversationId+':'+ids.messageId,totalMinor:2590,at,verifiedBy:userId}};
  const fakeId='fake_'+randomUUID(),message=db.collection('messages').doc(ids.messageId);
  await db.collection('messages').doc(fakeId).create({...((await message.get()).data()!),id:fakeId});
  await expect(orders.updateAtomic({...next,customerConfirmation:{...next.customerConfirmation!,evidenceRef:'conversation:'+ids.conversationId+':'+fakeId}},1)).rejects.toMatchObject({code:'ORDER_EVOLUTION_EVIDENCE_UNVERIFIED'});
  expect((await orders.findById(s.tenantId,s.unitId,orderId))?.status).toBe('DRAFT');
  await expect(takeEvolutionConversation(ctx,'foreign',ids.conversationId,db)).rejects.toMatchObject({code:'EVOLUTION_HANDOFF_DENIED'});
  const binding=db.collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId));
  await binding.update({outboundLeaseId:'reserved'});
  await expect(takeEvolutionConversation(ctx,s.unitId,ids.conversationId,db)).rejects.toMatchObject({code:'EVOLUTION_BUSY'});
  await binding.update({outboundLeaseId:''});
  await expect(takeEvolutionConversation(ctx,s.unitId,ids.conversationId,db)).resolves.toMatchObject({handlingMode:'HUMAN'});
  expect((await db.collection('conversations').doc(ids.conversationId).get()).get('handlingMode')).toBe('HUMAN');
  await expect(orders.updateAtomic(next,1)).resolves.toMatchObject({status:'CONFIRMED',version:2});
  await expect(orders.updateAtomic(next,1)).rejects.toMatchObject({code:'ORDER_VERSION_CONFLICT'});
 },60000);
 it('provides genuine Evolution confirmation and monotonic risk evidence to T07 without manufacturing Meta receipts',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'trust_'+randomUUID().replace(/-/g,''),unitId:'main'},store=new FirestoreEvolutionStore(),orders=new FirestoreOrderRepository();
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=ownerPhone==='5511999999999'?'5511888888888':'5511999999999';
  await store.acquire(s,'trust-connect',true,'connect');await store.finish(s,'trust-connect','CONNECTED',ownerPhone);
  const now=Date.now(),at=(offset:number)=>new Date(now+offset).toISOString();
  const id='order_'+randomUUID().replace(/-/g,'');
  const first={externalMessageId:'trust_first_'+randomUUID(),sender,text:'Quero uma marmita',occurredAt:at(-3000)};
  await store.persist(s,first.externalMessageId,first);
  const customerId=attendanceIds(s,first).customerId;
  const draft:Order={...s,id,orderNumber:0,version:0,customerId,status:'DRAFT',currency:'BRL',catalogVersion:1,businessProfileVersion:1,operationMode:'NATIVE_OPERATIONS',lines:[],fulfillment:{kind:'PICKUP'},subtotalMinor:2590,discountMinor:0,deliveryFeeMinor:0,totalMinor:2590,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED',createdBy:'owner',createdAt:at(-2000),updatedAt:at(-2000)};
  const order=await orders.createAtomic(draft,'trust_fixture','fingerprint');
  const confirmation={...first,externalMessageId:'trust_confirm_'+randomUUID(),text:'CONFIRMO PEDIDO '+id+' TOTAL 2590 CENTAVOS',occurredAt:at(-1000)};
  await store.persist(s,confirmation.externalMessageId,confirmation);
  const ids=attendanceIds(s,confirmation),ref='conversation:'+ids.conversationId+':'+ids.messageId;
  expect(await verifyEvolutionCommercialConfirmation(db,order,ref)).toBe(true);
  expect(await verifyEvolutionCommercialConfirmation(db,order,'conversation:'+ids.conversationId+':'+attendanceIds(s,first).messageId)).toBe(false);
  expect(await verifyEvolutionCommercialConfirmation(db,{...order,unitId:'foreign'},ref)).toBe(false);
  expect(await evolutionCommercialRiskSignals(db,order)).toEqual([]);
  const next:Order={...order,status:'CONFIRMED',version:2,updatedAt:at(0),customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:ref,totalMinor:2590,at:at(0),verifiedBy:'owner'}};
  await orders.updateAtomic(next,1);
  expect(await verifyEvolutionCommercialConfirmation(db,next,ref)).toBe(true);
  expect(await verifyEvolutionCommercialConfirmation(db,order,ref)).toBe(false);
  const risk={...first,externalMessageId:'risk_'+randomUUID(),text:'Tenho alergia a amendoim',occurredAt:at(0)};
  await store.persist(s,risk.externalMessageId,risk);
  const clean={...first,externalMessageId:'clean_'+randomUUID(),text:'Obrigado',occurredAt:at(1000)};
  await store.persist(s,clean.externalMessageId,clean);
  expect(await evolutionCommercialRiskSignals(db,next)).toEqual(['ALLERGEN_UNVERIFIED']);
  const pref=db.collection('evolutionContactPreferences').doc(attendanceHash(s.tenantId,s.unitId,sender));
  await pref.update({commercialRiskSignals:'invalid'});
  expect(await evolutionCommercialRiskSignals(db,next)).toEqual(['RISK_ASSESSMENT_NOT_VERIFIED']);
  await store.acquire(s,'trust-logout',false,'logout');await store.finish(s,'trust-logout','DISCONNECTED');
  expect(await verifyEvolutionCommercialConfirmation(db,next,ref)).toBe(false);
  expect(await evolutionCommercialRiskSignals(db,next)).toEqual(['RISK_ASSESSMENT_NOT_VERIFIED']);
 },60000);
 it('uses only authenticated scoped context and atomically revokes memory on a real inbound command',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'memory_'+randomUUID().replace(/-/g,''),unitId:'main'},store=new FirestoreEvolutionStore();
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=ownerPhone==='5511999999999'?'5511888888888':'5511999999999';
  await store.acquire(s,'memory-connect',true,'connect');await store.finish(s,'memory-connect','CONNECTED',ownerPhone);
  const at=(offset:number)=>new Date(Date.now()+offset).toISOString();
  const grant={externalMessageId:'grant_'+randomUUID(),sender,text:'AUTORIZO A MEMÓRIA COMERCIAL',occurredAt:at(-3000)};
  const question={externalMessageId:'first_'+randomUUID(),sender,text:'Quais são os ingredientes da pizza?',occurredAt:at(-2000)};
  const follow={externalMessageId:'follow_'+randomUUID(),sender,text:'E a de queijo?',occurredAt:at(-1000)};
  for(const e of [grant,question,follow])await store.persist(s,e.externalMessageId,e);
  const g=attendanceIds(s,grant),q=attendanceIds(s,question),l=attendanceIds(s,follow),scope={...s,customerId:g.customerId};
  const grantRef='conversation:'+g.conversationId+':'+g.messageId,sourceRef='conversation:'+q.conversationId+':'+q.messageId;
  const memories=new FirestoreScopedMemoryRepository(),reader=new FirestoreEvolutionContextReader(db);
  const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:at(-4000),createdAt:at(-4000),createdBy:'owner',identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'OTHER',capabilities:[],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:30,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
  const job=(await db.collection('evolutionInboundInbox').doc(l.id).get()).data() as AttendanceJob;
  expect((await reader.read(job,profile,Date.now()))?.previousTurns).toEqual([question.text]);
  expect((await reader.read(job,profile,Date.now()))?.memory).toBeUndefined();
  expect(await verifyEvolutionMemoryReference(db,scope,grantRef,true)).toBe(true);
  expect(await verifyEvolutionMemoryReference(db,{...scope,unitId:'foreign'},grantRef,true)).toBe(false);
  const fake='evo_'+'f'.repeat(64);
  await db.collection('messages').doc(fake).create({...((await db.collection('messages').doc(g.messageId).get()).data()!),id:fake});
  expect(await verifyEvolutionMemoryReference(db,scope,'conversation:'+g.conversationId+':'+fake,true)).toBe(false);
  const record:ScopedCustomerMemory={...scope,version:1,status:'GRANTED',consentEvidenceRef:grantRef,consentAt:at(0),summary:'Prefere queijo.',interests:['pizza'],preferences:['sem cebola'],sourceRefs:[sourceRef],updatedAt:at(0),expiresAt:at(86400000),updatedBy:'owner'};
  await memories.save(record,0);
  expect((await reader.read(job,profile,Date.now()))?.memory).toMatchObject({version:1,summary:'Prefere queijo.'});
  await reader.requireMemoryVersion(job,1,profile,Date.now());
  const revoke={externalMessageId:'revoke_'+randomUUID(),sender,text:'REVOGO A MEMÓRIA COMERCIAL',occurredAt:at(0)};
  await store.persist(s,revoke.externalMessageId,revoke);
  expect(await memories.get(s.tenantId,s.unitId,g.customerId)).toMatchObject({version:2,status:'REVOKED',summary:'',sourceRefs:[],preferences:[]});
  expect(await verifyEvolutionMemoryReference(db,scope,grantRef,true)).toBe(false);
  await expect(memories.save({...record,version:3},2)).rejects.toMatchObject({code:'MEMORY_CONSENT_EVIDENCE_UNVERIFIED'});
  await expect(reader.requireMemoryVersion(job,1,profile,Date.now())).rejects.toMatchObject({code:'EVOLUTION_ATTENDANCE_MEMORY_STALE'});
  expect((await reader.read(job,profile,Date.now()))?.memory).toBeUndefined();
  await store.acquire(s,'memory-logout',false,'logout');await store.finish(s,'memory-logout','DISCONNECTED');
  await store.acquire(s,'new-memory-connect',true,'connect');await store.finish(s,'new-memory-connect','CONNECTED',ownerPhone);
  const next={...follow,externalMessageId:'new_epoch_'+randomUUID(),occurredAt:at(1000)};
  await store.persist(s,next.externalMessageId,next);
  const nextJob=(await db.collection('evolutionInboundInbox').doc(attendanceIds(s,next).id).get()).data() as AttendanceJob;
  expect((await reader.read(nextJob,profile,Date.now()))?.previousTurns).toEqual([]);
  expect(await verifyEvolutionMemoryReference(db,scope,grantRef,true)).toBe(false);
 },60000);
 it('checks the canonical delivery settings revision inside the catalog outbox reservation transaction',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'preview_'+randomUUID().replace(/-/g,''),unitId:'main'},inbound=new FirestoreEvolutionStore(),worker=new FirestoreEvolutionAttendanceStore(db);
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=ownerPhone==='5511999999999'?'5511888888888':'5511999999999';
  await inbound.acquire(s,'preview-connect',true,'connect');await inbound.finish(s,'preview-connect','CONNECTED',ownerPhone);
  const at=new Date().toISOString(),key=channelDocId(s.tenantId,s.unitId);
  const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'FOOD_SERVICE',capabilities:['ORDERING','DELIVERY'],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
  const catalog:import('../src/commerce/model').UnitCatalogRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',currency:'BRL',items:[{id:'meal',name:'Marmita',kind:'ITEM',active:true,priceMinor:2590}],deliveryZones:[{id:'centro',name:'Centro',active:true,feeMinor:600}],promotions:[]};
  const settings:import('../src/fulfillment/model').UnitFulfillmentSettings={...s,version:1,operationMode:'NATIVE_OPERATIONS',postalRanges:[{zoneId:'centro',fromCep:'01001000',toCep:'01001999'}],prepMinutes:20,deliveryMinutes:15,pickupMinutes:5,activeOperations:0,createdBy:'owner',updatedAt:at};
  const cat=db.collection('unitCommerceCatalogs').doc(key),conf=db.collection('unitFulfillmentSettings').doc(key);
  await Promise.all([db.collection('businessProfiles').doc(key).create({...s,latestVersion:1}),db.collection('unitCapabilityAssignments').doc(key).create({...s,latestVersion:1}),
    db.collection('subscriptions').doc(s.tenantId).create({id:s.tenantId,tenantId:s.tenantId,status:'ACTIVE',planCode:'BASIC',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:at,updatedAt:at}),
    cat.create({...s,latestVersion:1}),cat.collection('versions').doc('1').create(catalog),conf.create(settings)]);
  const event={externalMessageId:'preview_first',sender,text:'quero 2 Marmita para entrega em Rua Teste 123 CEP 01001000',occurredAt:new Date().toISOString()};
  await inbound.persist(s,event.externalMessageId,event);
  const job=(await db.collection('evolutionInboundInbox').doc(attendanceIds(s,event).id).get()).data() as AttendanceJob;
  const claimed=await worker.claim(job,'preview-stale',Date.now());expect(claimed).not.toBeNull();
  const reply={text:'Prévia do pedido, ainda não registrado',source:'APPROVED_CATALOG' as const,profileVersion:1,catalogVersion:1,fulfillmentVersion:1};
  const auth={profile,capabilityVersion:1,foodCatalog:catalog,foodFulfillment:settings};
  await conf.update({version:2});
  expect(await worker.reserve(claimed!,reply,auth,Date.now())).toBe('SUPPRESSED');
  expect((await db.collection('evolutionAttendanceOutbox').doc(job.id).get()).exists).toBe(false);
  await worker.finish(claimed!,'SUPPRESSED',Date.now());
  const next={...event,externalMessageId:'preview_second',occurredAt:new Date().toISOString()};
  await inbound.persist(s,next.externalMessageId,next);
  const fresh=(await db.collection('evolutionInboundInbox').doc(attendanceIds(s,next).id).get()).data() as AttendanceJob;
  const active=await worker.claim(fresh,'preview-current',Date.now());expect(active).not.toBeNull();
  expect(await worker.reserve(active!,{...reply,fulfillmentVersion:2},{...auth,foodFulfillment:{...settings,version:2}},Date.now())).toBe('RESERVED');
  expect((await db.collection('evolutionAttendanceOutbox').doc(fresh.id).get()).get('fulfillmentVersion')).toBe(2);
  await worker.finish(active!,'SENT',Date.now(),'preview-synthetic');
  expect((await db.collection('orders').where('tenantId','==',s.tenantId).get()).empty).toBe(true);
 },60000);
 it('commits a service-authorized draft, T07 receipt, sequence and reserved response atomically, never a payment',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'core_'+randomUUID().replace(/-/g,''),unitId:'main'},inbound=new FirestoreEvolutionStore();
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=ownerPhone==='5511999999999'?'5511888888888':'5511999999999';
  const env={...process.env,EVOLUTION_CORE_AUTONOMY_ENABLED:'true',EVOLUTION_PAIRING_ENABLED:'true',EVOLUTION_INBOUND_ENABLED:'true',EVOLUTION_ATTENDANCE_ENABLED:'true',ATENDEVENDE_PILOT_LIVE_ENABLED:'true',ATENDEVENDE_PILOT_GO_LIVE_APPROVED:'true'};
  const authority=EvolutionCoreDraftAuthority.forEmulator(env),worker=new FirestoreEvolutionAttendanceStore(db,authority);
  await inbound.acquire(s,'core-connect',true,'connect');await inbound.finish(s,'core-connect','CONNECTED',ownerPhone);
  const at=new Date().toISOString(),key=channelDocId(s.tenantId,s.unitId);
  const startedAt=(await inbound.get(s))!.sessionStartedAt!;
  const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'FOOD_SERVICE',capabilities:['FOOD_SERVICE','ORDERING','DELIVERY','PRODUCTION'],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
  const catalog:import('../src/commerce/model').UnitCatalogRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',currency:'BRL',items:[{id:'meal',name:'Marmita',kind:'ITEM',active:true,priceMinor:2590}],deliveryZones:[{id:'centro',name:'Centro',active:true,feeMinor:600}],promotions:[]};
  const settings:import('../src/fulfillment/model').UnitFulfillmentSettings={...s,version:1,operationMode:'NATIVE_OPERATIONS',postalRanges:[{zoneId:'centro',fromCep:'01001000',toCep:'01001999'}],prepMinutes:20,deliveryMinutes:15,pickupMinutes:5,activeOperations:0,createdBy:'owner',updatedAt:at};
  const cap:import('../src/capabilities/model').CapabilityAssignment={...s,schemaVersion:1,version:1,templateId:'FOOD_SERVICE_STD',templateVersion:1,vertical:'FOOD_SERVICE',state:'ENABLED_INTERNAL',enabledCapabilities:['CORE_AI_ASSIST','CORE_KNOWLEDGE','CORE_CUSTOMERS','FOOD_ORDERING','FOOD_DELIVERY','FOOD_PRODUCTION'],pendingCapabilities:[],operationMode:'NATIVE_OPERATIONS',profileVersion:1,createdAt:at,createdBy:'owner',reason:'fixture autorizado'};
  const policy:import('../src/governance/model').AutonomyPolicy={...s,version:1,mode:'AUTONOMOUS_GOVERNED',allowedTools:['ORDER_DRAFT'],maxOrderMinor:10000,maxPaymentMinor:0,updatedBy:'owner',updatedAt:at};
  const cat=db.collection('unitCommerceCatalogs').doc(key),business=db.collection('businessProfiles').doc(key),caps=db.collection('unitCapabilityAssignments').doc(key),conf=db.collection('unitFulfillmentSettings').doc(key),pol=db.collection('governanceUnitPolicies').doc(key),sub=db.collection('subscriptions').doc(s.tenantId);
  await Promise.all([business.create({...s,latestVersion:1}),business.collection('versions').doc('1').create(profile),caps.create({...s,latestVersion:1}),caps.collection('versions').doc('1').create(cap),
   sub.create({id:s.tenantId,tenantId:s.tenantId,status:'ACTIVE',planCode:'PREMIUM',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:at,updatedAt:at}),
   cat.create({...s,latestVersion:1}),cat.collection('versions').doc('1').create(catalog),conf.create(settings),pol.create(policy)]);
  const text='quero 2 Marmita para entrega em Rua Teste 123 CEP 01001000',preview=foodOrderPreview(text,catalog,profile,settings)!;
  const auth={profile,capabilityVersion:1,foodCatalog:catalog,foodFulfillment:settings};
  const reply={text:preview.text,source:'APPROVED_CATALOG' as const,profileVersion:1,catalogVersion:1,fulfillmentVersion:1};
  const event=async(label:string,phone=sender,body=text)=>{
   const e={externalMessageId:label+'_'+randomUUID(),sender:phone,text:body,occurredAt:new Date(Math.max(Date.now(),Math.floor(Date.parse(startedAt)/1000)*1000+1000)).toISOString()};
   await inbound.persist(s,e.externalMessageId,e);
   return (await db.collection('evolutionInboundInbox').doc(attendanceIds(s,e).id).get()).data() as AttendanceJob;
  };
  const orders=()=>db.collection('orders').where('tenantId','==',s.tenantId).get();
  const receipts=()=>db.collection('governanceToolReceipts').where('tenantId','==',s.tenantId).get();
  const claim=async(j:AttendanceJob)=>{const c=await worker.claim(j,'claim_'+randomUUID(),Date.now());expect(c).not.toBeNull();return c!;};
  // No plan entitlement or no approved policy: read-only response, no write.
  await sub.update({planCode:'BASIC'});
  const denied=await claim(await event('core_denied'));
  expect(await worker.reserve(denied,reply,auth,Date.now())).toBe('RESERVED');
  await worker.finish(denied,'SENT',Date.now(),'preview_only');
  expect((await orders()).empty).toBe(true);expect((await receipts()).empty).toBe(true);
  await sub.update({planCode:'PREMIUM'});await pol.update({mode:'COPILOT'});
  const copilot=await claim(await event('core_copilot'));
  expect(await worker.reserve(copilot,reply,auth,Date.now())).toBe('RESERVED');
  await worker.finish(copilot,'SENT',Date.now(),'preview_copilot');
  expect((await orders()).empty).toBe(true);await pol.update({mode:'AUTONOMOUS_GOVERNED'});
  const j=await claim(await event('core_allowed'));
  const result=await worker.reserve(j,reply,auth,Date.now());
  expect(result).toMatchObject({status:'RESERVED'});
  if(typeof result==='string')throw Error('missing canonical draft response');
  const orderId='order_'+attendanceHash('core-draft',j.id),id=receiptId(s,'core_draft_'+j.id),out=db.collection('evolutionAttendanceOutbox').doc(j.id);
  const order=(await db.collection('orders').doc(orderId).get()).data() as Order;
  expect(order).toMatchObject({...s,customerId:j.customerId,id:orderId,status:'DRAFT',totalMinor:5780,version:1,orderNumber:1,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED'});
  expect(order.createdBy).toMatch(/^service:/);
  expect((await db.collection('governanceToolReceipts').doc(id).get()).data()).toMatchObject({...s,actorKind:'SERVICE',sourceEventId:j.id,sessionEpoch:j.sessionEpoch,status:'COMPLETED',policyVersion:1,result:{orderId,totalMinor:5780,status:'DRAFT'}});
  expect((await out.get()).data()).toMatchObject({status:'RESERVED',text:result.text,coreDraft:{orderId,receiptId:id,orderVersion:1,policyVersion:1}});
  expect(result.text).toContain('CONFIRMO PEDIDO '+orderId+' TOTAL 5780 CENTAVOS');
  await authority.verifySend(db,j,(await out.get()).get('coreDraft'),result.text,Date.now());
  await pol.update({version:2});
  await expect(authority.verifySend(db,j,(await out.get()).get('coreDraft'),result.text,Date.now())).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  await pol.update({version:1});
  expect(await worker.reserve(j,reply,auth,Date.now())).toBe('STALE');
  await worker.finish(j,'SENT',Date.now(),'core_synthetic');
  const duplicate=await claim(await event('core_new_message'));
  await expect(worker.reserve(duplicate,reply,auth,Date.now())).rejects.toMatchObject({code:'AUTONOMY_ACTIVE_DRAFT_REQUIRES_REVIEW'});
  expect((await db.collection('evolutionAttendanceOutbox').doc(duplicate.id).get()).exists).toBe(false);
  expect((await orders()).size).toBe(1);expect((await receipts()).size).toBe(1);
  await worker.finish(duplicate,'HANDOFF',Date.now());
  // New customer, same tenant, risk persists and prevents atomic draft/outbox.
  const other='5511777777777';
  await event('core_risk',other,'Tenho alergia a amendoim');
  const risky=await claim(await event('core_risk_order',other));
  await expect(worker.reserve(risky,reply,auth,Date.now())).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  expect((await orders()).size).toBe(1);expect((await receipts()).size).toBe(1);
  expect((await db.collection('evolutionAttendanceOutbox').doc(risky.id).get()).exists).toBe(false);
  expect((await db.collection('orderPayments').where('tenantId','==',s.tenantId).get()).empty).toBe(true);
  expect((await db.collection('productionOperations').where('tenantId','==',s.tenantId).get()).empty).toBe(true);
  // The preceding handoff was deliberate; reset only this isolated fixture.
  const conv=db.collection('conversations').doc(j.conversationId);
  await conv.update({handlingMode:'AI'});
  const confirmation='CONFIRMO PEDIDO '+orderId+' TOTAL 5780 CENTAVOS';
  const proposal={text:'',source:'CORE_CONFIRM' as const,profileVersion:1,catalogVersion:1};
  const make=async(label:string,body=confirmation,phone=sender)=>claim(await event(label,phone,body));
  const reject=async(label:string,body=confirmation,phone=sender)=>{
   const c=await make(label,body,phone);
   await expect(worker.reserve(c,proposal,auth,Date.now())).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
   expect((await db.collection('evolutionAttendanceOutbox').doc(c.id).get()).exists).toBe(false);
   expect((await db.collection('orders').doc(orderId).get()).get('status')).toBe('DRAFT');
   await worker.finish(c,'SUPPRESSED',Date.now());
  };
  await reject('confirm_without_allowlist');
  await pol.update({version:2,allowedTools:['ORDER_DRAFT','ORDER_CONFIRM']});
  await sub.update({planCode:'BASIC'});await reject('confirm_basic');await sub.update({planCode:'PREMIUM'});
  await reject('confirm_wrong_total',confirmation.replace('5780','5781'));
  await reject('confirm_other_customer',confirmation,ownerPhone==='5511666666666'?'5511555555555':'5511666666666');
  await out.update({status:'UNKNOWN'});await reject('confirm_uncertain_draft_send');await out.update({status:'SENT'});
  await conf.update({version:2});await reject('confirm_changed_delivery');await conf.update({version:1});
  const originalProof=db.collection('governanceToolReceipts').doc(id);
  await originalProof.update({status:'REVIEW_REQUIRED'});await reject('confirm_unverified_receipt');await originalProof.update({status:'COMPLETED'});
  const originalMessage=db.collection('messages').doc('evo_'+attendanceHash(s.tenantId,s.unitId,'out','core_synthetic'));
  const originalText=(await originalMessage.get()).get('text');
  await originalMessage.update({text:'forged'});await reject('confirm_unverified_outbound');await originalMessage.update({text:originalText});
  // Distinct service policies and the provider-issued draft proof are both necessary.
  const confirmed=await make('confirm_positive');
  const decisions=await settleConcurrent('core-confirm-same-job',[worker.reserve(confirmed,proposal,auth,Date.now()),worker.reserve(confirmed,proposal,auth,Date.now())]);
  const accepted=decisions.find(x=>typeof x==='object');
  expect(decisions.filter(x=>x==='STALE')).toHaveLength(1);
  if(!accepted||typeof accepted==='string')throw Error('missing confirmation reservation');
  const confirmId=receiptId(s,'core_confirm_'+confirmed.id),confirmationOut=db.collection('evolutionAttendanceOutbox').doc(confirmed.id);
  const final=(await db.collection('orders').doc(orderId).get()).data() as Order;
  expect(final).toMatchObject({...s,id:orderId,status:'CONFIRMED',version:2,totalMinor:5780,customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:'conversation:'+confirmed.conversationId+':'+confirmed.messageId,totalMinor:5780,verifiedBy:order.createdBy},paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED'});
  expect((await db.collection('governanceToolReceipts').doc(confirmId).get()).data()).toMatchObject({tool:'ORDER_CONFIRM',actorKind:'SERVICE',sourceEventId:confirmed.id,status:'COMPLETED',result:{orderId,version:2,status:'CONFIRMED',totalMinor:5780}});
  expect((await confirmationOut.get()).data()).toMatchObject({status:'RESERVED',text:accepted.text,coreConfirm:{orderId,receiptId:confirmId,orderVersion:2,policyVersion:2,draftEventId:j.id,capabilityVersion:1}});
  expect(accepted.text).toContain('confirmado');
  await authority.verifyConfirmSend(db,confirmed,(await confirmationOut.get()).get('coreConfirm'),accepted.text,Date.now());
  await pol.update({version:3});
  await expect(authority.verifyConfirmSend(db,confirmed,(await confirmationOut.get()).get('coreConfirm'),accepted.text,Date.now())).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  await pol.update({version:2});
  await worker.finish(confirmed,'SENT',Date.now(),'confirm_synthetic');
  const replay=await make('confirm_replay');
  await expect(worker.reserve(replay,proposal,auth,Date.now())).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  await worker.finish(replay,'SUPPRESSED',Date.now());
  expect((await orders()).size).toBe(1);expect((await receipts()).size).toBe(2);
  expect((await db.collection('orderPayments').where('tenantId','==',s.tenantId).get()).empty).toBe(true);
  expect((await db.collection('productionOperations').where('tenantId','==',s.tenantId).get()).empty).toBe(true);
  // Real emulator transaction race with a strictly local, synthetic PSP.
  await pol.update({version:3,allowedTools:['ORDER_DRAFT','ORDER_CONFIRM','PAYMENT_CREATE','PRODUCTION_RELEASE'],maxPaymentMinor:10000});
  const connection:MerchantProviderConnection={tenantId:s.tenantId,providerId:'ASAAS',status:'ACTIVE',recipientId:'fixture-recipient',credentialRef:'fixture-vault-reference',version:1};
  const psp=fixturePaymentProvider(s.tenantId);
  const connections=new InMemoryMerchantProviderConnectionRepository([connection]);await connections.setPreference(s.tenantId,'ASAAS');
  await Promise.all([db.collection('merchantPaymentPreferences').doc(s.tenantId).create({tenantId:s.tenantId,preferredProviderId:'ASAAS'}),
   db.collection('merchantPaymentConnections').doc(s.tenantId+'__ASAAS').create(connection)]);
  const paymentRepo=new FirestoreOrderPaymentRepository(()=>db);
  const paymentService=new OrderPaymentService(paymentRepo,new FirestoreOrderRepository(),new TenantPaymentProviderResolver(connections,new Map([['ASAAS',psp.provider]])),new PaymentMethodsService(new FirestorePaymentMethodsRepository()));
  const payJob=await make('pay_positive','PAGAR PEDIDO '+orderId+' TOTAL 5780 CENTAVOS VIA PIX');
  const payProposal={text:'',source:'CORE_PAYMENT' as const,profileVersion:1,catalogVersion:1};
  const prepare=()=>authority.preparePayment(db,payJob,payProposal,auth,paymentService,Date.now());
  const settled=await Promise.allSettled([prepare(),prepare()]);
  console.log('FIRESTORE_PAYMENT_CONCURRENCY '+JSON.stringify(settled.map(x=>x.status==='fulfilled'?{status:x.status}:{status:x.status,code:x.reason?.code??'UNKNOWN'})));
  expect(settled.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const lost=settled.find(x=>x.status==='rejected');if(!lost||lost.status!=='rejected')throw Error('missing losing payment contender');
  expect(lost.reason).toMatchObject({code:'AUTONOMY_CORE_PAYMENT_AUTHORITY_CHANGED'});
  const winner=settled.find(x=>x.status==='fulfilled');if(!winner||winner.status!=='fulfilled')throw Error('missing payment reply');
  const payReply=winner.value,record=(await paymentRepo.byOrder(s.tenantId,s.unitId,orderId))!;
  expect(record).toMatchObject({orderId,amountMinor:5780,status:'PENDING',version:2,method:'PIX',createdBy:order.createdBy});
  expect(psp.creates()).toBe(1);
  expect((await db.collection('orderPayments').where('tenantId','==',s.tenantId).get()).size).toBe(1);
  expect((await receipts()).size).toBe(3);
  expect((await db.collection('governanceToolReceipts').doc(receiptId(s,'core_pay_'+payJob.id)).get()).data()).toMatchObject({tool:'PAYMENT_CREATE',status:'COMPLETED',result:{paymentId:record.id,status:'PENDING'}});
  expect((await db.collection('orders').doc(orderId).get()).data()).toMatchObject({status:'CONFIRMED',version:4,paymentState:'PENDING',productionState:'NOT_DISPATCHED'});
  expect(await worker.reserve(payJob,payReply,auth,Date.now())).toBe('RESERVED');
  await db.runTransaction(tx=>authority.verifyPaymentReply(db,tx,payJob,payReply.corePayment,payReply.text,Date.now(),'SEND'));
  await worker.finish(payJob,'SENT',Date.now(),'payment_synthetic');
  await expect(prepare()).rejects.toThrow();expect(psp.creates()).toBe(1);
  psp.state.checked='CONFIRMED';
  expect(await paymentService.refreshVerified(record)).toMatchObject({status:'CONFIRMED',verificationSource:'PSP_GET'});
  expect((await db.collection('orders').doc(orderId).get()).data()).toMatchObject({paymentState:'CONFIRMED',productionState:'NOT_DISPATCHED'});
  expect((await db.collection('productionOperations').where('tenantId','==',s.tenantId).get()).empty).toBe(true);
  const releaseSource=receiptId(s,'core_pay_'+payJob.id),releaseReceipt=receiptId(s,'core_release_'+payJob.id),adapters={get:()=>null};
  const release=()=>authority.releaseProduction(db,releaseSource,adapters,Date.now());
  const outcomes=await settleConcurrent('core-production-release-race',[release(),release()]);
  expect(outcomes.sort()).toEqual(['RELEASED','STALE']);
  expect((await db.collection('productionOperations').where('tenantId','==',s.tenantId).get()).size).toBe(1);
  expect((await db.collection('productionOutbox').where('tenantId','==',s.tenantId).get()).size).toBe(1);
  expect((await db.collection('orders').doc(orderId).get()).data()).toMatchObject({paymentState:'CONFIRMED',productionState:'QUEUED',version:6});
  expect((await db.collection('governanceToolReceipts').doc(releaseReceipt).get()).data()).toMatchObject({tool:'PRODUCTION_RELEASE',status:'COMPLETED',actorKind:'SERVICE'});
  expect((await conf.get()).get('activeOperations')).toBe(1);expect((await receipts()).size).toBe(4);expect(psp.creates()).toBe(1);
 },120000);
 it('binds inbound work to the verified session and suppresses old jobs after a new pairing',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),s={tenantId:'evo_epoch_'+randomUUID().replace(/-/g,''),unitId:'main'};
  const binding=db.collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId));
  const ownerPhone='5511'+String(Math.floor(100000000+Math.random()*899999999)),sender=ownerPhone==='5511999999999'?'5511888888888':'5511999999999';
  const store=new FirestoreEvolutionStore(),worker=new FirestoreEvolutionAttendanceStore(db);
  await store.acquire(s,'first-connect',true,'connect');await store.finish(s,'first-connect','CONNECTED',ownerPhone);
  const firstEpoch=(await binding.get()).get('sessionEpoch');
  const event={externalMessageId:'first_session',sender,text:'Oi',occurredAt:new Date().toISOString()};
  await store.persist(s,event.externalMessageId,event);
  const row=db.collection('evolutionInboundInbox').doc(attendanceIds(s,event).id);
  const old=(await row.get()).data() as AttendanceJob;
  expect(old.sessionEpoch).toBe(firstEpoch);
  const claimed=await worker.claim(old,'old-work',Date.now());expect(claimed).not.toBeNull();
  await store.acquire(s,'first-logout',false,'logout');await store.finish(s,'first-logout','DISCONNECTED');
  await store.acquire(s,'second-connect',true,'connect');await store.finish(s,'second-connect','CONNECTED',ownerPhone);
  const secondBinding=(await binding.get()).data()!,secondEpoch=secondBinding.sessionEpoch;expect(secondEpoch).not.toBe(firstEpoch);
  const staleEvent={...event,externalMessageId:'stale_ingress',occurredAt:new Date(Date.now()+1000).toISOString()};
  await expect(store.persist(s,staleEvent.externalMessageId,staleEvent,{ownerPhone,sessionEpoch:firstEpoch,sessionStartedAt:secondBinding.sessionStartedAt})).rejects.toMatchObject({code:'EVOLUTION_INGRESS_SESSION_CHANGED'});
  const historical={...event,externalMessageId:'history_ingress',occurredAt:new Date(Date.parse(secondBinding.sessionStartedAt)-10000).toISOString()};
  await expect(store.persist(s,historical.externalMessageId,historical,{ownerPhone,sessionEpoch:secondEpoch,sessionStartedAt:secondBinding.sessionStartedAt})).rejects.toMatchObject({code:'EVOLUTION_EVENT_BEFORE_SESSION'});
  expect((await db.collection('evolutionInboundInbox').doc(attendanceIds(s,staleEvent).id).get()).exists).toBe(false);
  expect((await db.collection('evolutionInboundInbox').doc(attendanceIds(s,historical).id).get()).exists).toBe(false);
  const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:event.occurredAt,createdAt:event.occurredAt,createdBy:'fixture',
   identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'OTHER',capabilities:[],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},
   policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
  const authorization={profile,capabilityVersion:1};
  const scopeId=channelDocId(s.tenantId,s.unitId),at=event.occurredAt;
  await Promise.all([
   db.collection('businessProfiles').doc(scopeId).create({...s,latestVersion:1}),
   db.collection('unitCapabilityAssignments').doc(scopeId).create({...s,latestVersion:1}),
   db.collection('subscriptions').doc(s.tenantId).create({id:s.tenantId,tenantId:s.tenantId,status:'ACTIVE',planCode:'BASIC',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:at,updatedAt:at})
  ]);
  expect(await worker.reserve(claimed!,{text:'Olá!',source:'GREETING',profileVersion:1},authorization,Date.now())).toBe('SUPPRESSED');
  expect((await db.collection('evolutionAttendanceOutbox').doc(old.id).get()).exists).toBe(false);
  await worker.finish(claimed!,'SUPPRESSED',Date.now());
  const next={...event,externalMessageId:'second_session',occurredAt:new Date().toISOString()};
  await store.persist(s,next.externalMessageId,next);
  const fresh=(await db.collection('evolutionInboundInbox').doc(attendanceIds(s,next).id).get()).data() as AttendanceJob;
  expect(fresh.sessionEpoch).toBe(secondEpoch);
  const active=await worker.claim(fresh,'new-work',Date.now());expect(active).not.toBeNull();
  expect(await worker.reserve(active!,{text:'Olá!',source:'GREETING',profileVersion:1},authorization,Date.now())).toBe('RESERVED');
  expect((await db.collection('evolutionAttendanceOutbox').doc(fresh.id).get()).get('sessionEpoch')).toBe(secondEpoch);
  await worker.finish(active!,'SENT',Date.now(),'new-session-fixture');
  expect((await binding.get()).get('outboundLeaseId')).toBe('');
 },60000);
 it('keeps Meta activation and Evolution acquisition mutually exclusive under a real same-unit race',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),meta=new FirestoreWhatsAppConnectionStore(),evo=new FirestoreEvolutionStore();
  for(let rep=1;rep<=3;rep++){
   const s={tenantId:'evo_race_'+randomUUID().replace(/-/g,''),unitId:'main'};
   const at=new Date().toISOString(),lease='race-'+randomUUID();
   const phoneNumberId='1'+BigInt('0x'+randomUUID().replace(/-/g,'').slice(0,16)).toString();
   const initial:WhatsAppConnection={...s,status:'DISABLED',phoneNumberId,wabaId:'123456789',version:1,createdAt:at,updatedAt:at};
   const ref=db.collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId));
   await ref.create({...s,instanceName:evolutionInstance(s.tenantId,s.unitId),status:'DISCONNECTED',leaseId:'',leaseUntil:0,updatedAt:at});
   await meta.write(initial,0);
   const [m,e]=await Promise.allSettled([meta.write({...initial,status:'ACTIVE',version:2},1),evo.acquire(s,lease,true,'connect')]);
   console.log('FIRESTORE_CHANNEL_RACE '+JSON.stringify({rep,meta:m.status,evolution:e.status,metaCode:m.status==='rejected'?m.reason?.code:undefined,evolutionCode:e.status==='rejected'?e.reason?.code:undefined}));
   expect([m,e].filter(r=>r.status==='fulfilled')).toHaveLength(1);
   const afterMeta=await meta.get(s.tenantId,s.unitId),afterEvo=(await ref.get()).data();
   expect((await db.collection('whatsappPhoneReservations').doc(phoneNumberId).get()).data()).toMatchObject({...s,phoneNumberId});
   if(m.status==='fulfilled'){
    expect(e).toMatchObject({status:'rejected',reason:{code:'EVOLUTION_META_ACTIVE_CONFLICT'}});
    expect(afterMeta).toMatchObject({status:'ACTIVE',version:2});
    expect(afterEvo).toMatchObject({status:'DISCONNECTED',leaseId:'',leaseUntil:0});
   }else{
    expect(m).toMatchObject({status:'rejected',reason:{code:'CHANNEL_EVOLUTION_ACTIVE_CONFLICT'}});
    expect(e.status).toBe('fulfilled');
    expect(afterMeta).toMatchObject({status:'DISABLED',version:1});
    expect(afterEvo).toMatchObject({status:'UNKNOWN',leaseId:lease});
   }
   expect(afterEvo?.ownerPhone).toBeUndefined();
  }
 },60000);
 it('allows simultaneous Meta and Evolution lifecycle changes on distinct units',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),meta=new FirestoreWhatsAppConnectionStore(),evo=new FirestoreEvolutionStore();
  const tenantId='evo_units_'+randomUUID().replace(/-/g,''),s={tenantId,unitId:'evolution'},m={tenantId,unitId:'meta'};
  const at=new Date().toISOString(),lease='units-'+randomUUID();
  const phoneNumberId='1'+BigInt('0x'+randomUUID().replace(/-/g,'').slice(0,16)).toString();
  const next:WhatsAppConnection={...m,status:'ACTIVE',phoneNumberId,wabaId:'123456789',version:1,createdAt:at,updatedAt:at};
  await settleConcurrent('distinct-units',[meta.write(next,0).then(()=>true),evo.acquire(s,lease,true,'connect')]);
  expect(await meta.get(m.tenantId,m.unitId)).toMatchObject({status:'ACTIVE',version:1});
  expect(await evo.get(s)).toMatchObject({status:'UNKNOWN',leaseId:lease});
  expect(await meta.get(s.tenantId,s.unitId)).toBeNull();
  expect(await evo.get(m)).toBeNull();
  expect((await db.collection('whatsappPhoneReservations').doc(phoneNumberId).get()).data()).toMatchObject({...m,phoneNumberId});
 },60000);
 it('finds expired leases behind active rows and quarantines only malformed jobs',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),now=Date.now(),s={tenantId:'evo_recover_'+randomUUID().replace(/-/g,''),unitId:'main'};
  const inbox=db.collection('evolutionInboundInbox');
  const event={externalMessageId:'expired',sender:'5511999999999',text:'Oi',occurredAt:new Date(now).toISOString()};
  const valid={...s,...event,...attendanceIds(s,event),receivedAt:event.occurredAt,state:'PROCESSING',claimId:'expired',leaseUntil:now-1000};
  const invalid=inbox.doc('000-invalid-'+s.tenantId);
  await Promise.all([
   ...Array.from({length:15},(_,i)=>inbox.doc('000-active-'+s.tenantId+'-'+i).create({state:'PROCESSING',leaseUntil:now+3600000})),
   inbox.doc(valid.id).create(valid),invalid.create({state:'PROCESSING',leaseUntil:now-2000})
  ]);
  const store=new FirestoreEvolutionAttendanceStore(db);
  await store.recover(now,10);
  expect((await inbox.doc(valid.id).get()).get('state')).toBe('RECEIVED');
  expect((await inbox.doc(valid.id).get()).get('nextAttemptAt')).toBe(now+3000);
  expect((await invalid.get()).get('state')).toBe('QUARANTINED');
 },60000);
 it('recovers only expired RESERVED while all traffic flags are off; never creates an outbound message',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),now=Date.now(),at=new Date(now).toISOString();
  const project='demo-atendevende-t10';
  const env={...process.env,EVOLUTION_PAIRING_ENABLED:'false',EVOLUTION_INBOUND_ENABLED:'false',
   EVOLUTION_ATTENDANCE_ENABLED:'false',ATENDEVENDE_PILOT_LIVE_ENABLED:'false',ATENDEVENDE_PILOT_GO_LIVE_APPROVED:'false'};
  const mk=async(expired:boolean,corrupt=false)=>{
   const s={tenantId:'evo_reserved_'+randomUUID().replace(/-/g,''),unitId:'main'};
   const event={externalMessageId:'reserved',sender:'5511999999999',text:'Oi',occurredAt:at};
   const j:AttendanceJob={...s,...event,...attendanceIds(s,event),receivedAt:at,state:'RESERVED',
    claimId:'claim-'+randomUUID(),leaseUntil:now+(expired?(corrupt?-10000:-1000):3600000)};
   const row=db.collection('evolutionInboundInbox').doc(j.id),out=db.collection('evolutionAttendanceOutbox').doc(j.id),
    binding=db.collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId)),
    conv=db.collection('conversations').doc(j.conversationId);
   await Promise.all([row.create(j),out.create({...s,jobId:j.id,claimId:j.claimId,
    conversationId:j.conversationId,customerId:j.customerId,recipient:j.sender,text:'Resposta fixture',
    payloadHash:attendanceHash(j.id,j.sender,'Resposta fixture'),status:'RESERVED',createdAt:at}),
    binding.create({...s,instanceName:j.instanceName,status:'CONNECTED',leaseId:'',leaseUntil:0,
     outboundLeaseId:j.claimId,outboundLeaseUntil:j.leaseUntil,updatedAt:at}),
    conv.create({id:j.conversationId,tenantId:s.tenantId,customerId:j.customerId,handlingMode:'AI',status:'OPEN',lastMessageAt:at})]);
   if(corrupt)await out.delete(); // fixture only: simulate missing durable reservation
   return {j,row,out,binding,conv};
  };
  const expired=await mk(true),active=await mk(false);
  const corrupt=await Promise.all(Array.from({length:10},()=>mk(true,true)));
  await expect(recoverEvolutionOnly('different-project',env,now)).rejects.toMatchObject({code:'EVOLUTION_RECOVERY_SCOPE_OR_FLAGS_INVALID'});
  for(const flag of ['EVOLUTION_PAIRING_ENABLED','EVOLUTION_INBOUND_ENABLED','EVOLUTION_ATTENDANCE_ENABLED','ATENDEVENDE_PILOT_LIVE_ENABLED','ATENDEVENDE_PILOT_GO_LIVE_APPROVED']){
   for(const value of ['true',undefined])await expect(recoverEvolutionOnly(project,{...env,[flag]:value},now)).rejects.toMatchObject({code:'EVOLUTION_RECOVERY_SCOPE_OR_FLAGS_INVALID'});
  }
  await expect(recoverEvolutionOnly(project,{...env,NODE_ENV:'development'},now)).rejects.toMatchObject({code:'EVOLUTION_RECOVERY_SCOPE_OR_FLAGS_INVALID'});
  expect((await expired.row.get()).get('state')).toBe('RESERVED');
  await settleConcurrent('reserved-recovery',[recoverEvolutionOnly(project,env,now),recoverEvolutionOnly(project,env,now)]);
  for(const x of corrupt){
   expect((await x.row.get()).data()).toMatchObject({state:'QUARANTINED',quarantineReason:'RECOVERY_OUTBOX_CONFLICT'});
   expect((await x.binding.get()).get('outboundLeaseId')).toBe(x.j.claimId);
   expect((await x.out.get()).exists).toBe(false);
  }
  expect((await expired.row.get()).data()).toMatchObject({state:'UNKNOWN',leaseUntil:0});
  expect((await expired.out.get()).get('status')).toBe('UNKNOWN');
  expect((await expired.out.get()).get('externalMessageId')).toBeUndefined();
  expect((await expired.binding.get()).data()).toMatchObject({outboundLeaseId:'',outboundLeaseUntil:0,status:'CONNECTED'});
  expect((await expired.conv.get()).get('handlingMode')).toBe('HANDOFF');
  expect((await active.row.get()).get('state')).toBe('RESERVED');
  expect((await active.out.get()).get('status')).toBe('RESERVED');
  expect((await active.binding.get()).get('outboundLeaseId')).toBe(active.j.claimId);
  const store=new FirestoreEvolutionAttendanceStore(db);
  expect(await store.claim(expired.j,'no-retry',now+1)).toBeNull();
  await recoverEvolutionOnly(project,env,now+1);
  expect((await expired.out.get()).get('status')).toBe('UNKNOWN');
  expect((await db.collection('messages').where('tenantId','==',expired.j.tenantId).get()).empty).toBe(true);
  expect((await db.collection('messages').where('tenantId','==',active.j.tenantId).get()).empty).toBe(true);
 },60000);
});
