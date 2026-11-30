import type {Firestore,Transaction,DocumentData} from 'firebase-admin/firestore';
import {ApplicationError} from '../infrastructure/errors';
import {channelDocId,evolutionReconciliationPending} from '../channels/whatsappConnections';
import {attendanceHash,assertAttendanceJob,validSessionEpoch,sameAttendanceSession,type AttendanceJob} from '../channels/evolutionAttendance';
import {evolutionInstance} from '../channels/evolutionClient';
import type {Order} from './model';

type Scope=Pick<Order,'tenantId'|'unitId'|'customerId'>;
const bad=()=>new ApplicationError({category:'CONFLICT',code:'ORDER_EVOLUTION_EVIDENCE_UNVERIFIED',message:'A confirmação do pedido precisa de uma mensagem WhatsApp autenticada desta unidade e sessão.'});
export function isEvolutionCustomer(id:string){return id.startsWith('evo_');}
export function evolutionCustomerPhone(s:Scope,customer:DocumentData|undefined):string{
 const phone=customer?.phone;
 if(!customer||customer.tenantId!==s.tenantId||customer.id!==s.customerId||customer.status!=='ACTIVE'||
  typeof phone!=='string'||!/^[1-9][0-9]{9,14}$/.test(phone)||
  s.customerId!=='evo_'+attendanceHash(s.tenantId,s.unitId,phone)||
  !Array.isArray(customer.externalIdentities)||!customer.externalIdentities.some((x:unknown)=>{
   if(!x||typeof x!=='object')return false;
   const p=x as {source?:unknown;value?:unknown};
   return p.source==='evolution'&&p.value===s.unitId+':'+phone;
  }))throw bad();
 return phone;
}
export function verifyEvolutionOrderEvidence(before:Order,next:Order,customer:DocumentData|undefined,
 conversation:DocumentData|undefined,message:DocumentData|undefined,receipt:DocumentData|undefined,
 binding:DocumentData|undefined,claim:DocumentData|undefined,meta:DocumentData|undefined,now:number):void{
 const s={tenantId:before.tenantId,unitId:before.unitId,customerId:before.customerId};
 const phone=evolutionCustomerPhone(s,customer);
 const confirmation=next.customerConfirmation;
 const match=/^conversation:([A-Za-z0-9_-]{1,128}):([A-Za-z0-9_-]{1,128})$/.exec(confirmation?.evidenceRef??'');
 const expectedText='CONFIRMO PEDIDO '+before.id+' TOTAL '+before.totalMinor+' CENTAVOS';
 if(!match||!confirmation||confirmation.kind!=='CUSTOMER_MESSAGE'||confirmation.totalMinor!==before.totalMinor||
  next.totalMinor!==before.totalMinor||before.status!=='DRAFT'||next.status!=='CONFIRMED'||
  !receipt||receipt.provider!=='EVOLUTION'||receipt.state==='QUARANTINED'||!message||!conversation||!binding||!claim)throw bad();
 const j=receipt as AttendanceJob;
 try{assertAttendanceJob(j);}catch{throw bad();}
 if(j.tenantId!==s.tenantId||j.unitId!==s.unitId||j.customerId!==s.customerId||j.sender!==phone||
  j.conversationId!==match[1]||j.messageId!==match[2]||j.text.trim().toUpperCase()!==expectedText.toUpperCase()||
  conversation.id!==j.conversationId||conversation.tenantId!==s.tenantId||conversation.customerId!==s.customerId||
  conversation.channel!=='WHATSAPP'||conversation.externalConversationId!==j.conversationId||
  message.id!==j.messageId||message.tenantId!==s.tenantId||message.customerId!==s.customerId||
  message.conversationId!==j.conversationId||message.externalMessageId!==j.id||
  message.direction!=='INBOUND'||message.senderType!=='CUSTOMER'||message.type!=='TEXT'||
  message.text!==j.text||message.occurredAt!==j.occurredAt||
  !Number.isFinite(Date.parse(before.updatedAt))||Date.parse(j.occurredAt)<Date.parse(before.updatedAt)||
  Date.parse(j.receivedAt)<Date.parse(before.updatedAt)||Date.parse(j.occurredAt)>now+300000||
  Date.parse(j.receivedAt)>now+300000||Date.parse(j.occurredAt)<now-86400000||
  !validSessionEpoch(j.sessionEpoch)||!sameAttendanceSession(j.sessionEpoch,binding.sessionEpoch)||
  binding.tenantId!==s.tenantId||binding.unitId!==s.unitId||binding.instanceName!==evolutionInstance(s.tenantId,s.unitId)||
  binding.status!=='CONNECTED'||evolutionReconciliationPending(binding.reconciliationRequired)||
  typeof binding.leaseUntil!=='number'||binding.leaseUntil>now||typeof binding.ownerPhone!=='string'||binding.ownerPhone===phone||
  claim.tenantId!==s.tenantId||claim.unitId!==s.unitId||claim.instanceName!==binding.instanceName||claim.ownerPhone!==binding.ownerPhone||
  meta?.status==='ACTIVE')throw bad();
}
/** The public messages API can record user-authored content. Only the private
 * Evolution inbox is evidence. Check it inside the order CAS transaction. */
export async function requireEvolutionCustomer(tx:Transaction,db:Firestore,s:Scope){
 if(!isEvolutionCustomer(s.customerId))return;
 evolutionCustomerPhone(s,(await tx.get(db.collection('customers').doc(s.customerId))).data());
}
export async function requireEvolutionConfirmation(tx:Transaction,db:Firestore,before:Order,next:Order){
 if(!isEvolutionCustomer(before.customerId)||next.status!=='CONFIRMED')return;
 const match=/^conversation:([A-Za-z0-9_-]{1,128}):([A-Za-z0-9_-]{1,128})$/.exec(next.customerConfirmation?.evidenceRef??'');
 if(!match)throw bad();
 const key=channelDocId(before.tenantId,before.unitId);
 const [customer,conversation,message,binding,meta]=await Promise.all([
  tx.get(db.collection('customers').doc(before.customerId)),tx.get(db.collection('conversations').doc(match[1])),
  tx.get(db.collection('messages').doc(match[2])),tx.get(db.collection('merchantEvolutionConnections').doc(key)),
  tx.get(db.collection('merchantWhatsAppConnections').doc(key))
 ]);
 const event=message.get('externalMessageId'),owner=binding.get('ownerPhone');
 if(typeof event!=='string'||!/^[a-f0-9]{64}$/.test(event)||typeof owner!=='string'||!/^55[1-9][0-9]{9,10}$/.test(owner))throw bad();
 const [receipt,claim]=await Promise.all([
  tx.get(db.collection('evolutionInboundInbox').doc(event)),
  tx.get(db.collection('evolutionPhoneReservations').doc(attendanceHash(owner)))
 ]);
 verifyEvolutionOrderEvidence(before,next,customer.data(),conversation.data(),message.data(),receipt.data(),binding.data(),claim.data(),meta.data(),Date.now());
}
