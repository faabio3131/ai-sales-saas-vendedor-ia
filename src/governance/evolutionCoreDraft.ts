import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import type {Firestore,Transaction,DocumentSnapshot} from 'firebase-admin/firestore';
import type {Order} from '../orders/model';
import {stageOrderCreation,stageOrderUpdate} from '../orders/firestoreRepository';
import {requireEvolutionConfirmation} from '../orders/evolutionEvidence';
import type {BusinessProfileRevision} from '../business/model';
import type {UnitCatalogRevision} from '../commerce/model';
import type {UnitFulfillmentSettings} from '../fulfillment/model';
import type {CapabilityAssignment} from '../capabilities/model';
import type {Subscription} from '../plans/model';
import {planAllows} from '../retail/plan';
import {foodOrderPreview,foodFulfillmentInScope} from '../channels/evolutionFoodOrderPreview';
import {attendanceHash,assertAttendanceJob,recentAttendance,validSessionEpoch,sameAttendanceSession,coreConfirmationCommand,type CoreConfirmationReservation,type AttendanceJob,type AttendanceReply,type AttendanceAuthorization} from '../channels/evolutionAttendance';
import {evolutionReconciliationPending,channelDocId} from '../channels/whatsappConnections';
import {evolutionCommercialRiskSignals} from './evolutionTrust';
import {inVerifiedSession} from '../channels/evolutionPairing';
import {machineDraftAllowed,machineConfirmAllowed} from './service';
import {deny,receiptId,hashRequest,validateToolRequest} from './validation';
import type {AutonomyPolicy,ToolReceipt} from './model';
import {pilotLiveFeatureEnabled} from '../operations/pilotFlags';
import {coreConfirmationPaymentText,prepareCorePayment,verifyCorePaymentReply,runCoreProductionRelease,releaseCoreProduction} from './evolutionCorePayment';
import type {ProductionAdapterRegistry} from '../fulfillment/model';
import type {OrderPaymentService} from '../orderPayments/service';
import {prepareCoreRecovery,runCoreRecovery} from './evolutionCoreRecovery';

function fail():never{return deny('AUTONOMY_CORE_AUTHORITY_CHANGED','CONFLICT');}
const money=(n:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n/100);
const scopeMatch=(v:{tenantId:string;unitId:string}|undefined,j:AttendanceJob)=>!!v&&v.tenantId===j.tenantId&&v.unitId===j.unitId;
function currentVersion(row:DocumentSnapshot,j:AttendanceJob,v:number){return row.get('tenantId')===j.tenantId&&row.get('unitId')===j.unitId&&row.get('latestVersion')===v&&Number.isSafeInteger(v)&&v>0;}
function liveRevision(v:BusinessProfileRevision|UnitCatalogRevision|undefined,j:AttendanceJob,version:number,now:string){
 return !!v&&scopeMatch(v,j)&&v.version===version&&typeof v.effectiveFrom==='string'&&v.effectiveFrom<=now&&(!v.expiresAt||v.expiresAt>now);
}
function serviceEmail(value:string,project:string){
 return /^[a-z][a-z0-9-]{4,29}$/.test(value.split('@')[0])&&value.endsWith('@'+project+'.iam.gserviceaccount.com')&&value.split('@').length===2;
}
function configured(env:NodeJS.ProcessEnv,j:AttendanceJob){
 return env.EVOLUTION_CORE_AUTONOMY_ENABLED==='true'&&env.EVOLUTION_PAIRING_ENABLED==='true'&&env.EVOLUTION_INBOUND_ENABLED==='true'&&env.EVOLUTION_ATTENDANCE_ENABLED==='true'&&env.ATENDEVENDE_PILOT_LIVE_ENABLED==='true'&&env.ATENDEVENDE_PILOT_GO_LIVE_APPROVED==='true'&&pilotLiveFeatureEnabled('WHATSAPP_OUTBOUND',j.tenantId,j.unitId,env);
}
export function coreDraftText(order:Order):string{
 const lines=order.lines.map(l=>{
  const choices=[l.size?.name,l.variant?.name,l.flavors?.map(f=>f.name).join(' / '),l.border?'borda '+l.border.name:undefined,l.addons?.length?'adicionais '+l.addons.map(a=>a.name).join(' / '):undefined,l.comboComponents?.length?l.comboComponents.map(c=>c.quantity+'× '+c.name).join(' / '):undefined].filter(Boolean);
  return l.quantity+'× '+l.name+(choices.length?' ('+choices.join(', ')+')':'')+' — '+money(l.totalMinor);
 });
 return ['Pedido nº '+order.orderNumber+' registrado como rascunho.',...lines,
  order.fulfillment.kind==='DELIVERY'?'Entrega: '+money(order.deliveryFeeMinor)+' — '+order.fulfillment.address:'Retirada: sem taxa',
  'Total: '+money(order.totalMinor),'Ainda não confirmado. Nenhuma cobrança ou preparação iniciada.',
  'Para confirmar, responda exatamente:', 'CONFIRMO PEDIDO '+order.id+' TOTAL '+order.totalMinor+' CENTAVOS'].join('\n');
}
export function coreConfirmedText(order:Order):string{
 return coreConfirmationPaymentText(order);
}
/** Only the private worker factory constructs this authority. No HTTP route,
 * arbitrary tool command, tenant context, human role or approval ID accepted. */
export class EvolutionCoreDraftAuthority{
 private constructor(private readonly principal:string,private readonly env:NodeJS.ProcessEnv){}
 static async fromWorkerEnvironment(env:NodeJS.ProcessEnv):Promise<EvolutionCoreDraftAuthority|null>{
  if(env.EVOLUTION_CORE_AUTONOMY_ENABLED!=='true')return null;
  const project=env.FIREBASE_PROJECT_ID??'',principal=env.EVOLUTION_CORE_SERVICE_IDENTITY??'',runtime=env.EVOLUTION_RUNTIME_IDENTITY??'';
  if(env.NODE_ENV!=='production'||env.FIRESTORE_EMULATOR_HOST||!project||env.EVOLUTION_CORE_PROJECT!==project||
   principal===runtime||!serviceEmail(principal,project)||!serviceEmail(runtime,project)||
   env.GOOGLE_APPLICATION_CREDENTIALS!=='/run/secrets/firebase/service-account.json'||
   env.GOOGLE_APPLICATION_CREDENTIALS!==process.env.GOOGLE_APPLICATION_CREDENTIALS||project!==process.env.FIREBASE_PROJECT_ID)fail();
  const fd=await open(env.GOOGLE_APPLICATION_CREDENTIALS,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=await fd.stat();if(!stat.isFile()||![0o400,0o600].includes(stat.mode&0o7777)||stat.size<100||stat.size>32768)fail();
   const bytes=await fd.readFile();
   try{const adc=JSON.parse(bytes.toString('utf8'));if(adc.type!=='service_account'||adc.client_email!==principal||adc.project_id!==project||typeof adc.private_key!=='string'||!adc.private_key)fail();}
   finally{bytes.fill(0);}
  }finally{await fd.close();}
  return new EvolutionCoreDraftAuthority(principal,env);
 }
 static forEmulator(env:NodeJS.ProcessEnv):EvolutionCoreDraftAuthority{
  if(process.env.NODE_ENV!=='test'||process.env.T10_FIRESTORE_EMULATOR!=='true'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10')fail();
  return new EvolutionCoreDraftAuthority('fixture-core@demo-atendevende-t10.iam.gserviceaccount.com',env);
 }
 /** Called by the existing attendance reservation transaction. All business
  * writes and the reserved message either commit together or none commit. */
 async stage(db:Firestore,tx:Transaction,j:AttendanceJob,reply:AttendanceReply,auth:AttendanceAuthorization,now:number):Promise<AttendanceReply|null>{
  if(!configured(this.env,j)||reply.source!=='APPROVED_CATALOG'||!auth.foodCatalog)return null;
  const at=new Date(now).toISOString(),preview=foodOrderPreview(j.text,auth.foodCatalog,auth.profile,auth.foodFulfillment,at);
  if(!preview||reply.text!==preview.text||reply.catalogVersion!==preview.catalogVersion||reply.fulfillmentVersion!==preview.fulfillmentVersion)return null;
  assertAttendanceJob(j);
  const key=channelDocId(j.tenantId,j.unitId),ref=(c:string,id:string)=>db.collection(c).doc(id);
  const [policyRow,subRow]=await Promise.all([tx.get(ref('governanceUnitPolicies',key)),tx.get(ref('subscriptions',j.tenantId))]);
  const policy=policyRow.data() as AutonomyPolicy|undefined,sub=subRow.data() as Subscription|undefined;
  if(!machineDraftAllowed(policy,j,preview.priced.totalMinor)||!planAllows(sub,j.tenantId,now,'AUTONOMOUS_SALES'))return null;
  if(!validSessionEpoch(j.sessionEpoch)||!j.claimId||!recentAttendance(j,now))fail();
  const profileRoot=ref('businessProfiles',key),catalogRoot=ref('unitCommerceCatalogs',key),capRoot=ref('unitCapabilityAssignments',key);
  const [inbox,conversation,message,binding,profilePointer,catPointer,capPointer,profileRow,catRow,capRow]=await Promise.all([
   tx.get(ref('evolutionInboundInbox',j.id)),tx.get(ref('conversations',j.conversationId)),tx.get(ref('messages',j.messageId)),tx.get(ref('merchantEvolutionConnections',key)),
   tx.get(profileRoot),tx.get(catalogRoot),tx.get(capRoot),tx.get(profileRoot.collection('versions').doc(String(auth.profile.version))),
   tx.get(catalogRoot.collection('versions').doc(String(preview.catalogVersion))),tx.get(capRoot.collection('versions').doc(String(auth.capabilityVersion)))]);
  if(inbox.get('provider')!=='EVOLUTION'||inbox.get('state')!=='PROCESSING'||inbox.get('claimId')!==j.claimId||!(inbox.get('leaseUntil')>now)||inbox.get('text')!==j.text||inbox.get('customerId')!==j.customerId||!sameAttendanceSession(inbox.get('sessionEpoch'),j.sessionEpoch)||
   !scopeMatch(inbox.data() as AttendanceJob,j)||inbox.get('conversationId')!==j.conversationId||inbox.get('messageId')!==j.messageId||
   conversation.get('tenantId')!==j.tenantId||conversation.get('customerId')!==j.customerId||conversation.get('channel')!=='WHATSAPP'||conversation.get('externalConversationId')!==j.conversationId||conversation.get('handlingMode')!=='AI'||conversation.get('status')!=='OPEN'||conversation.get('lastInboundMessageId')!==j.messageId||conversation.get('lastInboundAt')!==j.occurredAt||
   message.get('tenantId')!==j.tenantId||message.get('customerId')!==j.customerId||message.get('conversationId')!==j.conversationId||message.get('externalMessageId')!==j.id||message.get('text')!==j.text||message.get('occurredAt')!==j.occurredAt||message.get('senderType')!=='CUSTOMER'||message.get('direction')!=='INBOUND'||message.get('type')!=='TEXT'||
   binding.get('status')!=='CONNECTED'||binding.get('instanceName')!==j.instanceName||!sameAttendanceSession(binding.get('sessionEpoch'),j.sessionEpoch)||!inVerifiedSession(j.occurredAt,binding.get('sessionStartedAt'))||evolutionReconciliationPending(binding.get('reconciliationRequired'))||!(binding.get('leaseUntil')<=now)||binding.get('outboundLeaseId'))fail();
  if(!currentVersion(profilePointer,j,auth.profile.version)||!currentVersion(catPointer,j,preview.catalogVersion)||!currentVersion(capPointer,j,auth.capabilityVersion))fail();
  const profile=profileRow.data() as BusinessProfileRevision|undefined,catalog=catRow.data() as UnitCatalogRevision|undefined,cap=capRow.data() as CapabilityAssignment|undefined;
  if(!profile||!catalog||!liveRevision(profile,j,auth.profile.version,at)||!liveRevision(catalog,j,preview.catalogVersion,at)||
   profile.policy.prohibitUnverifiedClaims!==true||!profile.capabilityRegistry.capabilities.includes('FOOD_SERVICE')||
   !cap||!scopeMatch(cap,j)||cap.schemaVersion!==1||cap.version!==auth.capabilityVersion||cap.profileVersion!==profile.version||cap.templateId!=='FOOD_SERVICE_STD'||cap.templateVersion!==1||cap.vertical!=='FOOD_SERVICE'||cap.state!=='ENABLED_INTERNAL'||cap.operationMode!==profile.capabilityRegistry.operationMode||
   !['CORE_AI_ASSIST','CORE_CUSTOMERS','CORE_KNOWLEDGE','FOOD_ORDERING'].every(x=>cap.enabledCapabilities.includes(x as CapabilityAssignment['enabledCapabilities'][number])))fail();
  let settings:UnitFulfillmentSettings|undefined;
  if(preview.fulfillment.kind==='DELIVERY'){
   settings=(await tx.get(ref('unitFulfillmentSettings',key))).data() as UnitFulfillmentSettings|undefined;
   if(!cap.enabledCapabilities.includes('FOOD_DELIVERY')||!foodFulfillmentInScope(profile,settings)||settings.version!==preview.fulfillmentVersion)fail();
  }
  const canonical=foodOrderPreview(j.text,catalog,profile,settings,at);
  if(!canonical||canonical.text!==preview.text||canonical.priced.totalMinor!==preview.priced.totalMinor||!machineDraftAllowed(policy,j,canonical.priced.totalMinor))fail();
  if((await evolutionCommercialRiskSignals(db,j,tx)).length)fail();
  const current=conversation.get('coreDraftOrderId');
  if(current!==undefined){
   if(typeof current!=='string'||!/^order_[a-f0-9]{64}$/.test(current))fail();
   const prior=await tx.get(ref('orders',current));
   if(prior.get('tenantId')!==j.tenantId||prior.get('unitId')!==j.unitId||prior.get('customerId')!==j.customerId||!['CONFIRMED','CANCELLED'].includes(prior.get('status')))deny('AUTONOMY_ACTIVE_DRAFT_REQUIRES_REVIEW','CONFLICT');
  }
  const s={tenantId:j.tenantId,unitId:j.unitId},idem='core_draft_'+j.id;
  const command=validateToolRequest({tool:'ORDER_DRAFT',idempotencyKey:idem,payload:{customerId:j.customerId,expectedCatalogVersion:catalog.version,lines:canonical.lines,fulfillment:canonical.fulfillment}});
  const id=receiptId(s,idem),receipt=ref('governanceToolReceipts',id);
  if((await tx.get(receipt)).exists)fail(); // atomic receipt/outbox means a prior write cannot be safely reissued here
  const orderId='order_'+attendanceHash('core-draft',j.id),orderRef=ref('orders',orderId);
  if((await tx.get(orderRef)).exists)fail();
  const actor='service:'+this.principal;
  const draft:Order={...s,id:orderId,orderNumber:0,version:0,customerId:j.customerId,status:'DRAFT',currency:'BRL',catalogVersion:catalog.version,businessProfileVersion:profile.version,operationMode:profile.capabilityRegistry.operationMode,...canonical.priced,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED',createdBy:actor,createdAt:at,updatedAt:at};
  const fingerprint=hashRequest(s,command);
  const order=await stageOrderCreation(db,tx,draft,idem,fingerprint);
  if(order.id!==orderId||order.version!==1||order.status!=='DRAFT')fail();
  const text=coreDraftText(order);if(text.length>3500)fail();
  const record:ToolReceipt={...s,id,actorId:actor,actorKind:'SERVICE',servicePrincipal:this.principal,sourceEventId:j.id,sessionEpoch:j.sessionEpoch,tool:'ORDER_DRAFT',requestHash:fingerprint,idempotencyKey:idem,policyVersion:policy!.version,status:'COMPLETED',createdAt:at,updatedAt:at,result:{orderId,version:order.version,totalMinor:order.totalMinor,status:'DRAFT'}};
  tx.create(receipt,record);tx.update(ref('conversations',j.conversationId),{coreDraftOrderId:orderId,coreDraftEventId:j.id});
  return {...reply,text,coreDraft:{orderId,receiptId:id,orderVersion:order.version,policyVersion:policy!.version}};
 }

 /** Same canonical read set for the atomic mutation and the outbound fence. */
 private async confirmationSnapshot(db:Firestore,tx:Transaction,j:AttendanceJob,now:number,phase:'STAGE'|'SEND',capVersion:number){
  if(!configured(this.env,j)||!validSessionEpoch(j.sessionEpoch)||!j.claimId||!recentAttendance(j,now))fail();
  assertAttendanceJob(j);
  const cmd=coreConfirmationCommand(j.text);if(!cmd)fail();
  const at=new Date(now).toISOString(),s={tenantId:j.tenantId,unitId:j.unitId},key=channelDocId(j.tenantId,j.unitId),actor='service:'+this.principal,epoch=j.sessionEpoch;
  const ref=(c:string,id:string)=>db.collection(c).doc(id);
  const profileRoot=ref('businessProfiles',key),catalogRoot=ref('unitCommerceCatalogs',key),capRoot=ref('unitCapabilityAssignments',key);
  const [row,conv,inbox,binding,pol,sub,profilePointer,catPointer,capPointer]=await Promise.all([
   tx.get(ref('orders',cmd.orderId)),tx.get(ref('conversations',j.conversationId)),tx.get(ref('evolutionInboundInbox',j.id)),
   tx.get(ref('merchantEvolutionConnections',key)),tx.get(ref('governanceUnitPolicies',key)),tx.get(ref('subscriptions',j.tenantId)),
   tx.get(profileRoot),tx.get(catalogRoot),tx.get(capRoot)]);
  const order=row.data() as Order|undefined,policy=pol.data() as AutonomyPolicy|undefined;
  const source=conv.get('coreDraftEventId');
  if(!order||!scopeMatch(order,j)||order.id!==cmd.orderId||order.version!==(phase==='STAGE'?1:2)||order.status!==(phase==='STAGE'?'DRAFT':'CONFIRMED')||
   order.customerId!==j.customerId||order.createdBy!==actor||order.currency!=='BRL'||order.totalMinor!==cmd.totalMinor||
   order.paymentState!=='NOT_REQUESTED'||order.productionState!=='NOT_DISPATCHED'||order.deliveryState!=='NOT_STARTED'||
   !machineConfirmAllowed(policy,j,order.totalMinor)||!planAllows(sub.data() as Subscription|undefined,j.tenantId,now,'AUTONOMOUS_SALES')||
   conv.get('id')!==j.conversationId||conv.get('tenantId')!==j.tenantId||conv.get('customerId')!==j.customerId||conv.get('handlingMode')!=='AI'||conv.get('status')!=='OPEN'||
   conv.get('lastInboundMessageId')!==j.messageId||conv.get('lastInboundAt')!==j.occurredAt||conv.get('coreDraftOrderId')!==order.id||
   typeof source!=='string'||! /^[a-f0-9]{64}$/.test(source)||source===j.id||order.id!=='order_'+attendanceHash('core-draft',source)||
   inbox.get('provider')!=='EVOLUTION'||!scopeMatch(inbox.data() as AttendanceJob,j)||inbox.get('state')!==(phase==='STAGE'?'PROCESSING':'RESERVED')||
   inbox.get('claimId')!==j.claimId||!(inbox.get('leaseUntil')>now)||inbox.get('text')!==j.text||inbox.get('messageId')!==j.messageId||
   inbox.get('conversationId')!==j.conversationId||inbox.get('customerId')!==j.customerId||inbox.get('sender')!==j.sender||!sameAttendanceSession(inbox.get('sessionEpoch'),epoch)||
   !scopeMatch(binding.data() as AttendanceJob,j)||binding.get('status')!=='CONNECTED'||binding.get('instanceName')!==j.instanceName||
   !sameAttendanceSession(binding.get('sessionEpoch'),epoch)||!inVerifiedSession(j.occurredAt,binding.get('sessionStartedAt'))||
   evolutionReconciliationPending(binding.get('reconciliationRequired'))||!(binding.get('leaseUntil')<=now)||
   (phase==='STAGE'?!!binding.get('outboundLeaseId'):binding.get('outboundLeaseId')!==j.claimId||!(binding.get('outboundLeaseUntil')>now)))fail();
  const draftReceiptId=receiptId(s,'core_draft_'+source);
  const [oldJob,oldOut,oldReceipt,profileRow,catRow,capRow]=await Promise.all([
   tx.get(ref('evolutionInboundInbox',source)),tx.get(ref('evolutionAttendanceOutbox',source)),tx.get(ref('governanceToolReceipts',draftReceiptId)),
   tx.get(profileRoot.collection('versions').doc(String(order.businessProfileVersion))),tx.get(catalogRoot.collection('versions').doc(String(order.catalogVersion))),
   tx.get(capRoot.collection('versions').doc(String(capVersion)))]);
  const original=oldJob.data() as AttendanceJob|undefined,draftReceipt=oldReceipt.data() as ToolReceipt|undefined,
   profile=profileRow.data() as BusinessProfileRevision|undefined,catalog=catRow.data() as UnitCatalogRevision|undefined,cap=capRow.data() as CapabilityAssignment|undefined;
  const external=oldOut.get('externalMessageId'),sent=oldOut.get('updatedAt'),meta=oldOut.get('coreDraft');
  if(!original||!scopeMatch(original,j)||oldJob.get('provider')!=='EVOLUTION'||original.id!==source||original.state!=='SENT'||original.customerId!==j.customerId||
   original.conversationId!==j.conversationId||original.sender!==j.sender||original.instanceName!==j.instanceName||!sameAttendanceSession(original.sessionEpoch,epoch)||
   !inVerifiedSession(original.occurredAt,binding.get('sessionStartedAt'))||!recentAttendance(original,now)||
   !scopeMatch(oldOut.data() as AttendanceJob,j)||oldOut.get('jobId')!==source||oldOut.get('claimId')!==original.claimId||oldOut.get('conversationId')!==j.conversationId||
   oldOut.get('customerId')!==j.customerId||oldOut.get('recipient')!==j.sender||oldOut.get('status')!=='SENT'||oldOut.get('source')!=='APPROVED_CATALOG'||
   !sameAttendanceSession(oldOut.get('sessionEpoch'),epoch)||oldOut.get('text')!==coreDraftText(order)||oldOut.get('payloadHash')!==attendanceHash(source,j.sender,coreDraftText(order))||
   typeof external!=='string'||! /^[A-Za-z0-9_-]{1,200}$/.test(external)||typeof sent!=='string'||!Number.isFinite(Date.parse(sent))||
   oldJob.get('finishedAt')!==sent||Date.parse(j.occurredAt)<=Date.parse(sent)||Date.parse(j.receivedAt)<Date.parse(sent)||
   !meta||meta.orderId!==order.id||meta.receiptId!==draftReceiptId||meta.orderVersion!==1||
   !draftReceipt||!scopeMatch(draftReceipt,j)||draftReceipt.id!==draftReceiptId||draftReceipt.actorId!==actor||draftReceipt.actorKind!=='SERVICE'||draftReceipt.servicePrincipal!==this.principal||
   draftReceipt.sourceEventId!==source||draftReceipt.sessionEpoch!==epoch||draftReceipt.tool!=='ORDER_DRAFT'||draftReceipt.status!=='COMPLETED'||
   draftReceipt.idempotencyKey!=='core_draft_'+source||draftReceipt.policyVersion!==meta.policyVersion||draftReceipt.result?.orderId!==order.id||
   draftReceipt.result?.version!==1||draftReceipt.result?.totalMinor!==order.totalMinor||draftReceipt.result?.status!=='DRAFT'||
   draftReceipt.createdAt!==order.createdAt||!Number.isFinite(Date.parse(draftReceipt.createdAt))||Date.parse(sent)<Date.parse(draftReceipt.createdAt)||
   (phase==='STAGE'&&(order.updatedAt!==draftReceipt.createdAt||order.customerConfirmation!==undefined)))fail();
  assertAttendanceJob(original);
  const outboundId=attendanceHash(j.tenantId,j.unitId,'out',external);
  const outbound=await tx.get(ref('messages','evo_'+outboundId));
  if(outbound.get('id')!=='evo_'+outboundId||outbound.get('tenantId')!==j.tenantId||outbound.get('customerId')!==j.customerId||
   outbound.get('conversationId')!==j.conversationId||outbound.get('senderType')!=='AI'||outbound.get('direction')!=='OUTBOUND'||outbound.get('type')!=='TEXT'||
   outbound.get('externalMessageId')!==outboundId||outbound.get('idempotencyKey')!==source||outbound.get('occurredAt')!==sent||outbound.get('text')!==oldOut.get('text'))fail();
  if(!profile||!catalog||!currentVersion(profilePointer,j,order.businessProfileVersion)||!currentVersion(catPointer,j,order.catalogVersion)||
   !currentVersion(capPointer,j,capVersion)||!liveRevision(profile,j,order.businessProfileVersion,at)||!liveRevision(catalog,j,order.catalogVersion,at)||
   profile.policy.prohibitUnverifiedClaims!==true||!profile.capabilityRegistry.capabilities.includes('FOOD_SERVICE')||profile.capabilityRegistry.operationMode!==order.operationMode||
   oldOut.get('profileVersion')!==profile.version||oldOut.get('catalogVersion')!==catalog.version||
   !cap||!scopeMatch(cap,j)||cap.schemaVersion!==1||cap.version!==capVersion||cap.profileVersion!==profile.version||cap.templateId!=='FOOD_SERVICE_STD'||
   cap.templateVersion!==1||cap.vertical!=='FOOD_SERVICE'||cap.state!=='ENABLED_INTERNAL'||cap.operationMode!==order.operationMode||
   !['CORE_AI_ASSIST','CORE_CUSTOMERS','CORE_KNOWLEDGE','FOOD_ORDERING'].every(x=>cap.enabledCapabilities.includes(x as CapabilityAssignment['enabledCapabilities'][number])))fail();
  let settings:UnitFulfillmentSettings|undefined;
  if(order.fulfillment.kind==='DELIVERY'){
   settings=(await tx.get(ref('unitFulfillmentSettings',key))).data() as UnitFulfillmentSettings|undefined;
   if(!cap.enabledCapabilities.includes('FOOD_DELIVERY')||!foodFulfillmentInScope(profile,settings)||settings.version!==oldOut.get('fulfillmentVersion'))fail();
  }else if(order.fulfillment.kind!=='PICKUP'||oldOut.get('fulfillmentVersion')!==undefined)fail();
  const canonical=foodOrderPreview(original.text,catalog,profile,settings,at);
  if(!canonical||canonical.priced.totalMinor!==order.totalMinor||canonical.priced.subtotalMinor!==order.subtotalMinor||
   canonical.priced.discountMinor!==order.discountMinor||canonical.priced.deliveryFeeMinor!==order.deliveryFeeMinor||
   coreDraftText({...order,...canonical.priced})!==coreDraftText(order))fail();
  const originalCommand=validateToolRequest({tool:'ORDER_DRAFT',idempotencyKey:'core_draft_'+source,payload:{customerId:j.customerId,expectedCatalogVersion:catalog.version,lines:canonical.lines,fulfillment:canonical.fulfillment}});
  if(draftReceipt.requestHash!==hashRequest(s,originalCommand)||(await evolutionCommercialRiskSignals(db,j,tx)).length)fail();
  const evidenceRef='conversation:'+j.conversationId+':'+j.messageId;
  const confirmedAt=phase==='STAGE'?at:order.customerConfirmation?.at;
  if(!confirmedAt||!Number.isFinite(Date.parse(confirmedAt))||Date.parse(confirmedAt)<Date.parse(j.receivedAt))fail();
  if(phase==='SEND'&&(order.updatedAt!==confirmedAt||order.customerConfirmation?.kind!=='CUSTOMER_MESSAGE'||order.customerConfirmation?.evidenceRef!==evidenceRef||
   order.customerConfirmation?.totalMinor!==order.totalMinor||order.customerConfirmation?.verifiedBy!==actor))fail();
  const before:Order={...order,status:'DRAFT',version:1,updatedAt:draftReceipt.createdAt};
  const next:Order={...order,status:'CONFIRMED',version:2,updatedAt:confirmedAt,customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef,totalMinor:order.totalMinor,at:confirmedAt,verifiedBy:actor}};
  const command=validateToolRequest({tool:'ORDER_CONFIRM',idempotencyKey:'core_confirm_'+j.id,payload:{orderId:order.id,expectedVersion:1,confirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef,totalMinor:order.totalMinor}}});
  return {before,next,source,policy:policy!,command,actor,fulfillmentVersion:settings?.version};
 }
 async stageConfirm(db:Firestore,tx:Transaction,j:AttendanceJob,reply:AttendanceReply,auth:AttendanceAuthorization,now:number):Promise<AttendanceReply>{
  if(reply.source!=='CORE_CONFIRM'||reply.text!==''||!auth.foodCatalog||reply.catalogVersion!==auth.foodCatalog.version)fail();
  const v=await this.confirmationSnapshot(db,tx,j,now,'STAGE',auth.capabilityVersion);
  if(v.before.catalogVersion!==reply.catalogVersion||v.before.businessProfileVersion!==auth.profile.version||reply.profileVersion!==auth.profile.version)fail();
  const s={tenantId:j.tenantId,unitId:j.unitId},id=receiptId(s,v.command.idempotencyKey),receipt=db.collection('governanceToolReceipts').doc(id);
  if((await tx.get(receipt)).exists)fail();
  const order=await stageOrderUpdate(db,tx,v.next,1);
  const record:ToolReceipt={...s,id,actorId:v.actor,actorKind:'SERVICE',servicePrincipal:this.principal,sourceEventId:j.id,sessionEpoch:j.sessionEpoch,
   tool:'ORDER_CONFIRM',requestHash:hashRequest(s,v.command),idempotencyKey:v.command.idempotencyKey,policyVersion:v.policy.version,
   status:'COMPLETED',createdAt:order.updatedAt,updatedAt:order.updatedAt,result:{orderId:order.id,version:order.version,totalMinor:order.totalMinor,status:'CONFIRMED'}};
  tx.create(receipt,record);
  return {...reply,text:coreConfirmedText(order),...(v.fulfillmentVersion===undefined?{}:{fulfillmentVersion:v.fulfillmentVersion}),
   coreConfirm:{orderId:order.id,receiptId:id,orderVersion:order.version,policyVersion:v.policy.version,draftEventId:v.source,capabilityVersion:auth.capabilityVersion}};
 }
 async verifyConfirmSend(db:Firestore,j:AttendanceJob,raw:unknown,text:string,now:number):Promise<void>{
  if(!raw||typeof raw!=='object')fail();
  const m=raw as CoreConfirmationReservation,s={tenantId:j.tenantId,unitId:j.unitId};
  if(!Number.isSafeInteger(m.capabilityVersion)||m.capabilityVersion<1||m.orderVersion!==2||m.receiptId!==receiptId(s,'core_confirm_'+j.id))fail();
  await db.runTransaction(async tx=>{
   const v=await this.confirmationSnapshot(db,tx,j,now,'SEND',m.capabilityVersion);
   if(m.orderId!==v.next.id||m.draftEventId!==v.source||m.policyVersion!==v.policy.version||text!==coreConfirmedText(v.next))fail();
   const rec=(await tx.get(db.collection('governanceToolReceipts').doc(m.receiptId))).data() as ToolReceipt|undefined;
   if(!rec||!scopeMatch(rec,j)||rec.id!==m.receiptId||rec.actorId!==v.actor||rec.actorKind!=='SERVICE'||rec.servicePrincipal!==this.principal||
    rec.sourceEventId!==j.id||rec.sessionEpoch!==j.sessionEpoch||rec.tool!=='ORDER_CONFIRM'||rec.idempotencyKey!==v.command.idempotencyKey||
    rec.requestHash!==hashRequest(s,v.command)||rec.status!=='COMPLETED'||rec.policyVersion!==m.policyVersion||rec.createdAt!==v.next.updatedAt||
    rec.result?.orderId!==v.next.id||rec.result?.version!==2||rec.result?.totalMinor!==v.next.totalMinor||rec.result?.status!=='CONFIRMED')fail();
   await requireEvolutionConfirmation(tx,db,v.before,v.next);
  });
 }
 /** Payment execution is reachable only through this verified private worker.
  * The T04 service, not the conversational model, owns PSP IO. */
 async preparePayment(db:Firestore,j:AttendanceJob,reply:AttendanceReply,auth:AttendanceAuthorization,payments:Pick<OrderPaymentService,'createForService'>,now:number):Promise<AttendanceReply>{
  return prepareCorePayment(db,j,reply,auth,payments,this.principal,this.env,now);
 }
 /** Only the same private service can consume a scheduled release. */
 async releaseProduction(db:Firestore,id:string,adapters:ProductionAdapterRegistry,now:number){
  return releaseCoreProduction(db,id,adapters,this.principal,this.env,now);
 }
 async runProductionRelease(db:Firestore,adapters:ProductionAdapterRegistry,now:number,limit=10){
  return runCoreProductionRelease(db,adapters,this.principal,this.env,now,limit);
 }
 /** RECOVERY_PREPARE is server-side only; it has no outbound port. */
 async prepareRecovery(db:Firestore,opportunityId:string,now:number){
  return prepareCoreRecovery(db,opportunityId,this.principal,this.env,now);
 }
 async runRecovery(db:Firestore,now:number,limit=10){
  return runCoreRecovery(db,this.principal,this.env,now,limit);
 }
 async verifyPaymentReply(db:Firestore,tx:Transaction,j:AttendanceJob,raw:unknown,text:string,now:number,phase:'REPLY'|'SEND'):Promise<void>{
  return verifyCorePaymentReply(db,tx,j,raw,text,this.principal,this.env,now,phase);
 }
 async verifySend(db:Firestore,j:AttendanceJob,raw:unknown,text:string,now:number):Promise<void>{
  if(!configured(this.env,j)||!raw||typeof raw!=='object'||!validSessionEpoch(j.sessionEpoch))fail();
  const v=raw as NonNullable<AttendanceReply['coreDraft']>;
  const s={tenantId:j.tenantId,unitId:j.unitId},key=channelDocId(j.tenantId,j.unitId);
  if(v.orderId!=='order_'+attendanceHash('core-draft',j.id)||v.receiptId!==receiptId(s,'core_draft_'+j.id)||v.orderVersion!==1)fail();
  const get=(c:string,id:string)=>db.collection(c).doc(id).get();
  const [ord,rec,pol,sub,conv,pref]=await Promise.all([get('orders',v.orderId),get('governanceToolReceipts',v.receiptId),get('governanceUnitPolicies',key),get('subscriptions',j.tenantId),get('conversations',j.conversationId),get('evolutionContactPreferences',attendanceHash(j.tenantId,j.unitId,j.sender))]);
  const order=ord.data() as Order|undefined,receipt=rec.data() as ToolReceipt|undefined,policy=pol.data() as AutonomyPolicy|undefined;
  if(!order||!scopeMatch(order,j)||order.customerId!==j.customerId||order.version!==v.orderVersion||order.status!=='DRAFT'||order.createdBy!=='service:'+this.principal||coreDraftText(order)!==text||
   !receipt||!scopeMatch(receipt,j)||receipt.actorKind!=='SERVICE'||receipt.servicePrincipal!==this.principal||receipt.sourceEventId!==j.id||receipt.sessionEpoch!==j.sessionEpoch||receipt.tool!=='ORDER_DRAFT'||receipt.status!=='COMPLETED'||receipt.result?.orderId!==order.id||receipt.result?.totalMinor!==order.totalMinor||receipt.policyVersion!==v.policyVersion||
   policy?.version!==v.policyVersion||!machineDraftAllowed(policy,j,order.totalMinor)||!planAllows(sub.data() as Subscription|undefined,j.tenantId,now,'AUTONOMOUS_SALES')||
   conv.get('tenantId')!==j.tenantId||conv.get('customerId')!==j.customerId||conv.get('handlingMode')!=='AI'||conv.get('lastInboundMessageId')!==j.messageId||conv.get('coreDraftOrderId')!==order.id||pref.get('preference')==='OPT_OUT'||(await evolutionCommercialRiskSignals(db,j)).length)fail();
 }
}
