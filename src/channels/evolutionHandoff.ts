import {getFirestore,type Firestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import type {TenantContext} from '../types/contracts';
import {channelDocId,channelError} from './whatsappConnections';
import {attendanceHash} from './evolutionAttendance';
import {evolutionCustomerPhone} from '../orders/evolutionEvidence';

const roles=['OWNER','ADMIN','MANAGER','ATTENDANT','OPERATOR','STAFF'];
/** Human takeover is a single scoped write, never a generic message insert or send.
 * It cannot falsely report success while a provider send is reserved. */
export async function takeEvolutionConversation(ctx:TenantContext|undefined,unitId:string,id:string,database?:Firestore){
 if(!ctx?.userId||!roles.includes(ctx.role??'')||!/^[^/]{1,256}$/.test(ctx.userId)||!/^evo_[a-f0-9]{64}$/.test(id))throw channelError('EVOLUTION_HANDOFF_DENIED');
 const tenantId=ctx.tenantId,key=channelDocId(tenantId,unitId),db=database??getFirestore(ensureFirebaseAdminApp());
 const ref=db.collection('conversations').doc(id);
 return db.runTransaction(async tx=>{
  const [row,member,binding]=await Promise.all([tx.get(ref),tx.get(db.collection('users').doc(ctx.userId!)),tx.get(db.collection('merchantEvolutionConnections').doc(key))]);
  const c=row.data();
  if(!member.exists||member.get('tenantId')!==tenantId||member.get('status')!=='ACTIVE'||member.get('role')!==ctx.role||
   !c||c.id!==id||c.tenantId!==tenantId||c.channel!=='WHATSAPP'||c.status!=='OPEN'||c.externalConversationId!==id||
   typeof c.customerId!=='string'||!/^evo_[a-f0-9]{64}$/.test(c.customerId)||
   id!=='evo_'+attendanceHash(tenantId,unitId,c.customerId))throw channelError('EVOLUTION_HANDOFF_DENIED');
  evolutionCustomerPhone({tenantId,unitId,customerId:c.customerId},(await tx.get(db.collection('customers').doc(c.customerId))).data());
  if(binding.exists&&(binding.get('tenantId')!==tenantId||binding.get('unitId')!==unitId||binding.get('outboundLeaseId')))throw channelError('EVOLUTION_BUSY','CONFLICT');
  if(c.handlingMode!=='HUMAN')tx.update(ref,{handlingMode:'HUMAN',updatedAt:new Date().toISOString()});
  return {tenantId,unitId,conversationId:id,handlingMode:'HUMAN' as const};
 });
}
