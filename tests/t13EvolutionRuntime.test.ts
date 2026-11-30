import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createEvolutionAttendanceRuntime} from '../src/channels/evolutionAttendanceRuntime';
import {FirestoreEvolutionAttendanceStore} from '../src/channels/evolutionAttendanceStore';
import {FirestoreBusinessProfileRepository} from '../src/business/firestoreRepository';
import {FirestoreUnitCatalogRepository} from '../src/commerce/firestoreRepository';
import type {UnitCatalogRevision} from '../src/commerce/model';
import {FirestoreFulfillmentSettingsRepository} from '../src/fulfillment/firestoreRepository';
import type {UnitFulfillmentSettings} from '../src/fulfillment/model';
import {CapabilityRegistryService} from '../src/capabilities/service';
import {FeatureEntitlementService} from '../src/plans/service';
import {FirestoreWhatsAppConnectionStore,channelDocId} from '../src/channels/whatsappConnections';
import {EvolutionV2Client,GoogleEvolutionVault,evolutionInstance} from '../src/channels/evolutionClient';
import {attendanceHash,attendanceIds,type AttendanceJob,type CorePaymentReservation} from '../src/channels/evolutionAttendance';
import {EvolutionCoreDraftAuthority} from '../src/governance/evolutionCoreDraft';
import {OrderPaymentService} from '../src/orderPayments/service';
import type {CapabilityId} from '../src/capabilities/model';
import type {BusinessProfileRevision} from '../src/business/model';
const fake=vi.hoisted(()=>({
 docs:new Map<string,Record<string,unknown>>(),reads:vi.fn(),
 transaction:{fixture:'runtime-transaction-only'},
 runTransaction:vi.fn(async(callback:(tx:unknown)=>Promise<unknown>)=>callback(fake.transaction))
}));
vi.mock('firebase-admin/firestore',async importOriginal=>{
 const real=await importOriginal<typeof import('firebase-admin/firestore')>();
 return {...real,getFirestore:()=>({runTransaction:fake.runTransaction,collection:(name:string)=>({doc:(id:string)=>({
  get:async()=>{fake.reads(name,id);const row=fake.docs.get(name+'/'+id);return {get:(key:string)=>row?.[key]};}
 })})})};
});
vi.mock('../src/infrastructure/firebaseAdmin',async importOriginal=>{
 const real=await importOriginal<typeof import('../src/infrastructure/firebaseAdmin')>();
 return {...real,ensureFirebaseAdminApp:()=>({})};
});
const s={tenantId:'fixture-tenant',unitId:'main'},owner='5511987654321';
const key='merchantEvolutionConnections/'+channelDocId(s.tenantId,s.unitId);
const env:NodeJS.ProcessEnv={NODE_ENV:'production',EVOLUTION_PAIRING_ENABLED:'true',
 EVOLUTION_INBOUND_ENABLED:'true',EVOLUTION_ATTENDANCE_ENABLED:'true',
 ATENDEVENDE_PILOT_LIVE_ENABLED:'true',ATENDEVENDE_PILOT_GO_LIVE_APPROVED:'true',
 ATENDEVENDE_PILOT_ALLOWED_UNITS:JSON.stringify({[s.tenantId]:{[s.unitId]:['WHATSAPP_OUTBOUND']}}),
 PUBLIC_APP_URL:'https://app.atendevendeia.com.br',EVOLUTION_API_ORIGIN:'https://evolution-app.atendevendeia.com.br'};
function fixture(expiredFence=false,food=false,text='Oi'){
 const at=new Date().toISOString(),event={externalMessageId:'fixture-in',sender:'5511999999999',text,occurredAt:at};
 const job:AttendanceJob={...s,...event,...attendanceIds(s,event),receivedAt:at,state:'RECEIVED'};
 const profile:BusinessProfileRevision={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'fixture',
  identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:food?'FOOD_SERVICE':'OTHER',capabilities:food?['ORDERING','DELIVERY']:[],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},
  policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
 const catalog:UnitCatalogRevision={...s,version:1,currency:'BRL',effectiveFrom:at,createdAt:at,createdBy:'fixture',items:[{id:'meal',name:'Marmita',kind:'ITEM',active:true,priceMinor:2590}],deliveryZones:[{id:'centro',name:'Centro',active:true,feeMinor:600}],promotions:[]};
 const settings:UnitFulfillmentSettings={...s,version:1,operationMode:'NATIVE_OPERATIONS',postalRanges:[{zoneId:'centro',fromCep:'01001000',toCep:'01001999'}],prepMinutes:20,deliveryMinutes:15,pickupMinutes:5,activeOperations:0,createdBy:'owner',updatedAt:at};
 const readSettings=vi.spyOn(FirestoreFulfillmentSettingsRepository.prototype,'get').mockResolvedValue(settings);
 const readCatalog=vi.spyOn(FirestoreUnitCatalogRepository.prototype,'effective').mockResolvedValue(catalog);
 const cred={...s,instanceName:evolutionInstance(s.tenantId,s.unitId),apiKey:'A'.repeat(40),webhookToken:'B'.repeat(40),expectedOwnerPhone:owner};
 fake.docs.set(key,{...s,instanceName:cred.instanceName,status:'CONNECTED',ownerPhone:owner,leaseUntil:0,outboundLeaseId:''});
 fake.docs.set('evolutionPhoneReservations/'+attendanceHash(owner),{...s,instanceName:cred.instanceName,ownerPhone:owner});
 const store=FirestoreEvolutionAttendanceStore.prototype;
 const recover=vi.spyOn(store,'recover').mockResolvedValue(0);
 const pending=vi.spyOn(store,'pending').mockResolvedValue([job]);
 vi.spyOn(store,'claim').mockImplementation(async(j,claimId,now)=>({...j,claimId,leaseUntil:now+120000,state:'PROCESSING'}));
 const reserve=vi.spyOn(store,'reserve').mockImplementation(async(j,reply,_auth,now)=>{
  fake.docs.set(key,{...fake.docs.get(key),outboundLeaseId:j.claimId,outboundLeaseUntil:now+(expiredFence?-1:60000)});
  fake.docs.set('evolutionAttendanceOutbox/'+j.id,{...s,status:'RESERVED',claimId:j.claimId,recipient:j.sender,payloadHash:attendanceHash(j.id,j.sender,reply.text),source:reply.source,catalogVersion:reply.catalogVersion,fulfillmentVersion:reply.fulfillmentVersion,profileVersion:reply.profileVersion,corePayment:reply.corePayment});
  return 'RESERVED';
 });
 const finish=vi.spyOn(store,'finish').mockResolvedValue(undefined);
 vi.spyOn(store,'defer').mockResolvedValue(undefined);
 vi.spyOn(FirestoreBusinessProfileRepository.prototype,'effective').mockResolvedValue(profile);
 const resolve=vi.spyOn(CapabilityRegistryService.prototype,'resolve').mockImplementation(async(ctx,unitId,capability)=>({tenantId:ctx.tenantId,unitId,capability:capability as CapabilityId,authorized:true,status:'ALLOWED_INTERNAL',assignmentVersion:1,commercialGoLiveAuthorized:false}));
 const plan=vi.spyOn(FeatureEntitlementService.prototype,'canUse').mockResolvedValue(true);
 vi.spyOn(FirestoreWhatsAppConnectionStore.prototype,'get').mockResolvedValue(null);
 vi.spyOn(GoogleEvolutionVault.prototype,'load').mockResolvedValue(cred);
 const state=vi.spyOn(EvolutionV2Client.prototype,'state').mockResolvedValue('open');
 vi.spyOn(EvolutionV2Client.prototype,'ownerPhone').mockResolvedValue(owner);
 vi.spyOn(EvolutionV2Client.prototype,'verifyWebhook').mockResolvedValue(undefined);
 const send=vi.spyOn(EvolutionV2Client.prototype,'sendText').mockResolvedValue('fixture-out');
 return {recover,pending,finish,plan,send,resolve,readCatalog,catalog,reserve,settings,readSettings,state,job};
}
beforeEach(()=>{fake.docs.clear();fake.reads.mockClear();fake.runTransaction.mockClear();});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});
const paymentCommand='PAGAR PEDIDO order_'+'a'.repeat(64)+' TOTAL 2590 CENTAVOS VIA PIX';
const paymentProof:CorePaymentReservation={orderId:'order_'+'a'.repeat(64),paymentId:'opay_'+'b'.repeat(32),receiptId:'fixture-receipt',paymentVersion:2,policyVersion:1,capabilityVersion:1};
const paymentText='Pedido de teste — pagamento ainda não confirmado.';
function paymentAuthority(){
 // Exercise the private runtime composition using the existing test-only factory.
 // Real T04/T07 authorization and Firestore contention remain covered separately.
 vi.stubEnv('NODE_ENV','test');vi.stubEnv('T10_FIRESTORE_EMULATOR','true');
 vi.stubEnv('FIRESTORE_EMULATOR_HOST','127.0.0.1:8089');vi.stubEnv('FIREBASE_PROJECT_ID','demo-atendevende-t10');
 const authority=EvolutionCoreDraftAuthority.forEmulator({...env,NODE_ENV:'test'});
 const prepare=vi.spyOn(authority,'preparePayment').mockImplementation(async(_db,_j,reply)=>({...reply,text:paymentText,corePayment:paymentProof}));
 const verify=vi.spyOn(authority,'verifyPaymentReply').mockResolvedValue(undefined);
 const forbiddenNetwork=vi.spyOn(OrderPaymentService.prototype,'createForService').mockRejectedValue(Error('unexpected real payment call'));
 return {authority,prepare,verify,forbiddenNetwork};
}
describe('Evolution composed runtime (isolated ports)',()=>{
 it('never reads jobs or sends when any commercial flag is disabled',async()=>{
  const f=fixture();
  for(const flag of ['EVOLUTION_PAIRING_ENABLED','EVOLUTION_INBOUND_ENABLED','EVOLUTION_ATTENDANCE_ENABLED','ATENDEVENDE_PILOT_LIVE_ENABLED','ATENDEVENDE_PILOT_GO_LIVE_APPROVED']){
   const result=await createEvolutionAttendanceRuntime({...env,[flag]:'false'}).runOnce();
   expect(result.processed).toBe(0);
  }
  expect(f.pending).not.toHaveBeenCalled();expect(f.recover).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
 });
 it('uses approved scope, exact outbox hash and outbound fence before sending',async()=>{
  const f=fixture(),result=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(result.sent).toBe(1);expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls[0][1]).toBe('5511999999999');
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'SENT',expect.any(Number),'fixture-out');
 });
 it('suppresses inactive entitlement and disallowed tenant without calling provider send',async()=>{
  const f=fixture();
  f.plan.mockRejectedValue(Object.assign(new Error('inactive fixture'),{code:'SUBSCRIPTION_INACTIVE'}));
  const result=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(result.failed).toBe(0);expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'SUPPRESSED',expect.any(Number));
  f.finish.mockClear();
  await createEvolutionAttendanceRuntime({...env,ATENDEVENDE_PILOT_ALLOWED_UNITS:'{}'}).runOnce();
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'SUPPRESSED',expect.any(Number));expect(f.send).not.toHaveBeenCalled();
 });
 it('suppresses an explicitly paused or malformed reconciliation binding even with all global flags enabled',async()=>{
  const f=fixture();
  for(const value of [true,'invalid']){
   fake.docs.set(key,{...fake.docs.get(key),reconciliationRequired:value});
   const result=await createEvolutionAttendanceRuntime(env).runOnce();
   expect(result.sent).toBe(0);expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'SUPPRESSED',expect.any(Number));
  }
  expect(f.send).not.toHaveBeenCalled();
 });
 it('fails closed on a payment command without private core authority',async()=>{
  const f=fixture(false,true,'PAGAR PEDIDO order_'+'a'.repeat(64)+' TOTAL 2590 CENTAVOS VIA PIX');
  const result=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(result.failed).toBe(1);expect(f.reserve).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'HANDOFF',expect.any(Number));
 });
 it('delegates a payment command to private authority and verifies its exact proof in a fresh transaction before sending',async()=>{
  const f=fixture(false,true,paymentCommand),a=paymentAuthority();
  const result=await createEvolutionAttendanceRuntime(env,a.authority).runOnce();
  expect(result.sent).toBe(1);expect(result.failed).toBe(0);
  expect(a.prepare).toHaveBeenCalledOnce();
  expect(a.prepare).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({id:f.job.id}),expect.objectContaining({source:'CORE_PAYMENT',text:''}),expect.objectContaining({foodCatalog:f.catalog}),expect.any(OrderPaymentService),expect.any(Number));
  expect(a.verify).toHaveBeenCalledWith(expect.anything(),fake.transaction,expect.objectContaining({id:f.job.id}),paymentProof,paymentText,expect.any(Number),'SEND');
  expect(fake.runTransaction).toHaveBeenCalledOnce();
  expect(a.verify.mock.invocationCallOrder[0]).toBeLessThan(f.send.mock.invocationCallOrder[0]);
  expect(f.send).toHaveBeenCalledOnce();expect(f.send).toHaveBeenCalledWith(expect.anything(),f.job.sender,paymentText);
  expect(a.forbiddenNetwork).not.toHaveBeenCalled();
 });
 it('rechecks the provider binding before handing payment execution to private authority',async()=>{
  const f=fixture(false,true,paymentCommand),a=paymentAuthority();
  f.state.mockResolvedValueOnce('open').mockResolvedValueOnce('open').mockResolvedValueOnce('close');
  const result=await createEvolutionAttendanceRuntime(env,a.authority).runOnce();
  expect(result.failed).toBe(1);expect(a.prepare).not.toHaveBeenCalled();expect(a.verify).not.toHaveBeenCalled();
  expect(f.reserve).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();expect(a.forbiddenNetwork).not.toHaveBeenCalled();
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'HANDOFF',expect.any(Number));
 });
 it.each(['missing-proof','wrong-source','rejected-proof','transaction-failure'] as const)('fails closed after payment reservation: %s',async scenario=>{
  const f=fixture(false,true,paymentCommand),a=paymentAuthority(),original=f.reserve.getMockImplementation()!;
  f.reserve.mockImplementation(async(...args)=>{
   const result=await original(...args),path='evolutionAttendanceOutbox/'+f.job.id;
   const out=fake.docs.get(path)!;
   if(scenario==='missing-proof')delete out.corePayment;
   if(scenario==='wrong-source')out.source='APPROVED_CATALOG';
   return result;
  });
  if(scenario==='rejected-proof')a.verify.mockRejectedValueOnce(Error('fixture stale authority'));
  if(scenario==='transaction-failure')fake.runTransaction.mockRejectedValueOnce(Error('fixture Firestore failure'));
  const result=await createEvolutionAttendanceRuntime(env,a.authority).runOnce();
  expect(result.uncertain).toBe(1);expect(f.send).not.toHaveBeenCalled();
  expect(a.prepare).toHaveBeenCalledOnce();expect(a.forbiddenNetwork).not.toHaveBeenCalled();
  if(scenario==='rejected-proof')expect(a.verify).toHaveBeenCalledOnce();
  else expect(a.verify).not.toHaveBeenCalled();
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'UNKNOWN',expect.any(Number));
 });
 it('rejects payment metadata grafted onto a greeting without private authority',async()=>{
  const f=fixture(),original=f.reserve.getMockImplementation()!;
  f.reserve.mockImplementation(async(...args)=>{
   const result=await original(...args);
   fake.docs.get('evolutionAttendanceOutbox/'+f.job.id)!.corePayment=paymentProof;
   return result;
  });
  const result=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(result.uncertain).toBe(1);expect(f.send).not.toHaveBeenCalled();
  expect(fake.runTransaction).not.toHaveBeenCalled();
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'UNKNOWN',expect.any(Number));
 });
 it('routes explicit confirmation to the guarded store and refuses an unproven outbound reservation',async()=>{
  const f=fixture(false,true,'CONFIRMO PEDIDO order_'+'a'.repeat(64)+' TOTAL 2590 CENTAVOS');
  const result=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining(s),expect.objectContaining({source:'CORE_CONFIRM',text:'',catalogVersion:1}),expect.anything(),expect.any(Number));
  expect(f.send).not.toHaveBeenCalled();expect(result.uncertain).toBe(1);
 });
 it('uses the authorized unit catalog across classification, reservation and final send',async()=>{
  const f=fixture(false,true,'cardápio');
  const r=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(r.sent).toBe(1);
  expect(f.readCatalog).toHaveBeenCalledTimes(3);
  expect(f.readCatalog.mock.calls.every(x=>x[0]===s.tenantId&&x[1]===s.unitId)).toBe(true);
  expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining(s),expect.objectContaining({source:'APPROVED_CATALOG',catalogVersion:1}),expect.objectContaining({foodCatalog:f.catalog}),expect.any(Number));
  expect(f.send.mock.calls[0][2]).toContain('25,90');
 });
 it('suppresses catalog access when the food capability is denied or has a different assignment version',async()=>{
  for(const mismatch of [false,true]){
   const f=fixture(false,true,'cardápio');
   const original=f.resolve.getMockImplementation()!;
   f.resolve.mockImplementation(async(...args)=>{
    const cap=await original(...args);
    return args[2]==='FOOD_ORDERING'?{...cap,authorized:mismatch,assignmentVersion:mismatch?2:1}:cap;
   });
   const r=await createEvolutionAttendanceRuntime(env).runOnce();
   expect(r.sent).toBe(0);expect(r.handoff).toBe(1);
   expect(f.readCatalog).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
   vi.restoreAllMocks();fake.docs.clear();
  }
 });
 it('rejects absent or foreign catalog at authorization, and detects a revision change before reservation',async()=>{
  for(const scenario of ['missing','foreign','changed'] as const){
   const f=fixture(false,true,'cardápio');
   if(scenario==='missing')f.readCatalog.mockResolvedValue(null);
   if(scenario==='foreign')f.readCatalog.mockResolvedValue({...f.catalog,tenantId:'foreign'});
   if(scenario==='changed')f.readCatalog.mockResolvedValueOnce(f.catalog).mockResolvedValue({...f.catalog,version:2});
   const r=await createEvolutionAttendanceRuntime(env).runOnce();
   expect(r.sent).toBe(0);expect(f.reserve).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
   if(scenario==='changed')expect(f.finish).not.toHaveBeenCalled();
   else expect(r.handoff).toBe(1);
   vi.restoreAllMocks();fake.docs.clear();
  }
 });
 it('never sends reserved prices after the catalog expires, changes or returns outside its unit',async()=>{
  for(const scenario of ['expired','changed','foreign'] as const){
   const f=fixture(false,true,'cardápio');
   f.readCatalog.mockResolvedValueOnce(f.catalog).mockResolvedValueOnce(f.catalog)
    .mockResolvedValueOnce(scenario==='expired'?null:scenario==='changed'?{...f.catalog,version:2}:{...f.catalog,unitId:'foreign'});
   const r=await createEvolutionAttendanceRuntime(env).runOnce();
   expect(f.reserve).toHaveBeenCalledTimes(1);expect(f.send).not.toHaveBeenCalled();
   expect(r.uncertain).toBe(1);
   expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'UNKNOWN',expect.any(Number));
   vi.restoreAllMocks();fake.docs.clear();
  }
 });
 it('computes a delivery preview with current catalog and delivery capability, without creating an order',async()=>{
  const f=fixture(false,true,'quero 2 Marmita para entrega em Rua Teste 123 CEP 01001000');
  const r=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(r.sent).toBe(1);
  expect(f.send.mock.calls[0][2]).toContain('57,80');
  expect(f.send.mock.calls[0][2]).toContain('ainda não registrado');
  expect(f.readSettings).toHaveBeenCalledTimes(3);
  expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining(s),expect.objectContaining({fulfillmentVersion:1,catalogVersion:1}),expect.objectContaining({foodFulfillment:f.settings}),expect.any(Number));
 });
 it('blocks delivery preview on missing capability, foreign settings or changed revision',async()=>{
  for(const scenario of ['denied','assignment','missing','foreign','before','after'] as const){
   const f=fixture(false,true,'quero 2 Marmita para entrega em Rua Teste 123 CEP 01001000');
   if(scenario==='denied'||scenario==='assignment'){
    const original=f.resolve.getMockImplementation()!;
    f.resolve.mockImplementation(async(...args)=>{const cap=await original(...args);return args[2]==='FOOD_DELIVERY'?{...cap,authorized:scenario==='assignment',assignmentVersion:scenario==='assignment'?2:1}:cap;});
   }
   if(scenario==='missing')f.readSettings.mockResolvedValue(null);
   if(scenario==='foreign')f.readSettings.mockResolvedValue({...f.settings,unitId:'foreign'});
   if(scenario==='before')f.readSettings.mockResolvedValueOnce(f.settings).mockResolvedValue({...f.settings,version:2});
   if(scenario==='after')f.readSettings.mockResolvedValueOnce(f.settings).mockResolvedValueOnce(f.settings).mockResolvedValue({...f.settings,version:2});
   const r=await createEvolutionAttendanceRuntime(env).runOnce();
   expect(r.sent).toBe(0);expect(f.send).not.toHaveBeenCalled();
   if(scenario==='after')expect(r.uncertain).toBe(1);
   else expect(f.reserve).not.toHaveBeenCalled();
   vi.restoreAllMocks();fake.docs.clear();
  }
 });
 it('fails closed on expired outbound fencing and never retries an uncertain send',async()=>{
  const f=fixture(true),result=await createEvolutionAttendanceRuntime(env).runOnce();
  expect(result.uncertain).toBe(1);expect(f.send).not.toHaveBeenCalled();
  expect(f.finish).toHaveBeenCalledWith(expect.objectContaining(s),'UNKNOWN',expect.any(Number));
 });
});
