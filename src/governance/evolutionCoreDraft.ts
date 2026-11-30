import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import type {Firestore,Transaction,DocumentSnapshot} from 'firebase-admin/firestore';
import type {Order} from '../orders/model';
import {stageOrderCreation} from '../orders/firestoreRepository';
import type {BusinessProfileRevision} from '../business/model';
import type {UnitCatalogRevision} from '../commerce/model';
import type {UnitFulfillmentSettings} from '../fulfillment/model';
import type {CapabilityAssignment} from '../capabilities/model';
import type {Subscription} from '../plans/model';
import {planAllows} from '../retail/plan';
import {foodOrderPreview,foodFulfillmentInScope} from '../channels/evolutionFoodOrderPreview';
import {attendanceHash,assertAttendanceJob,recentAttendance,validSessionEpoch,sameAttendanceSession,type AttendanceJob,type AttendanceReply,type AttendanceAuthorization} from '../channels/evolutionAttendance';
import {evolutionReconciliationPending,channelDocId} from '../channels/whatsappConnections';
import {evolutionCommercialRiskSignals} from './evolutionTrust';
import {inVerifiedSession} from '../channels/evolutionPairing';
import {machineDraftAllowed} from './service';
import {deny,receiptId,hashRequest,validateToolRequest} from './validation';
import type {AutonomyPolicy,ToolReceipt} from './model';
import {pilotLiveFeatureEnabled} from '../operations/pilotFlags';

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
  tx.create(receipt,record);tx.update(ref('conversations',j.conversationId),{coreDraftOrderId:orderId});
  return {...reply,text,coreDraft:{orderId,receiptId:id,orderVersion:order.version,policyVersion:policy!.version}};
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
