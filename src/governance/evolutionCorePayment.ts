import {isDeepStrictEqual} from 'node:util';
import type {Firestore,Transaction,DocumentSnapshot} from 'firebase-admin/firestore';
import type {Order} from '../orders/model';
import {requireEvolutionConfirmation,evolutionCustomerPhone} from '../orders/evolutionEvidence';
import type {OrderPayment,OrderPaymentMethod} from '../orderPayments/model';
import type {OrderPaymentService} from '../orderPayments/service';
import {stageOrderPaymentReservation} from '../orderPayments/firestoreRepository';
import type {BusinessProfileRevision} from '../business/model';
import type {UnitCatalogRevision} from '../commerce/model';
import type {CapabilityAssignment} from '../capabilities/model';
import type {UnitFulfillmentSettings} from '../fulfillment/model';
import type {Subscription} from '../plans/model';
import {foodOrderPreview,foodFulfillmentInScope} from '../channels/evolutionFoodOrderPreview';
import {attendanceHash,assertAttendanceJob,corePaymentCommand,coreConfirmationCommand,recentAttendance,sameAttendanceSession,validSessionEpoch,
 type AttendanceJob,type AttendanceAuthorization,type AttendanceReply,type CorePaymentReservation} from '../channels/evolutionAttendance';
import {channelDocId,evolutionReconciliationPending} from '../channels/whatsappConnections';
import {inVerifiedSession} from '../channels/evolutionPairing';
import {verifiedEvolutionReceipt} from '../channels/evolutionMemoryEvidence';
import {evolutionCommercialRiskSignals} from './evolutionTrust';
import {pilotLiveFeatureEnabled} from '../operations/pilotFlags';
import {planAllows} from '../retail/plan';
import {merchantConnectionBindingHash} from '../payments/resolver';
import type {MerchantProviderConnection} from '../payments/connections';
import {providerDescriptor} from '../payments/providerCatalog';
import type {PaymentMethodsConfig} from '../payments/methods';
import {machinePaymentAllowed,machineProductionAllowed} from './service';
import {prepareProductionRelease} from '../fulfillment/service';
import {stageProductionRelease} from '../fulfillment/firestoreRepository';
import type {ProductionAdapterRegistry} from '../fulfillment/model';
import {deny,hashRequest,receiptId,validateToolRequest} from './validation';
import type {AutonomyPolicy,ToolReceipt} from './model';

const online=(method:OrderPaymentMethod)=>['PIX','PAYMENT_LINK','CHECKOUT'].includes(method);
function fail():never{return deny('AUTONOMY_CORE_PAYMENT_AUTHORITY_CHANGED','CONFLICT');}
const money=(n:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n/100);
const scope=(j:AttendanceJob)=>({tenantId:j.tenantId,unitId:j.unitId});
const scoped=(v:{tenantId:string;unitId:string}|undefined,j:AttendanceJob)=>!!v&&v.tenantId===j.tenantId&&v.unitId===j.unitId;
const revision=(p:DocumentSnapshot,v:{tenantId:string;unitId:string;version:number;effectiveFrom:string;expiresAt?:string}|undefined,j:AttendanceJob,n:number,at:string)=>
 !!v&&scoped(v,j)&&p.get('tenantId')===j.tenantId&&p.get('unitId')===j.unitId&&p.get('latestVersion')===n&&Number.isSafeInteger(n)&&n>0&&v.version===n&&
 typeof v.effectiveFrom==='string'&&v.effectiveFrom<=at&&(!v.expiresAt||v.expiresAt>at);
const allowed=(env:NodeJS.ProcessEnv,j:AttendanceJob,method:OrderPaymentMethod)=>
 env.EVOLUTION_CORE_AUTONOMY_ENABLED==='true'&&env.EVOLUTION_PAIRING_ENABLED==='true'&&env.EVOLUTION_INBOUND_ENABLED==='true'&&
 env.EVOLUTION_ATTENDANCE_ENABLED==='true'&&env.ATENDEVENDE_PILOT_LIVE_ENABLED==='true'&&env.ATENDEVENDE_PILOT_GO_LIVE_APPROVED==='true'&&
 pilotLiveFeatureEnabled('WHATSAPP_OUTBOUND',j.tenantId,j.unitId,env)&&(!online(method)||pilotLiveFeatureEnabled('ONLINE_PAYMENT_CREATE',j.tenantId,j.unitId,env));
function legacyConfirmationText(order:Order){
 return 'Pedido nº '+order.orderNumber+' confirmado. Total: '+money(order.totalMinor)+'. Nenhuma cobrança ou preparação foi iniciada.';
}
export function coreConfirmationPaymentText(order:Order):string{
 return legacyConfirmationText(order)+'\nPara solicitar pagamento, responda exatamente: PAGAR PEDIDO '+order.id+' TOTAL '+order.totalMinor+
 ' CENTAVOS VIA <MODALIDADE>. Substitua <MODALIDADE> por uma opção habilitada pela empresa: PIX, PAYMENT_LINK, CHECKOUT, PIX_MANUAL, CARD_ON_DELIVERY ou CASH_ON_DELIVERY. A disponibilidade será verificada antes de gerar o pagamento.';
}
function validManualPixKey(key:unknown):key is string{
 return typeof key==='string'&&key.length<=140&&/^(?:\+55[1-9][0-9]{9,10}|[0-9]{11}|[0-9]{14}|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(key);
}
interface MethodBinding {provider:string;hash:string;manualPixKey?:string;}
async function methodBinding(db:Firestore,tx:Transaction,j:AttendanceJob,method:OrderPaymentMethod,order:Order):Promise<MethodBinding>{
 if(online(method)){
  const prefs=await tx.get(db.collection('merchantPaymentPreferences').doc(j.tenantId));
  const id=prefs.get('preferredProviderId');
  if(prefs.get('tenantId')!==j.tenantId||typeof id!=='string'||providerDescriptor(id)?.status!=='ADAPTER_IMPLEMENTED')fail();
  const c=(await tx.get(db.collection('merchantPaymentConnections').doc(j.tenantId+'__'+id))).data() as MerchantProviderConnection|undefined;
  if(!c||c.tenantId!==j.tenantId||c.providerId!==id||c.status!=='ACTIVE'||!c.recipientId||!c.credentialRef)fail();
  return {provider:id,hash:merchantConnectionBindingHash(c!)};
 }
 const settings=(await tx.get(db.collection('paymentMethodSettings').doc(j.tenantId))).data() as PaymentMethodsConfig|undefined;
 if(!settings||settings.tenantId!==j.tenantId)fail();
 if(method==='PIX_MANUAL'){
  if(settings!.pixManualEnabled!==true||!validManualPixKey(settings!.pixKey))fail();
  return {provider:'OFFLINE',hash:attendanceHash('offline',method,settings!.pixKey!),manualPixKey:settings!.pixKey};
 }
 if(order.fulfillment.kind!=='DELIVERY'||(method==='CARD_ON_DELIVERY'?settings!.cardOnDeliveryEnabled:settings!.cashOnDeliveryEnabled)!==true)fail();
 return {provider:'OFFLINE',hash:attendanceHash('offline',method)};
}
function paymentText(order:Order,p:OrderPayment,b:MethodBinding,now:number):string{
 const header='Pedido nº '+order.orderNumber+' — total '+money(order.totalMinor)+'.';
 if(p.status==='CONFIRMED'){
  if(!online(p.method)||p.verificationSource!=='PSP_GET'||!p.providerPaymentId||!p.confirmedAt||!Number.isFinite(Date.parse(p.confirmedAt)))fail();
  return header+' Pagamento confirmado por consulta ao provedor. Nenhuma preparação foi liberada por esta operação.';
 }
 if(p.status!=='PENDING')fail();
 if(p.expiresAt!==undefined&&(!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=now))fail();
 const pending='\nPagamento ainda não confirmado. Aguardamos a verificação; nenhuma preparação foi liberada por esta operação.';
 if(p.method==='PIX'){
  if(!p.providerPaymentId||typeof p.pixCode!=='string'||!/^000201[\x20-\x7e]{6,2000}$/.test(p.pixCode))fail();
  return header+'\nPix copia e cola:\n'+p.pixCode+pending;
 }
 if(p.method==='PAYMENT_LINK'||p.method==='CHECKOUT'){
  if(!p.providerPaymentId||typeof p.paymentUrl!=='string'||p.paymentUrl.length>2048||/\s/.test(p.paymentUrl))fail();
  let url:URL;try{url=new URL(p.paymentUrl!);}catch{return fail();}
  if(url.protocol!=='https:'||!url.hostname||url.username||url.password)fail();
  return header+'\nLink de pagamento: '+p.paymentUrl+pending;
 }
 if(p.provider!=='OFFLINE'||p.providerPaymentId)fail();
 if(p.method==='PIX_MANUAL'){
  if(!b.manualPixKey)fail();
  return header+'\nPix manual — chave cadastrada pela empresa: '+b.manualPixKey+'\nO comprovante deve ser conferido pela equipe.'+pending;
 }
 return header+'\nForma selecionada: '+(p.method==='CARD_ON_DELIVERY'?'cartão na entrega':'dinheiro na entrega')+'.'+pending;
}

type Phase='NEW'|'RESERVED'|'REPLY'|'SEND'|'RELEASE';
/** Fresh reads under the same transaction as reservation; repeated before PSP
 * dispatch and before outbound reservation/send. No provider network IO here. */
async function snapshot(db:Firestore,tx:Transaction,j:AttendanceJob,principal:string,env:NodeJS.ProcessEnv,now:number,phase:Phase,capVersion:number){
 const command=corePaymentCommand(j.text);
 if(!command||!allowed(env,j,command.method)||!validSessionEpoch(j.sessionEpoch)||!j.claimId||!recentAttendance(j,now))fail();
 assertAttendanceJob(j);
 const s=scope(j),key=channelDocId(j.tenantId,j.unitId),at=new Date(now).toISOString(),actor='service:'+principal;
 const ref=(c:string,id:string)=>db.collection(c).doc(id);
 const profileRoot=ref('businessProfiles',key),catalogRoot=ref('unitCommerceCatalogs',key),capRoot=ref('unitCapabilityAssignments',key);
 const [row,conv,inbox,message,binding,customer,pol,sub,pr,cr,ar]=await Promise.all([
  tx.get(ref('orders',command!.orderId)),tx.get(ref('conversations',j.conversationId)),tx.get(ref('evolutionInboundInbox',j.id)),
  tx.get(ref('messages',j.messageId)),tx.get(ref('merchantEvolutionConnections',key)),tx.get(ref('customers',j.customerId)),
  tx.get(ref('governanceUnitPolicies',key)),tx.get(ref('subscriptions',j.tenantId)),tx.get(profileRoot),tx.get(catalogRoot),tx.get(capRoot)]);
 const order=row.data() as Order|undefined,policy=pol.data() as AutonomyPolicy|undefined;
 const o=order!,p=policy!,cmd=command!,confirmation=o?.customerConfirmation;
 const version=phase==='NEW'?2:phase==='RESERVED'?3:4;
 if(!o||!scoped(o,j)||o.id!==cmd.orderId||o.customerId!==j.customerId||o.createdBy!==actor||o.status!=='CONFIRMED'||(phase==='RELEASE'?o.version<4||!Number.isSafeInteger(o.version):o.version!==version)||
  o.currency!=='BRL'||o.totalMinor!==cmd.totalMinor||o.productionState!=='NOT_DISPATCHED'||o.deliveryState!=='NOT_STARTED'||
  (phase==='NEW'?o.paymentState!=='NOT_REQUESTED':phase==='RESERVED'?o.paymentState!=='PENDING':!['PENDING','CONFIRMED'].includes(o.paymentState))||
  !confirmation||confirmation.kind!=='CUSTOMER_MESSAGE'||confirmation.totalMinor!==o.totalMinor||confirmation.verifiedBy!==actor||
  !(phase==='RELEASE'?machineProductionAllowed(policy,j,o.totalMinor):machinePaymentAllowed(policy,j,o.totalMinor))||!planAllows(sub.data() as Subscription|undefined,j.tenantId,now,'AUTONOMOUS_SALES'))fail();
 const live=verifiedEvolutionReceipt(inbox.data(),j,j.sessionEpoch!);
 if(!live||live.id!==j.id||live.instanceName!==j.instanceName||live.sender!==j.sender||live.externalMessageId!==j.externalMessageId||
  live.conversationId!==j.conversationId||live.messageId!==j.messageId||live.text!==j.text||live.occurredAt!==j.occurredAt||live.receivedAt!==j.receivedAt||
  live.claimId!==j.claimId||(phase==='RELEASE'?live.state!=='SENT':!(Number(live.leaseUntil)>now)||live.state!==(phase==='SEND'?'RESERVED':'PROCESSING'))||
  evolutionCustomerPhone(j,customer.data())!==j.sender||
  conv.get('id')!==j.conversationId||conv.get('tenantId')!==j.tenantId||conv.get('customerId')!==j.customerId||conv.get('channel')!=='WHATSAPP'||
  conv.get('externalConversationId')!==j.conversationId||conv.get('status')!=='OPEN'||conv.get('handlingMode')!=='AI'||
  conv.get('lastInboundMessageId')!==j.messageId||conv.get('lastInboundAt')!==j.occurredAt||conv.get('coreDraftOrderId')!==o.id||
  message.get('id')!==j.messageId||message.get('tenantId')!==j.tenantId||message.get('customerId')!==j.customerId||
  message.get('conversationId')!==j.conversationId||message.get('externalMessageId')!==j.id||message.get('senderType')!=='CUSTOMER'||
  message.get('direction')!=='INBOUND'||message.get('type')!=='TEXT'||message.get('text')!==j.text||message.get('occurredAt')!==j.occurredAt||
  !scoped(binding.data() as AttendanceJob,j)||binding.get('status')!=='CONNECTED'||binding.get('instanceName')!==j.instanceName||
  !sameAttendanceSession(binding.get('sessionEpoch'),j.sessionEpoch)||!inVerifiedSession(j.occurredAt,binding.get('sessionStartedAt'))||
  evolutionReconciliationPending(binding.get('reconciliationRequired'))||!(binding.get('leaseUntil')<=now)||
  (phase==='SEND'?binding.get('outboundLeaseId')!==j.claimId||!(binding.get('outboundLeaseUntil')>now):!!binding.get('outboundLeaseId')))fail();
 // Verify the previous confirmation against the private ingress, then require
 // its exact T07 receipt, sent outbox and outbound message. CRM alone is not proof.
 const proof=/^conversation:(evo_[a-f0-9]{64}):(evo_[a-f0-9]{64})$/.exec(confirmation!.evidenceRef);
 const draftEvent=conv.get('coreDraftEventId');
 if(!proof||proof[1]!==j.conversationId||typeof draftEvent!=='string'||!/^[a-f0-9]{64}$/.test(draftEvent)||o.id!=='order_'+attendanceHash('core-draft',draftEvent))fail();
 const [cm,original,profileRow,catRow,capRow]=await Promise.all([
  tx.get(ref('messages',proof![2])),tx.get(ref('evolutionInboundInbox',draftEvent)),
  tx.get(profileRoot.collection('versions').doc(String(o.businessProfileVersion))),
  tx.get(catalogRoot.collection('versions').doc(String(o.catalogVersion))),tx.get(capRoot.collection('versions').doc(String(capVersion)))]);
 const confirmationEvent=cm.get('externalMessageId');
 if(typeof confirmationEvent!=='string'||!/^[a-f0-9]{64}$/.test(confirmationEvent)||confirmationEvent===j.id)fail();
 const confirmId=receiptId(s,'core_confirm_'+confirmationEvent);
 const [ci,co,rr]=await Promise.all([tx.get(ref('evolutionInboundInbox',confirmationEvent)),tx.get(ref('evolutionAttendanceOutbox',confirmationEvent)),tx.get(ref('governanceToolReceipts',confirmId))]);
 const cj=verifiedEvolutionReceipt(ci.data(),j,j.sessionEpoch!),rec=rr.data() as ToolReceipt|undefined;
 const out=co.data(),sent=co.get('updatedAt'),external=co.get('externalMessageId'),meta=co.get('coreConfirm');
 const cc=cj&&coreConfirmationCommand(cj.text);
 if(!cj||!cc||cc.orderId!==o.id||cc.totalMinor!==o.totalMinor||cj.id!==confirmationEvent||cj.messageId!==proof![2]||
  cj.state!=='SENT'||cj.sender!==j.sender||cj.conversationId!==j.conversationId||cj.instanceName!==j.instanceName||!recentAttendance(cj,now)||
  !out||!scoped(out as AttendanceJob,j)||out.status!=='SENT'||out.source!=='CORE_CONFIRM'||out.jobId!==cj.id||out.claimId!==cj.claimId||
  out.customerId!==j.customerId||out.conversationId!==j.conversationId||out.recipient!==j.sender||!sameAttendanceSession(out.sessionEpoch,j.sessionEpoch)||
  (out.text!==coreConfirmationPaymentText(o)&&out.text!==legacyConfirmationText(o))||out.payloadHash!==attendanceHash(cj.id,j.sender,out.text)||
  typeof sent!=='string'||!Number.isFinite(Date.parse(sent))||ci.get('finishedAt')!==sent||
  !Number.isFinite(Date.parse(confirmation!.at))||Date.parse(sent)<Date.parse(confirmation!.at)||Date.parse(j.occurredAt)<=Date.parse(sent)||Date.parse(j.receivedAt)<Date.parse(sent)||
  typeof external!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(external)||
  !meta||meta.orderId!==o.id||meta.receiptId!==confirmId||meta.orderVersion!==2||meta.draftEventId!==draftEvent||
  !rec||!scoped(rec,j)||rec.id!==confirmId||rec.actorKind!=='SERVICE'||rec.actorId!==actor||rec.servicePrincipal!==principal||
  rec.tool!=='ORDER_CONFIRM'||rec.status!=='COMPLETED'||rec.sourceEventId!==cj.id||rec.sessionEpoch!==j.sessionEpoch||
  rec.idempotencyKey!=='core_confirm_'+cj.id||rec.policyVersion!==meta.policyVersion||rec.createdAt!==confirmation!.at||
  rec.result?.orderId!==o.id||rec.result?.totalMinor!==o.totalMinor||rec.result?.version!==2||rec.result?.status!=='CONFIRMED')fail();
 const expectedConfirm=validateToolRequest({tool:'ORDER_CONFIRM',idempotencyKey:'core_confirm_'+confirmationEvent,payload:{orderId:o.id,expectedVersion:1,
  confirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:confirmation!.evidenceRef,totalMinor:o.totalMinor}}});
 if(rec!.requestHash!==hashRequest(s,expectedConfirm))fail();
 const outboundId=attendanceHash(j.tenantId,j.unitId,'out',external);
 const om=await tx.get(ref('messages','evo_'+outboundId));
 if(om.get('id')!=='evo_'+outboundId||om.get('tenantId')!==j.tenantId||om.get('customerId')!==j.customerId||om.get('conversationId')!==j.conversationId||
  om.get('senderType')!=='AI'||om.get('direction')!=='OUTBOUND'||om.get('type')!=='TEXT'||om.get('externalMessageId')!==outboundId||
  om.get('idempotencyKey')!==confirmationEvent||om.get('occurredAt')!==sent||om.get('text')!==out!.text)fail();
 const profile=profileRow.data() as BusinessProfileRevision|undefined,catalog=catRow.data() as UnitCatalogRevision|undefined,cap=capRow.data() as CapabilityAssignment|undefined;
 if(!profile||!catalog||!revision(pr,profile,j,o.businessProfileVersion,at)||!revision(cr,catalog,j,o.catalogVersion,at)||
  profile.policy.prohibitUnverifiedClaims!==true||profile.capabilityRegistry.vertical!=='FOOD_SERVICE'||profile.capabilityRegistry.operationMode!==o.operationMode||
  ar.get('tenantId')!==j.tenantId||ar.get('unitId')!==j.unitId||ar.get('latestVersion')!==capVersion||!Number.isSafeInteger(capVersion)||capVersion<1||
  !cap||!scoped(cap,j)||cap.schemaVersion!==1||cap.version!==capVersion||cap.profileVersion!==profile.version||cap.templateId!=='FOOD_SERVICE_STD'||
  cap.templateVersion!==1||cap.vertical!=='FOOD_SERVICE'||cap.state!=='ENABLED_INTERNAL'||cap.operationMode!==o.operationMode||
  !['CORE_AI_ASSIST','CORE_CUSTOMERS','CORE_KNOWLEDGE','FOOD_ORDERING'].every(x=>cap.enabledCapabilities.includes(x as CapabilityAssignment['enabledCapabilities'][number])))fail();
 let settings:UnitFulfillmentSettings|undefined;
 if(o.fulfillment.kind==='DELIVERY'){
  settings=(await tx.get(ref('unitFulfillmentSettings',key))).data() as UnitFulfillmentSettings|undefined;
  if(!cap!.enabledCapabilities.includes('FOOD_DELIVERY')||!foodFulfillmentInScope(profile!,settings)||settings!.version!==out!.fulfillmentVersion)fail();
 }else if(o.fulfillment.kind!=='PICKUP'||out!.fulfillmentVersion!==undefined)fail();
 const draft=verifiedEvolutionReceipt(original.data(),j,j.sessionEpoch!);
 if(!draft||draft.id!==draftEvent||draft.state!=='SENT'||draft.sender!==j.sender||draft.conversationId!==j.conversationId)fail();
 const priced=foodOrderPreview(draft!.text,catalog!,profile!,settings,at)?.priced;
 if(!priced||!isDeepStrictEqual(priced.lines,o.lines)||!isDeepStrictEqual(priced.fulfillment,o.fulfillment)||priced.subtotalMinor!==o.subtotalMinor||
  priced.discountMinor!==o.discountMinor||priced.deliveryFeeMinor!==o.deliveryFeeMinor||priced.totalMinor!==o.totalMinor||
  !isDeepStrictEqual(priced.appliedPromotion,o.appliedPromotion))fail();
 await requireEvolutionConfirmation(tx,db,{...o,status:'DRAFT',version:1,updatedAt:o.createdAt},o);
 if((await evolutionCommercialRiskSignals(db,j,tx)).length)fail();
 const b=await methodBinding(db,tx,j,cmd.method,o);
 // Mercado Pago needs a payer email. Use only the scoped, persisted customer;
 // never manufacture an address or accept it in the conversational command.
 const email=b.provider==='MERCADOPAGO'?customer.get('email'):undefined;
 if(b.provider==='MERCADOPAGO'&&(typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))fail();
 const payerEmail=typeof email==='string'?email:undefined;
 const request=validateToolRequest({tool:'PAYMENT_CREATE',idempotencyKey:'core_pay_'+j.id,payload:{orderId:o.id,method:cmd.method,...(payerEmail?{payerEmail}:{})}});
 return {order:o,policy:p,binding:b,request,actor,confirmationEvent,capVersion,receiptId:receiptId(s,request.idempotencyKey),method:cmd.method,payerEmail,profile:profile!,catalog:catalog!,capability:cap!,fulfillment:settings};
}
type PaymentSnapshot=Awaited<ReturnType<typeof snapshot>>;
function resultOf(v:PaymentSnapshot,p:OrderPayment){
 return {orderId:v.order.id,paymentId:p.id,version:p.version,totalMinor:p.amountMinor,status:p.status,method:p.method,
  bindingHash:v.binding.hash,confirmationEventId:v.confirmationEvent,capabilityVersion:v.capVersion};
}
function checkPayment(v:PaymentSnapshot,p:OrderPayment|undefined,phase:'RESERVED'|'FINAL'){
 if(!p||p.tenantId!==v.order.tenantId||p.unitId!==v.order.unitId||p.orderId!==v.order.id||p.customerId!==v.order.customerId||
  p.createdBy!==v.actor||p.idempotencyKey!==v.request.idempotencyKey||p.amountMinor!==v.order.totalMinor||p.currency!=='BRL'||p.method!==v.method||
  p.provider!==v.binding.provider||(online(v.method)?p.merchantBindingHash!==v.binding.hash:p.merchantBindingHash!==undefined)||
  (phase==='RESERVED'?p.version!==1||p.status!=='CREATION_RESERVED':p.version!==2||!['PENDING','CONFIRMED'].includes(p.status)||v.order.paymentState!==p.status))fail();
 return p!;
}
function checkReceipt(v:PaymentSnapshot,j:AttendanceJob,principal:string,rec:ToolReceipt|undefined,p:OrderPayment,state:'RESERVED'|'COMPLETED'){
 if(!rec||!scoped(rec,j)||rec.id!==v.receiptId||rec.actorKind!=='SERVICE'||rec.actorId!==v.actor||rec.servicePrincipal!==principal||
  rec.tool!=='PAYMENT_CREATE'||rec.status!==state||rec.sourceEventId!==j.id||rec.sessionEpoch!==j.sessionEpoch||
  rec.policyVersion!==v.policy.version||rec.idempotencyKey!==v.request.idempotencyKey||rec.requestHash!==hashRequest(scope(j),v.request)||
  !isDeepStrictEqual(rec.result,resultOf(v,p)))fail();
 return rec!;
}
function checkSameAuthority(before:PaymentSnapshot,after:PaymentSnapshot){
 if(before.order.id!==after.order.id||before.policy.version!==after.policy.version||before.binding.hash!==after.binding.hash||
  before.binding.provider!==after.binding.provider||before.confirmationEvent!==after.confirmationEvent||before.method!==after.method||before.payerEmail!==after.payerEmail)fail();
}
/** Private T07/T04 saga. Exactly one reservation precedes external creation.
 * A failed/ambiguous creation, interruption, or revoked authority never retries
 * the PSP or fabricates a payment message. Existing recovery quarantines it. */
export async function prepareCorePayment(db:Firestore,j:AttendanceJob,reply:AttendanceReply,auth:AttendanceAuthorization,
 payments:Pick<OrderPaymentService,'createForService'>,principal:string,env:NodeJS.ProcessEnv,now:number):Promise<AttendanceReply>{
 if(reply.source!=='CORE_PAYMENT'||reply.text!==''||!auth.foodCatalog||reply.catalogVersion!==auth.foodCatalog.version||reply.profileVersion!==auth.profile.version)fail();
 const initial=await db.runTransaction(tx=>snapshot(db,tx,j,principal,env,now,'NEW',auth.capabilityVersion));
 if(initial.order.catalogVersion!==reply.catalogVersion||initial.order.businessProfileVersion!==reply.profileVersion)fail();
 const s=scope(j),r=db.collection('governanceToolReceipts').doc(initial.receiptId);
 const paymentRef=(id:string)=>db.collection('orderPayments').doc(id);
 let ownedPaymentId:string|undefined;
 try{
  const result=await payments.createForService(s,initial.order.id,{method:initial.method,idempotencyKey:initial.request.idempotencyKey,...(initial.payerEmail?{payerEmail:initial.payerEmail}:{})},{
   actorId:initial.actor,
   reserve:async draft=>{
    const reservation=await db.runTransaction(async tx=>{
    const v=await snapshot(db,tx,j,principal,env,Date.now(),'NEW',auth.capabilityVersion);
    checkSameAuthority(initial,v);checkPayment(v,draft,'RESERVED');
    if((await tx.get(r)).exists)fail();
    const reserved=await stageOrderPaymentReservation(db,tx,draft);
    if(!reserved.created)fail();
    const rec:ToolReceipt={...s,id:v.receiptId,actorKind:'SERVICE',actorId:v.actor,servicePrincipal:principal,sourceEventId:j.id,sessionEpoch:j.sessionEpoch,
     tool:'PAYMENT_CREATE',requestHash:hashRequest(s,v.request),idempotencyKey:v.request.idempotencyKey,policyVersion:v.policy.version,
     status:'RESERVED',createdAt:draft.createdAt,updatedAt:draft.createdAt,result:resultOf(v,draft)};
    tx.create(r,rec);return reserved;
    });
    ownedPaymentId=reservation.payment.id;
    return reservation;
   },
   beforeDispatch:record=>db.runTransaction(async tx=>{
    const v=await snapshot(db,tx,j,principal,env,Date.now(),'RESERVED',auth.capabilityVersion);
    checkSameAuthority(initial,v);
    const p=checkPayment(v,(await tx.get(paymentRef(record.id))).data() as OrderPayment|undefined,'RESERVED');
    if(!isDeepStrictEqual(p,record))fail();
    checkReceipt(v,j,principal,(await tx.get(r)).data() as ToolReceipt|undefined,p,'RESERVED');
   }),
  });
  return await db.runTransaction(async tx=>{
   const v=await snapshot(db,tx,j,principal,env,Date.now(),'REPLY',auth.capabilityVersion);
   checkSameAuthority(initial,v);
   const p=checkPayment(v,(await tx.get(paymentRef(result.id))).data() as OrderPayment|undefined,'FINAL');
   if(!isDeepStrictEqual(result,p))fail();
   const prior=(await tx.get(r)).data() as ToolReceipt|undefined;
   checkReceipt(v,j,principal,prior,{...p,version:1,status:'CREATION_RESERVED'},'RESERVED');
   const text=paymentText(v.order,p,v.binding,Date.now());
   if(text.length>3500)fail();
   tx.set(r,{...prior!,status:'COMPLETED',updatedAt:new Date().toISOString(),result:resultOf(v,p),productionReleaseState:'PENDING',productionReleaseDueAt:Date.now()});
   return {...reply,text,corePayment:{orderId:v.order.id,paymentId:p.id,receiptId:v.receiptId,paymentVersion:p.version,policyVersion:v.policy.version,capabilityVersion:v.capVersion}};
  });
 }catch{
  // A stale RESERVED receipt is also quarantined by the existing T07 worker.
  // Never erase a committed payment, issue a second request or expose PSP errors.
  try{await db.runTransaction(async tx=>{
   const rec=(await tx.get(r)).data() as ToolReceipt|undefined;
   if(ownedPaymentId&&rec?.result?.paymentId===ownedPaymentId&&scoped(rec,j)&&rec.id===initial.receiptId&&rec.actorKind==='SERVICE'&&rec.actorId===initial.actor&&rec.servicePrincipal===principal&&
    rec.sourceEventId===j.id&&rec.sessionEpoch===j.sessionEpoch&&rec.tool==='PAYMENT_CREATE'&&rec.status==='RESERVED'&&
    rec.requestHash===hashRequest(s,initial.request))tx.set(r,{...rec,status:'REVIEW_REQUIRED',updatedAt:new Date().toISOString(),failureCode:'AUTONOMY_PAYMENT_REQUIRES_RECONCILIATION'});
  });}catch{/* durable reservation remains for recovery */}
  return fail();
 }
}
export async function verifyCorePaymentReply(db:Firestore,tx:Transaction,j:AttendanceJob,raw:unknown,text:string,principal:string,env:NodeJS.ProcessEnv,now:number,phase:'REPLY'|'SEND'){
 if(!raw||typeof raw!=='object')fail();
 const m=raw as CorePaymentReservation;
 if(!Number.isSafeInteger(m.capabilityVersion)||m.capabilityVersion<1||m.paymentVersion!==2||typeof m.paymentId!=='string'||!/^opay_[a-f0-9]{32}$/.test(m.paymentId))fail();
 const v=await snapshot(db,tx,j,principal,env,now,phase,m.capabilityVersion);
 if(m.orderId!==v.order.id||m.receiptId!==v.receiptId||m.policyVersion!==v.policy.version)fail();
 const p=checkPayment(v,(await tx.get(db.collection('orderPayments').doc(m.paymentId))).data() as OrderPayment|undefined,'FINAL');
 if(p.id!==m.paymentId||text!==paymentText(v.order,p,v.binding,now))fail();
 checkReceipt(v,j,principal,(await tx.get(db.collection('governanceToolReceipts').doc(m.receiptId))).data() as ToolReceipt|undefined,p,'COMPLETED');
}

const terminalDue=Number.MAX_SAFE_INTEGER;
type ReleaseOutcome='RELEASED'|'WAITING'|'REVIEW'|'STALE';
const releaseId=(s:{tenantId:string;unitId:string},event:string)=>receiptId(s,'core_release_'+event);
function validReleaseSource(rec:ToolReceipt|undefined,id:string,principal:string):rec is ToolReceipt{
 return !!rec&&rec.id===id&&rec.tool==='PAYMENT_CREATE'&&rec.status==='COMPLETED'&&rec.actorKind==='SERVICE'&&
  rec.actorId==='service:'+principal&&rec.servicePrincipal===principal&&typeof rec.sourceEventId==='string'&&/^[a-f0-9]{64}$/.test(rec.sourceEventId)&&
  rec.idempotencyKey==='core_pay_'+rec.sourceEventId&&receiptId({tenantId:rec.tenantId,unitId:rec.unitId},rec.idempotencyKey)===id&&validSessionEpoch(rec.sessionEpoch)&&
  rec.productionReleaseState==='PENDING'&&Number.isSafeInteger(rec.productionReleaseDueAt)&&!!rec.result;
}
/** Consume the durable PAYMENT_CREATE receipt; no new client command or PSP IO.
 * Any waiting state is bounded by the original authenticated service window.
 * Existing T06 outbox exclusively owns the external dispatch and ACK. */
export async function releaseCoreProduction(db:Firestore,id:string,adapters:ProductionAdapterRegistry,principal:string,env:NodeJS.ProcessEnv,now:number):Promise<ReleaseOutcome>{
 if(!/^[a-f0-9]{64}$/.test(id)||env.EVOLUTION_CORE_AUTONOMY_ENABLED!=='true'||env.EVOLUTION_ATTENDANCE_ENABLED!=='true')return 'STALE';
 const source=db.collection('governanceToolReceipts').doc(id);
 const preliminary=(await source.get()).data() as ToolReceipt|undefined;
 if(!validReleaseSource(preliminary,id,principal)||preliminary.productionReleaseDueAt!>now)return 'STALE';
 // Read-only connector readiness occurs outside Firestore. Match the exact
 // configuration again in the release transaction; never dispatch from here.
 const config=(await db.collection('unitFulfillmentSettings').doc(channelDocId(preliminary.tenantId,preliminary.unitId)).get()).data() as UnitFulfillmentSettings|undefined;
 let readyConnector:string|undefined;
 if(config?.operationMode==='INTEGRATED_OPERATIONS'&&config.connectorId){
  const adapter=adapters.get(config.connectorId);
  if(adapter?.schemaVersion===1&&adapter.id===config.connectorId&&await adapter.readiness(preliminary.tenantId,preliminary.unitId))readyConnector=config.connectorId;
 }
 return db.runTransaction(async tx=>{
  const rec=(await tx.get(source)).data() as ToolReceipt|undefined;
  if(!validReleaseSource(rec,id,principal)||rec.productionReleaseDueAt!>now)return 'STALE';
  const s={tenantId:rec.tenantId,unitId:rec.unitId},at=new Date(now).toISOString();
  const review=():ReleaseOutcome=>{tx.update(source,{productionReleaseState:'REVIEW_REQUIRED',productionReleaseDueAt:terminalDue});return 'REVIEW';};
  const wait=():ReleaseOutcome=>{tx.update(source,{productionReleaseDueAt:now+30000});return 'WAITING';};
  const job=await tx.get(db.collection('evolutionInboundInbox').doc(rec.sourceEventId!));
  const j=job.data() as AttendanceJob|undefined;
  if(!j||j.tenantId!==s.tenantId||j.unitId!==s.unitId||j.id!==rec.sourceEventId||j.sessionEpoch!==rec.sessionEpoch||!recentAttendance(j,now)||!corePaymentCommand(j.text))return review();
  if(j.state==='PROCESSING'||j.state==='RESERVED')return (j.leaseUntil??0)>now?wait():review();
  if(j.state!=='SENT')return review();
  const paymentId=rec.result?.paymentId,capVersion=rec.result?.capabilityVersion;
  if(typeof paymentId!=='string'||!/^opay_[a-f0-9]{32}$/.test(paymentId)||!Number.isSafeInteger(capVersion)||Number(capVersion)<1)return review();
  const p=(await tx.get(db.collection('orderPayments').doc(paymentId))).data() as OrderPayment|undefined;
  if(!p||p.id!==paymentId||p.tenantId!==s.tenantId||p.unitId!==s.unitId||p.orderId!==rec.result?.orderId||
   p.customerId!==j.customerId||p.createdBy!==rec.actorId||p.idempotencyKey!==rec.idempotencyKey||p.amountMinor!==rec.result?.totalMinor||
   p.method!==rec.result?.method||p.currency!=='BRL'||!Number.isSafeInteger(p.version)||p.version<2)return review();
  let v:PaymentSnapshot;
  try{v=await snapshot(db,tx,j,principal,env,now,'RELEASE',Number(capVersion));}
  catch(err){if((err as {code?:string})?.code==='AUTONOMY_CORE_PAYMENT_AUTHORITY_CHANGED'||(err as {code?:string})?.code==='ORDER_EVOLUTION_EVIDENCE_UNVERIFIED')return review();throw err;}
  if(v.order.version!==p.version+2||v.order.paymentState!==p.status||p.provider!==v.binding.provider||
   (online(v.method)?p.merchantBindingHash!==v.binding.hash:p.merchantBindingHash!==undefined)||
   rec.policyVersion!==v.policy.version||rec.requestHash!==hashRequest(s,v.request)||
   !['PENDING','CONFIRMED'].includes(String(rec.result?.status))||
   !isDeepStrictEqual(rec.result,resultOf(v,{...p,version:2,status:rec.result!.status as OrderPayment['status']})))return review();
  // Corroborate the exact payment reply and its committed outbound evidence.
  const out=await tx.get(db.collection('evolutionAttendanceOutbox').doc(j.id));
  const meta=out.get('corePayment'),external=out.get('externalMessageId'),sent=out.get('updatedAt'),body=out.get('text');
  if(!scoped(out.data() as AttendanceJob,j)||out.get('status')!=='SENT'||out.get('source')!=='CORE_PAYMENT'||out.get('jobId')!==j.id||
   out.get('claimId')!==j.claimId||out.get('conversationId')!==j.conversationId||out.get('customerId')!==j.customerId||out.get('recipient')!==j.sender||
   !sameAttendanceSession(out.get('sessionEpoch'),j.sessionEpoch)||typeof body!=='string'||out.get('payloadHash')!==attendanceHash(j.id,j.sender,body)||
   typeof external!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(external)||typeof sent!=='string'||!Number.isFinite(Date.parse(sent))||job.get('finishedAt')!==sent||
   !meta||meta.orderId!==p.orderId||meta.paymentId!==p.id||meta.receiptId!==id||meta.paymentVersion!==2||meta.policyVersion!==rec.policyVersion||meta.capabilityVersion!==capVersion)return review();
  const externalId=attendanceHash(j.tenantId,j.unitId,'out',external),om=await tx.get(db.collection('messages').doc('evo_'+externalId));
  if(om.get('id')!=='evo_'+externalId||om.get('tenantId')!==s.tenantId||om.get('customerId')!==j.customerId||
   om.get('conversationId')!==j.conversationId||om.get('senderType')!=='AI'||om.get('direction')!=='OUTBOUND'||om.get('type')!=='TEXT'||
   om.get('externalMessageId')!==externalId||om.get('idempotencyKey')!==j.id||om.get('occurredAt')!==sent||om.get('text')!==body)return review();
  // Reconstruct the originally sent server-authored instrument, not a free-text claim.
  const initialStatus=rec.result!.status as OrderPayment['status'];
  try{if(paymentText(v.order,{...p,version:2,status:initialStatus},v.binding,Date.parse(sent))!==body)return review();}
  catch(err){if((err as {code?:string})?.code==='AUTONOMY_CORE_PAYMENT_AUTHORITY_CHANGED')return review();throw err;}
  // T04 verification must be backed by its immutable, version-specific outbox.
  const financial=await tx.get(db.collection('orderPaymentOutbox').doc(attendanceHash(p.id,String(p.version))));
  if(financial.get('id')!==attendanceHash(p.id,String(p.version))||financial.get('tenantId')!==s.tenantId||financial.get('unitId')!==s.unitId||
   financial.get('orderId')!==p.orderId||financial.get('paymentId')!==p.id||financial.get('paymentVersion')!==p.version||
   financial.get('amountMinor')!==p.amountMinor||financial.get('method')!==p.method||financial.get('provider')!==p.provider||financial.get('status')!==p.status)return review();
  const cod=['CARD_ON_DELIVERY','CASH_ON_DELIVERY'].includes(p.method);
  if(p.status==='PENDING'&&!cod)return p.expiresAt&&(!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=now)?review():wait();
  if(p.status==='CONFIRMED'){
   if(online(p.method)?p.verificationSource!=='PSP_GET'||!p.providerPaymentId:p.verificationSource!=='OPERATOR_COD'||!p.verifiedBy||!p.receiptRef)return review();
   if(financial.get('kind')!=='PAYMENT_CONFIRMED'||financial.get('verificationSource')!==p.verificationSource||!p.confirmedAt||!Number.isFinite(Date.parse(p.confirmedAt))||
    Date.parse(p.confirmedAt)>now||financial.get('occurredAt')!==p.updatedAt)return review();
   if(online(p.method)){
    const index=await tx.get(db.collection('orderPaymentProviderIds').doc(attendanceHash(s.tenantId,p.provider,p.providerPaymentId!)));
    if(index.get('tenantId')!==s.tenantId||index.get('provider')!==p.provider||index.get('providerPaymentId')!==p.providerPaymentId||index.get('paymentId')!==p.id)return review();
   }else if(financial.get('receiptRef')!==p.receiptRef||financial.get('verifiedBy')!==p.verifiedBy)return review();
  }else if(p.status!=='PENDING'||!cod||v.order.fulfillment.kind!=='DELIVERY'||financial.get('kind')!=='PAYMENT_AWAITING_VERIFICATION')return review();
  const settings=(await tx.get(db.collection('unitFulfillmentSettings').doc(channelDocId(s.tenantId,s.unitId)))).data() as UnitFulfillmentSettings|undefined;
  if(!settings||!scoped(settings,j)||settings.operationMode!==v.order.operationMode||!v.capability.enabledCapabilities.includes('FOOD_PRODUCTION')||
   !v.profile.capabilityRegistry.capabilities.includes('PRODUCTION')||settings.version!==config?.version||
   (settings.operationMode==='INTEGRATED_OPERATIONS'&&(!readyConnector||settings.connectorId!==readyConnector)))return review();
  const request=validateToolRequest({tool:'PRODUCTION_RELEASE',idempotencyKey:'core_release_'+j.id,payload:{orderId:p.orderId}});
  const target=db.collection('governanceToolReceipts').doc(releaseId(s,j.id));
  if((await tx.get(target)).exists)return review();
  let prepared:ReturnType<typeof prepareProductionRelease>;
  try{prepared=prepareProductionRelease(s,v.order,v.profile,settings,v.catalog,p,v.actor,at);}
  catch(err){if(typeof (err as {code?:string})?.code==='string'&&(err as {code:string}).code.startsWith('FULFILLMENT_'))return review();throw err;}
  let operation:Awaited<ReturnType<typeof stageProductionRelease>>;
  try{operation=await stageProductionRelease(db,tx,prepared.operation,prepared.initial,prepared.work);}
  catch(err){if(typeof (err as {code?:string})?.code==='string'&&(err as {code:string}).code.startsWith('FULFILLMENT_'))return review();throw err;}
  if(!isDeepStrictEqual(operation,prepared.operation))fail();
  const record:ToolReceipt={...s,id:releaseId(s,j.id),actorId:v.actor,actorKind:'SERVICE',servicePrincipal:principal,sourceEventId:j.id,sessionEpoch:j.sessionEpoch,
   tool:'PRODUCTION_RELEASE',requestHash:hashRequest(s,request),idempotencyKey:request.idempotencyKey,policyVersion:v.policy.version,
   status:'COMPLETED',createdAt:at,updatedAt:at,result:{orderId:p.orderId,paymentId:p.id,paymentVersion:p.version,version:operation.version,state:operation.state,operationMode:operation.operationMode}};
  tx.create(target,record);
  tx.update(source,{productionReleaseState:'COMPLETED',productionReleaseDueAt:terminalDue});
  return 'RELEASED';
 });
}
export async function runCoreProductionRelease(db:Firestore,adapters:ProductionAdapterRegistry,principal:string,env:NodeJS.ProcessEnv,now:number,limit=10){
 const result={scanned:0,released:0,waiting:0,review:0,failed:0};
 if(env.EVOLUTION_CORE_AUTONOMY_ENABLED!=='true'||env.EVOLUTION_ATTENDANCE_ENABLED!=='true'||env.EVOLUTION_PAIRING_ENABLED!=='true'||env.EVOLUTION_INBOUND_ENABLED!=='true'||env.ATENDEVENDE_PILOT_LIVE_ENABLED!=='true'||env.ATENDEVENDE_PILOT_GO_LIVE_APPROVED!=='true')return result;
 const rows=await db.collection('governanceToolReceipts').where('productionReleaseDueAt','<=',now).orderBy('productionReleaseDueAt').limit(Math.max(1,Math.min(25,Math.floor(limit)))).get();
 for(const row of rows.docs){
  result.scanned++;
  try{const state=await releaseCoreProduction(db,row.id,adapters,principal,env,now);
   if(state==='RELEASED')result.released++;
   else if(state==='WAITING')result.waiting++;
   else if(state==='REVIEW')result.review++;
  }catch{result.failed++;}
 }
 return result;
}
