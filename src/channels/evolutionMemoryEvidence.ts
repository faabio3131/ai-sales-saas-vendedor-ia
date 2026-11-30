import type {Firestore,Transaction,DocumentReference,DocumentSnapshot,DocumentData} from 'firebase-admin/firestore';
import {attendanceHash,assertAttendanceJob,sameAttendanceSession,validSessionEpoch,type AttendanceJob} from './evolutionAttendance';
import {channelDocId,evolutionReconciliationPending} from './whatsappConnections';
import {memoryCommand} from './evolutionMemoryCommand';
import type {ScopedCustomerMemory} from '../business/memoryModel';

export type MemoryScope={tenantId:string;unitId:string;customerId:string;};
export const isEvolutionMemoryCustomer=(customerId:string)=>customerId.startsWith('evo_');
export const evolutionMemoryKey=(s:MemoryScope)=>attendanceHash(s.tenantId,s.unitId,s.customerId);
export function validEvolutionMemoryScope(s:MemoryScope){return /^[A-Za-z0-9_-]{1,100}$/.test(s.tenantId)&&/^[A-Za-z0-9_-]{1,96}$/.test(s.unitId)&&/^evo_[a-f0-9]{64}$/.test(s.customerId);}
function get(db:Firestore,collection:string,id:string,tx?:Transaction):Promise<DocumentSnapshot>{
 const ref:DocumentReference=db.collection(collection).doc(id);return tx?tx.get(ref):ref.get();
}
export function verifiedEvolutionReceipt(raw:DocumentData|undefined,s:MemoryScope,epoch:string):AttendanceJob|null{
 if(!raw||raw.provider!=='EVOLUTION'||!validSessionEpoch(epoch))return null;
 const j=raw as AttendanceJob;
 try{assertAttendanceJob(j);}catch{return null;}
 if(j.tenantId!==s.tenantId||j.unitId!==s.unitId||j.customerId!==s.customerId||
  !sameAttendanceSession(j.sessionEpoch,epoch)||Date.parse(j.occurredAt)>Date.now()+300000||Date.parse(j.receivedAt)>Date.now()+300000||
  raw.state==='QUARANTINED')return null;
 return j;
}
/** Only private provider ingestion is proof. A generic CRM message, a prior
 * session, mismatched unit, or superseded opt-in can never grant memory. */
export async function verifyEvolutionMemoryReference(db:Firestore,s:MemoryScope,ref:string,consent:boolean,tx?:Transaction):Promise<boolean>{
 if(!validEvolutionMemoryScope(s))return false;
 const match=/^conversation:(evo_[a-f0-9]{64}):(evo_[a-f0-9]{64})$/.exec(ref);
 if(!match||match[1]!=='evo_'+attendanceHash(s.tenantId,s.unitId,s.customerId))return false;
 const key=channelDocId(s.tenantId,s.unitId);
 const [c,v,m,b,meta]=await Promise.all([
  get(db,'customers',s.customerId,tx),get(db,'conversations',match[1],tx),get(db,'messages',match[2],tx),
  get(db,'merchantEvolutionConnections',key,tx),get(db,'merchantWhatsAppConnections',key,tx)]);
 const phone=c.get('phone'),owner=b.get('ownerPhone'),epoch=b.get('sessionEpoch'),event=m.get('externalMessageId');
 if(c.get('id')!==s.customerId||c.get('tenantId')!==s.tenantId||c.get('status')!=='ACTIVE'||typeof phone!=='string'||
  s.customerId!=='evo_'+attendanceHash(s.tenantId,s.unitId,phone)||!Array.isArray(c.get('externalIdentities'))||
  !c.get('externalIdentities').some((x:unknown)=>!!x&&typeof x==='object'&&(x as {source?:unknown}).source==='evolution'&&(x as {value?:unknown}).value===s.unitId+':'+phone)||
  v.get('id')!==match[1]||v.get('tenantId')!==s.tenantId||v.get('customerId')!==s.customerId||v.get('channel')!=='WHATSAPP'||v.get('externalConversationId')!==match[1]||
  m.get('id')!==match[2]||m.get('tenantId')!==s.tenantId||m.get('customerId')!==s.customerId||m.get('conversationId')!==match[1]||
  m.get('senderType')!=='CUSTOMER'||m.get('direction')!=='INBOUND'||m.get('type')!=='TEXT'||typeof event!=='string'||!/^[a-f0-9]{64}$/.test(event)||
  b.get('tenantId')!==s.tenantId||b.get('unitId')!==s.unitId||b.get('status')!=='CONNECTED'||!validSessionEpoch(epoch)||
  evolutionReconciliationPending(b.get('reconciliationRequired'))||typeof owner!=='string'||owner===phone||meta.get('status')==='ACTIVE')return false;
 const [receipt,claim,p]=await Promise.all([get(db,'evolutionInboundInbox',event,tx),
  get(db,'evolutionPhoneReservations',attendanceHash(owner),tx),get(db,'evolutionContactPreferences',attendanceHash(s.tenantId,s.unitId,phone),tx)]);
 const j=verifiedEvolutionReceipt(receipt.data(),s,epoch);
 if(!j||j.id!==event||j.messageId!==match[2]||j.conversationId!==match[1]||j.sender!==phone||j.text!==m.get('text')||j.occurredAt!==m.get('occurredAt')||
  b.get('instanceName')!==j.instanceName||claim.get('tenantId')!==s.tenantId||claim.get('unitId')!==s.unitId||claim.get('instanceName')!==j.instanceName||claim.get('ownerPhone')!==owner)return false;
 if(!consent)return true;
 const d=p.get('memoryDecision');
 return p.get('tenantId')===s.tenantId&&p.get('unitId')===s.unitId&&p.get('recipient')===phone&&
  memoryCommand(j.text)==='GRANT'&&d?.action==='GRANT'&&d.eventId===j.id&&d.occurredAt===j.occurredAt&&d.sessionEpoch===epoch;
}
export async function verifiedEvolutionMemory(db:Firestore,s:MemoryScope,m:ScopedCustomerMemory|null,now:number,days:number,tx?:Transaction):Promise<boolean>{
 if(!m||m.tenantId!==s.tenantId||m.unitId!==s.unitId||m.customerId!==s.customerId||m.status!=='GRANTED'||
  !Number.isSafeInteger(m.version)||m.version<1||typeof m.consentEvidenceRef!=='string'||
  !Number.isFinite(Date.parse(m.expiresAt))||Date.parse(m.expiresAt)<=now||!Number.isFinite(Date.parse(m.updatedAt))||Date.parse(m.updatedAt)+days*86400000<=now||
  !Array.isArray(m.sourceRefs)||m.sourceRefs.length>12||m.sourceRefs.some(x=>typeof x!=='string'||x.length>220)||
  typeof m.summary!=='string'||m.summary.length>1200||!Array.isArray(m.interests)||m.interests.length>12||!Array.isArray(m.preferences)||m.preferences.length>12||
  [...m.interests,...m.preferences].some(x=>typeof x!=='string'||x.length>100))return false;
 if(!await verifyEvolutionMemoryReference(db,s,m.consentEvidenceRef,true,tx))return false;
 const sources=await Promise.all(m.sourceRefs.map(ref=>verifyEvolutionMemoryReference(db,s,ref,false,tx)));
 return sources.every(Boolean);
}
