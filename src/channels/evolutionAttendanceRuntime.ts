import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {FirestoreBusinessProfileRepository} from '../business/firestoreRepository';
import {FirestoreUnitCatalogRepository} from '../commerce/firestoreRepository';
import {FirestoreFulfillmentSettingsRepository} from '../fulfillment/firestoreRepository';
import {foodFulfillmentInScope,foodOrderDeliveryRequested} from './evolutionFoodOrderPreview';
import {FirestoreCapabilityRepository} from '../capabilities/firestoreRepository';
import {CapabilityRegistryService} from '../capabilities/service';
import {FirestoreSubscriptionRepository} from '../plans/firestoreRepository';
import {FeatureEntitlementService} from '../plans/service';
import {pilotLiveFeatureEnabled,requirePilotLiveFeature} from '../operations/pilotFlags';
import {createRuntimeAIRouter} from '../ai/runtime';
import {channelDocId,channelError,evolutionReconciliationPending,FirestoreWhatsAppConnectionStore} from './whatsappConnections';
import {EvolutionV2Client,GoogleEvolutionVault} from './evolutionClient';
import {FirestoreEvolutionAttendanceStore} from './evolutionAttendanceStore';
import {FirestoreEvolutionContextReader} from './evolutionContext';
import type {EvolutionCoreDraftAuthority} from '../governance/evolutionCoreDraft';
import {createOrderPaymentRuntime} from '../orderPayments/runtime';
import {EvolutionAttendanceWorker,attendanceHash,assertAttendanceJob,recentAttendance,sameAttendanceSession,type AttendanceJob} from './evolutionAttendance';

/** Worker only. No HTTP endpoint can initiate a send or bypass the commercial gate. */
export function createEvolutionAttendanceRuntime(env:NodeJS.ProcessEnv=process.env,coreDraft?:EvolutionCoreDraftAuthority){
 const profiles=new FirestoreBusinessProfileRepository(),catalogs=new FirestoreUnitCatalogRepository(),fulfillments=new FirestoreFulfillmentSettingsRepository();
 const caps=new CapabilityRegistryService(new FirestoreCapabilityRepository(),profiles);
 const plans=new FeatureEntitlementService(new FirestoreSubscriptionRepository());
 const meta=new FirestoreWhatsAppConnectionStore();
 const db=getFirestore(ensureFirebaseAdminApp()),contextReader=new FirestoreEvolutionContextReader(db);
 const vault=new GoogleEvolutionVault();
 const client=new EvolutionV2Client(env.EVOLUTION_API_ORIGIN??'');
 const enabled=()=>env.EVOLUTION_PAIRING_ENABLED==='true'&&env.EVOLUTION_INBOUND_ENABLED==='true'&&
  env.EVOLUTION_ATTENDANCE_ENABLED==='true'&&env.ATENDEVENDE_PILOT_LIVE_ENABLED==='true'&&
  env.ATENDEVENDE_PILOT_GO_LIVE_APPROVED==='true';
 const binding=async(j:AttendanceJob,lease?:string)=>{
  assertAttendanceJob(j);
  const ref=db.collection('merchantEvolutionConnections').doc(channelDocId(j.tenantId,j.unitId));
  const b=await ref.get();
  if(b.get('tenantId')!==j.tenantId||b.get('unitId')!==j.unitId||b.get('instanceName')!==j.instanceName||
   b.get('status')!=='CONNECTED'||!sameAttendanceSession(b.get('sessionEpoch'),j.sessionEpoch)||evolutionReconciliationPending(b.get('reconciliationRequired'))||typeof b.get('ownerPhone')!=='string'||b.get('ownerPhone')===j.sender||
   (lease&&(b.get('leaseUntil')>Date.now()||b.get('outboundLeaseId')!==lease||b.get('outboundLeaseUntil')<=Date.now())))return null;
  const c=await vault.load(j.tenantId,j.unitId);
  if(!c||c.expectedOwnerPhone!==b.get('ownerPhone'))return null;
  const claim=await db.collection('evolutionPhoneReservations').doc(attendanceHash(c.expectedOwnerPhone)).get();
  if(claim.get('tenantId')!==j.tenantId||claim.get('unitId')!==j.unitId||
   claim.get('instanceName')!==j.instanceName||claim.get('ownerPhone')!==c.expectedOwnerPhone)return null;
  if((await meta.get(j.tenantId,j.unitId))?.status==='ACTIVE'||await client.state(c)!=='open'||
   await client.ownerPhone(c)!==c.expectedOwnerPhone)return null;
  if(env.PUBLIC_APP_URL!=='https://app.atendevendeia.com.br')return null;
  await client.verifyWebhook(c,env.PUBLIC_APP_URL+'/api/channels/webhooks/evolution/'+j.tenantId+'/'+j.unitId);
  return c;
 };
 return new EvolutionAttendanceWorker(new FirestoreEvolutionAttendanceStore(db,coreDraft),{
  enabled,
  ai:createRuntimeAIRouter(env),
  async authorize(j){
   if(!enabled()||!pilotLiveFeatureEnabled('WHATSAPP_OUTBOUND',j.tenantId,j.unitId,env)||
    !recentAttendance(j,Date.now()))return null;
   const ctx={tenantId:j.tenantId,userId:'service:evolution-attendance',role:'OPERATOR',requestId:j.id};
   const [profile,cap,customers,knowledge,canUse]=await Promise.all([
    profiles.effective(j.tenantId,j.unitId,new Date().toISOString()),
    caps.resolve(ctx,j.unitId,'CORE_AI_ASSIST'),caps.resolve(ctx,j.unitId,'CORE_CUSTOMERS'),
    caps.resolve(ctx,j.unitId,'CORE_KNOWLEDGE'),plans.canUse(j.tenantId,'AI_CHAT').catch((e:unknown)=>{
     if(['SUBSCRIPTION_INACTIVE','SUBSCRIPTION_OUT_OF_PERIOD'].includes((e as {code?:string})?.code??''))return false;throw e;
    })]);
   if(!profile||!cap.authorized||!customers.authorized||!knowledge.authorized||!cap.assignmentVersion||!canUse||
    !await binding(j))return null;
   const food=profile.capabilityRegistry.vertical==='FOOD_SERVICE'?await caps.resolve(ctx,j.unitId,'FOOD_ORDERING'):null;
   const catalog=food?.authorized&&food.assignmentVersion===cap.assignmentVersion?await catalogs.effective(j.tenantId,j.unitId,new Date().toISOString()):null;
   const scopedCatalog=catalog&&catalog.tenantId===j.tenantId&&catalog.unitId===j.unitId&&Number.isSafeInteger(catalog.version)&&catalog.version>0?catalog:null;
   const delivery=scopedCatalog&&foodOrderDeliveryRequested(j.text)?await caps.resolve(ctx,j.unitId,'FOOD_DELIVERY'):null;
   const settings=delivery?.authorized&&delivery.assignmentVersion===cap.assignmentVersion?await fulfillments.get(j.tenantId,j.unitId):null;
   return {profile,capabilityVersion:cap.assignmentVersion,...(scopedCatalog?{foodCatalog:scopedCatalog}:{}),...(foodFulfillmentInScope(profile,settings)?{foodFulfillment:settings}:{}),context:await contextReader.read(j,profile,Date.now())};
  },
  async preparePayment(j,reply,auth){
   if(!coreDraft||!await binding(j))throw channelError('EVOLUTION_CORE_AUTHORITY_REQUIRED');
   return coreDraft.preparePayment(db,j,reply,auth,createOrderPaymentRuntime().service,Date.now());
  },
  async send(j,text){
   if(!enabled())throw channelError('EVOLUTION_ATTENDANCE_DISABLED');
   requirePilotLiveFeature('WHATSAPP_OUTBOUND',j.tenantId,j.unitId,env);
   if(!j.claimId||!recentAttendance(j,Date.now()))throw channelError('EVOLUTION_ATTENDANCE_WINDOW_EXPIRED');
   const c=await binding(j,j.claimId);
   const out=await db.collection('evolutionAttendanceOutbox').doc(j.id).get();
   if(!c||out.get('status')!=='RESERVED'||out.get('claimId')!==j.claimId||
    out.get('tenantId')!==j.tenantId||out.get('unitId')!==j.unitId||out.get('recipient')!==j.sender||!sameAttendanceSession(out.get('sessionEpoch'),j.sessionEpoch)||
    out.get('payloadHash')!==attendanceHash(j.id,j.sender,text))throw channelError('EVOLUTION_ATTENDANCE_RESERVATION_INVALID');
   if(out.get('source')==='APPROVED_CATALOG'||out.get('source')==='CORE_CONFIRM'||out.get('source')==='CORE_PAYMENT'){
    const current=await catalogs.effective(j.tenantId,j.unitId,new Date().toISOString());
    if(!current||current.tenantId!==j.tenantId||current.unitId!==j.unitId||current.version!==out.get('catalogVersion'))throw channelError('EVOLUTION_ATTENDANCE_CATALOG_STALE');
   }
   if(out.get('fulfillmentVersion')!==undefined){
    const [settings,profile]=await Promise.all([fulfillments.get(j.tenantId,j.unitId),profiles.effective(j.tenantId,j.unitId,new Date().toISOString())]);
    if(!profile||profile.version!==out.get('profileVersion')||!foodFulfillmentInScope(profile,settings)||settings.version!==out.get('fulfillmentVersion'))
     throw channelError('EVOLUTION_ATTENDANCE_FULFILLMENT_STALE');
   }
   if(out.get('source')==='CORE_PAYMENT'||out.get('corePayment')!==undefined){
    if(!coreDraft||out.get('source')!=='CORE_PAYMENT'||out.get('corePayment')===undefined)throw channelError('EVOLUTION_CORE_AUTHORITY_REQUIRED');
    await db.runTransaction(tx=>coreDraft.verifyPaymentReply(db,tx,j,out.get('corePayment'),text,Date.now(),'SEND'));
   }
   if(out.get('source')==='CORE_CONFIRM'||out.get('coreConfirm')!==undefined){
    if(!coreDraft||out.get('source')!=='CORE_CONFIRM'||out.get('coreConfirm')===undefined)throw channelError('EVOLUTION_CORE_AUTHORITY_REQUIRED');
    await coreDraft.verifyConfirmSend(db,j,out.get('coreConfirm'),text,Date.now());
   }
   if(out.get('coreDraft')!==undefined){
    if(!coreDraft)throw channelError('EVOLUTION_CORE_AUTHORITY_REQUIRED');
    await coreDraft.verifySend(db,j,out.get('coreDraft'),text,Date.now());
   }
   if(out.get('memoryVersion')!==undefined){
    const profile=await profiles.effective(j.tenantId,j.unitId,new Date().toISOString());
    if(!profile||profile.version!==out.get('profileVersion'))throw channelError('EVOLUTION_ATTENDANCE_MEMORY_STALE');
    await contextReader.requireMemoryVersion(j,out.get('memoryVersion'),profile,Date.now());
   }
   const fence=await db.collection('merchantEvolutionConnections').doc(channelDocId(j.tenantId,j.unitId)).get();
   if(fence.get('outboundLeaseId')!==j.claimId||fence.get('outboundLeaseUntil')<=Date.now()||
    fence.get('status')!=='CONNECTED'||!sameAttendanceSession(fence.get('sessionEpoch'),j.sessionEpoch)||evolutionReconciliationPending(fence.get('reconciliationRequired'))||fence.get('leaseUntil')>Date.now())throw channelError('EVOLUTION_ATTENDANCE_RESERVATION_INVALID');
   return client.sendText(c,j.sender,text);
  },
 },randomUUID);
}
