import {createHash,randomUUID} from 'node:crypto';
import {getFirestore,type Firestore,type Transaction} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';
import {assertCrmRevision,crmId,definedFields,nextCrmRevision} from '../infrastructure/crmWrites';
import type {TenantContext} from '../types/contracts';
import type {Conversation,ConversationHandlingMode,ConversationStatus,Message} from './model';
import {attendanceHash,sameAttendanceSession,assertAttendanceJob,type AttendanceJob} from '../channels/evolutionAttendance';
import {channelDocId,evolutionReconciliationPending} from '../channels/whatsappConnections';
import {evolutionCustomerPhone} from '../orders/evolutionEvidence';
import {requirePilotLiveFeature} from '../operations/pilotFlags';

export function activityError(code:string,category:'VALIDATION'|'FORBIDDEN'|'CONFLICT'|'NOT_FOUND'|'PROVIDER'='CONFLICT'){
 return new ApplicationError({category,code,message:'The conversation operation cannot be completed. Refresh its current state.'});
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export interface OperatorSendInput {text:string;idempotencyKey:string;expectedUpdatedAt:string;}
export interface OperatorSendRecord {
 id:string;tenantId:string;conversationId:string;customerId:string;actorId:string;channel:'WEB'|'WHATSAPP';
 unitId?:string;recipient:string;instanceName?:string;sessionEpoch?:string;ownerPhone?:string;
 text:string;payloadHash:string;idempotencyKey:string;claimId:string;status:'RESERVED'|'SENT'|'UNKNOWN';
 createdAt:string;updatedAt:string;messageId:string;externalMessageId?:string;
}
export interface OperatorSendReceipt {message:Message;conversation:Conversation;status:'SENT';duplicate:boolean;}
type SendReservation={record:OperatorSendRecord}|{receipt:OperatorSendReceipt}|{uncertain:true};
export interface OperatorConversationStore {
 update(context:TenantContext,id:string,input:{handlingMode?:ConversationHandlingMode;status?:ConversationStatus;expectedUpdatedAt:string}):Promise<Conversation>;
 reserve(context:TenantContext,id:string,input:OperatorSendInput):Promise<SendReservation>;
 assertSend(record:OperatorSendRecord):Promise<void>;
 settle(record:OperatorSendRecord,externalMessageId?:string):Promise<OperatorSendReceipt|null>;
}
export interface OperatorConversationDelivery {send(record:OperatorSendRecord):Promise<string>;}
export class OperatorConversationService {
 constructor(private readonly store:OperatorConversationStore,private readonly delivery:OperatorConversationDelivery){}
 update(ctx:TenantContext,id:string,input:{handlingMode?:ConversationHandlingMode;status?:ConversationStatus;expectedUpdatedAt:string}){
  return this.store.update(ctx,crmId(id),input);
 }
 async send(ctx:TenantContext,id:string,input:OperatorSendInput):Promise<OperatorSendReceipt>{
  if(typeof input.text!=='string'||!input.text.trim()||input.text.length>4096||typeof input.idempotencyKey!=='string'||!/^[-A-Za-z0-9_]{8,128}$/.test(input.idempotencyKey))throw activityError('CONVERSATION_SEND_INPUT_INVALID','VALIDATION');
  const reservation=await this.store.reserve(ctx,crmId(id),{...input,text:input.text.trim()});
  if('receipt' in reservation)return reservation.receipt;
  if('uncertain' in reservation)throw activityError('CONVERSATION_SEND_UNCERTAIN');
  const {record}=reservation;
  try{
   await this.store.assertSend(record);
   const externalId=await this.delivery.send(record);
   if(typeof externalId!=='string'||!externalId||externalId.length>256)throw activityError('CONVERSATION_SEND_UNCERTAIN','PROVIDER');
   const receipt=await this.store.settle(record,externalId);
   if(!receipt)throw activityError('CONVERSATION_SEND_UNCERTAIN','PROVIDER');
   return receipt;
  }catch{
   try{await this.store.settle(record);}catch{/* A durable reservation is never retried after uncertainty. */}
   throw activityError('CONVERSATION_SEND_UNCERTAIN','PROVIDER');
  }
 }
}
type Authority={conversation:Conversation;unitId?:string;recipient:string;binding?:FirebaseFirestore.DocumentSnapshot;preference?:FirebaseFirestore.DocumentSnapshot};
/** Read all authorization facts within the same transaction as mutations. No UI unit or recipient is accepted. */
export class FirestoreOperatorConversationStore implements OperatorConversationStore {
 constructor(private readonly database:Firestore=getFirestore(ensureFirebaseAdminApp()),private readonly now:()=>number=Date.now,private readonly env:NodeJS.ProcessEnv=process.env){}
 private async authority(tx:Transaction,ctx:TenantContext,id:string):Promise<Authority>{
  if(!ctx.userId||!['OWNER','ADMIN'].includes(ctx.role??''))throw activityError('CONVERSATION_ROLE_DENIED','FORBIDDEN');
  const [member,row]=await Promise.all([tx.get(this.database.collection('users').doc(crmId(ctx.userId))),tx.get(this.database.collection('conversations').doc(id))]);
  if(!member.exists||member.get('tenantId')!==ctx.tenantId||member.get('status')!=='ACTIVE'||member.get('role')!==ctx.role)throw activityError('CONVERSATION_ROLE_DENIED','FORBIDDEN');
  const c=row.data() as Conversation|undefined;
  if(!c||c.id!==id||c.tenantId!==ctx.tenantId)throw activityError('CONVERSATION_NOT_FOUND','NOT_FOUND');
  const customer=(await tx.get(this.database.collection('customers').doc(crmId(c.customerId)))).data();
  if(!customer||customer.tenantId!==ctx.tenantId||customer.id!==c.customerId||customer.status!=='ACTIVE')throw activityError('CONVERSATION_CUSTOMER_UNAVAILABLE');
  if(c.channel==='WEB')return {conversation:c,recipient:c.customerId};
  if(c.channel!=='WHATSAPP'||!/^evo_[a-f0-9]{64}$/.test(c.id)||!Array.isArray(customer.externalIdentities))return {conversation:c,recipient:''};
  const units=customer.externalIdentities.filter((x:unknown):x is {source:string;value:string}=>!!x&&typeof x==='object'&&(x as {source?:unknown}).source==='evolution'&&typeof (x as {value?:unknown}).value==='string')
   .map((x:{value:string})=>x.value.split(':')[0]).filter((unit:string)=>/^[-A-Za-z0-9_]{1,128}$/.test(unit)&&c.id==='evo_'+attendanceHash(ctx.tenantId,unit,c.customerId));
  if(units.length!==1)throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
  const unitId=units[0],recipient=evolutionCustomerPhone({tenantId:ctx.tenantId,unitId,customerId:c.customerId},customer);
  const [binding,preference]=await Promise.all([tx.get(this.database.collection('merchantEvolutionConnections').doc(channelDocId(ctx.tenantId,unitId))),tx.get(this.database.collection('evolutionContactPreferences').doc(attendanceHash(ctx.tenantId,unitId,recipient)))]);
  if(binding.exists&&(binding.get('tenantId')!==ctx.tenantId||binding.get('unitId')!==unitId))throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
  if(preference.exists&&(preference.get('tenantId')!==ctx.tenantId||preference.get('unitId')!==unitId||preference.get('recipient')!==recipient))throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
  return {conversation:c,unitId,recipient,binding,preference};
 }
 private fenceId(t:string,id:string){return hash([t,id]);}
 private audit(tx:Transaction,c:Conversation,actorId:string,action:string,at:string,id:string){
  tx.create(this.database.collection('activityAudit').doc(id),{tenantId:c.tenantId,conversationId:c.id,actorId,action,occurredAt:at});
 }
 async update(ctx:TenantContext,id:string,input:{handlingMode?:ConversationHandlingMode;status?:ConversationStatus;expectedUpdatedAt:string}):Promise<Conversation>{
  if(input.handlingMode!==undefined&&!['AI','HUMAN','HANDOFF'].includes(input.handlingMode)||input.status!==undefined&&!['OPEN','CLOSED'].includes(input.status))throw activityError('CONVERSATION_STATE_INVALID','VALIDATION');
  return this.database.runTransaction(async tx=>{
   const a=await this.authority(tx,ctx,id),c=a.conversation,fence=await tx.get(this.database.collection('conversationSendFences').doc(this.fenceId(ctx.tenantId,id)));
   assertCrmRevision(c,input.expectedUpdatedAt);
   if(fence.get('status')==='RESERVED'||a.binding?.get('outboundLeaseId'))throw activityError('CONVERSATION_SEND_BUSY');
   if(input.handlingMode==='AI'&&a.preference?.get('preference')==='OPT_OUT')throw activityError('CONVERSATION_CONTACT_OPTED_OUT','FORBIDDEN');
   const next={...c,handlingMode:input.handlingMode??c.handlingMode,status:input.status??c.status,updatedAt:nextCrmRevision(c,this.now())};
   tx.set(this.database.collection('conversations').doc(id),next);
   this.audit(tx,next,ctx.userId!,'CONVERSATION_STATE_'+next.handlingMode+'_'+next.status,next.updatedAt,randomUUID());
   return next;
  });
 }
 async reserve(ctx:TenantContext,id:string,input:OperatorSendInput):Promise<SendReservation>{
  const key=hash([ctx.tenantId,id,input.idempotencyKey]),ref=this.database.collection('conversationOperatorOutbox').doc(key);
  return this.database.runTransaction(async tx=>{
   const a=await this.authority(tx,ctx,id),c=a.conversation,prior=(await tx.get(ref)).data() as OperatorSendRecord|undefined;
   const payloadHash=hash([ctx.tenantId,id,c.customerId,c.channel,input.text]);
   if(prior){
    if(prior.tenantId!==ctx.tenantId||prior.conversationId!==id||prior.payloadHash!==payloadHash)throw activityError('CONVERSATION_SEND_IDEMPOTENCY_CONFLICT');
    if(prior.status==='SENT'){
     const message=(await tx.get(this.database.collection('messages').doc(prior.messageId))).data() as Message|undefined;
     if(!message||message.tenantId!==ctx.tenantId||message.conversationId!==id||message.text!==input.text||message.customerId!==c.customerId)throw activityError('CONVERSATION_SEND_UNCERTAIN');
     return {receipt:{message,conversation:c,status:'SENT' as const,duplicate:true}};
    }
    if(prior.status==='RESERVED'&&Number.isFinite(Date.parse(prior.createdAt))&&Date.parse(prior.createdAt)+60000<=this.now()){
     const fenceRef=this.database.collection('conversationSendFences').doc(this.fenceId(ctx.tenantId,id)),fence=await tx.get(fenceRef);
     if(fence.get('claimId')!==prior.claimId||fence.get('status')!=='RESERVED'||a.binding?.get('outboundLeaseId')===prior.claimId&&a.binding.get('outboundLeaseUntil')>this.now())throw activityError('CONVERSATION_SEND_BUSY');
     // Explicit receipt lookup after a crashed process closes the expired reservation.
     // It never submits again: a late provider acceptance remains UNKNOWN.
     const at=nextCrmRevision(c,this.now());
     tx.set(ref,{...prior,status:'UNKNOWN',updatedAt:at});tx.set(fenceRef,{tenantId:ctx.tenantId,conversationId:id,claimId:prior.claimId,status:'UNKNOWN'});
     tx.set(this.database.collection('conversations').doc(id),{...c,handlingMode:'HANDOFF',updatedAt:at});
     if(a.binding?.get('outboundLeaseId')===prior.claimId)tx.update(a.binding.ref,{outboundLeaseId:'',outboundLeaseUntil:0,updatedAt:at});
     this.audit(tx,c,ctx.userId!,'CONVERSATION_SEND_EXPIRED_UNKNOWN',at,'settled_'+prior.id);
     return {uncertain:true as const};
    }
    throw activityError(prior.status==='RESERVED'?'CONVERSATION_SEND_BUSY':'CONVERSATION_SEND_UNCERTAIN');
   }
   assertCrmRevision(c,input.expectedUpdatedAt);
   if(c.status!=='OPEN'||c.handlingMode!=='HUMAN')throw activityError('CONVERSATION_HUMAN_REQUIRED');
   const fenceRef=this.database.collection('conversationSendFences').doc(this.fenceId(ctx.tenantId,id)),fence=await tx.get(fenceRef);
   if(fence.get('status')==='RESERVED'||a.binding?.get('outboundLeaseId'))throw activityError('CONVERSATION_SEND_BUSY');
   if(c.channel!=='WEB'&&(c.channel!=='WHATSAPP'||!a.unitId||!a.binding))throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
   const now=this.now(),timestamp=new Date(now).toISOString();
   if(c.channel==='WHATSAPP'){
    requirePilotLiveFeature('WHATSAPP_OUTBOUND',ctx.tenantId,a.unitId,this.env);
    if(!a.binding!.exists||a.binding!.get('status')!=='CONNECTED'||a.binding!.get('leaseUntil')>now||evolutionReconciliationPending(a.binding!.get('reconciliationRequired'))||a.preference?.get('preference')==='OPT_OUT')throw activityError('CONVERSATION_CHANNEL_UNAVAILABLE','FORBIDDEN');
    const recent=Date.parse(c.lastInboundAt??'');
    if(!Number.isFinite(recent)||recent<now-24*60*60*1000||recent>now+300000||!c.lastInboundMessageId)throw activityError('CONVERSATION_CONTACT_WINDOW_EXPIRED','FORBIDDEN');
    const inbound=(await tx.get(this.database.collection('messages').doc(crmId(c.lastInboundMessageId)))).data();
    if(!inbound||inbound.tenantId!==ctx.tenantId||inbound.conversationId!==id||inbound.customerId!==c.customerId||inbound.direction!=='INBOUND'||inbound.senderType!=='CUSTOMER'||inbound.occurredAt!==c.lastInboundAt||typeof inbound.externalMessageId!=='string')throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
    if(!/^[a-f0-9]{64}$/.test(inbound.externalMessageId))throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
    const verified=(await tx.get(this.database.collection('evolutionInboundInbox').doc(inbound.externalMessageId))).data();
    if(!verified||verified.provider!=='EVOLUTION'||verified.id!==inbound.externalMessageId||verified.tenantId!==ctx.tenantId||verified.unitId!==a.unitId||verified.conversationId!==id||verified.messageId!==c.lastInboundMessageId||verified.sender!==a.recipient||!sameAttendanceSession(verified.sessionEpoch,a.binding!.get('sessionEpoch'))||!Number.isFinite(Date.parse(verified.receivedAt))||Date.parse(verified.receivedAt)<now-86400000||Date.parse(verified.receivedAt)>now+300000)throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
    assertAttendanceJob(verified as AttendanceJob);
   }
   const record=definedFields({id:key,tenantId:ctx.tenantId,conversationId:id,customerId:c.customerId,actorId:ctx.userId!,channel:c.channel as 'WEB'|'WHATSAPP',unitId:a.unitId,recipient:a.recipient,
    instanceName:a.binding?.get('instanceName') as string|undefined,sessionEpoch:a.binding?.get('sessionEpoch') as string|undefined,ownerPhone:a.binding?.get('ownerPhone') as string|undefined,
    text:input.text,payloadHash,idempotencyKey:input.idempotencyKey,claimId:randomUUID(),status:'RESERVED' as const,createdAt:timestamp,updatedAt:timestamp,messageId:'operator_'+key});
   tx.create(ref,record);tx.set(fenceRef,{tenantId:ctx.tenantId,conversationId:id,claimId:record.claimId,status:'RESERVED'});
   if(a.binding)tx.update(a.binding.ref,{outboundLeaseId:record.claimId,outboundLeaseUntil:now+60000,updatedAt:timestamp});
   this.audit(tx,c,ctx.userId!,'CONVERSATION_SEND_RESERVED',timestamp,'reserved_'+key);
   return {record};
  });
 }
 async assertSend(record:OperatorSendRecord):Promise<void>{
  return this.database.runTransaction(async tx=>{
   const member=await tx.get(this.database.collection('users').doc(record.actorId));
   const ctx={tenantId:record.tenantId,userId:record.actorId,role:member.get('role') as string,requestId:record.id};
   const a=await this.authority(tx,ctx,record.conversationId),current=await tx.get(this.database.collection('conversationOperatorOutbox').doc(record.id));
   const fence=await tx.get(this.database.collection('conversationSendFences').doc(this.fenceId(record.tenantId,record.conversationId)));
   if(a.conversation.status!=='OPEN'||a.conversation.handlingMode!=='HUMAN'||current.get('status')!=='RESERVED'||current.get('claimId')!==record.claimId||current.get('payloadHash')!==record.payloadHash||fence.get('claimId')!==record.claimId||fence.get('status')!=='RESERVED')throw activityError('CONVERSATION_SEND_BUSY');
   if(record.channel==='WHATSAPP'){
    requirePilotLiveFeature('WHATSAPP_OUTBOUND',record.tenantId,record.unitId,this.env);
    if(a.unitId!==record.unitId||a.recipient!==record.recipient||a.binding?.get('status')!=='CONNECTED'||a.binding.get('outboundLeaseId')!==record.claimId||a.binding.get('outboundLeaseUntil')<=this.now()||a.binding.get('leaseUntil')>this.now()||!sameAttendanceSession(a.binding.get('sessionEpoch'),record.sessionEpoch)||evolutionReconciliationPending(a.binding.get('reconciliationRequired'))||a.preference?.get('preference')==='OPT_OUT')throw activityError('CONVERSATION_CHANNEL_UNAVAILABLE','FORBIDDEN');
   }
  },{readOnly:true});
 }
 async settle(record:OperatorSendRecord,externalMessageId?:string):Promise<OperatorSendReceipt|null>{
  return this.database.runTransaction(async tx=>{
   const ref=this.database.collection('conversationOperatorOutbox').doc(record.id),convRef=this.database.collection('conversations').doc(record.conversationId),fenceRef=this.database.collection('conversationSendFences').doc(this.fenceId(record.tenantId,record.conversationId));
   const [row,conv,fence]=await Promise.all([tx.get(ref),tx.get(convRef),tx.get(fenceRef)]),c=conv.data() as Conversation|undefined;
   const binding=record.unitId?await tx.get(this.database.collection('merchantEvolutionConnections').doc(channelDocId(record.tenantId,record.unitId))):undefined;
   if(row.get('status')!=='RESERVED'||row.get('claimId')!==record.claimId||!c||c.tenantId!==record.tenantId||c.customerId!==record.customerId||fence.get('claimId')!==record.claimId)throw activityError('CONVERSATION_SEND_UNCERTAIN');
   const at=nextCrmRevision(c,this.now()),status=externalMessageId?'SENT':'UNKNOWN',next={...c,updatedAt:at,...(externalMessageId?{lastMessageAt:at}:{handlingMode:'HANDOFF' as const})};
   let message:Message|undefined;
   if(externalMessageId){message={id:record.messageId,tenantId:record.tenantId,conversationId:record.conversationId,customerId:record.customerId,direction:'OUTBOUND',senderType:'HUMAN',type:'TEXT',text:record.text,externalMessageId,occurredAt:at,idempotencyKey:record.idempotencyKey};tx.create(this.database.collection('messages').doc(message.id),message);}
   tx.set(ref,definedFields({...record,status,externalMessageId,updatedAt:at}));tx.set(convRef,next);tx.set(fenceRef,{tenantId:record.tenantId,conversationId:record.conversationId,claimId:record.claimId,status});
   if(binding?.get('outboundLeaseId')===record.claimId)tx.update(binding.ref,{outboundLeaseId:'',outboundLeaseUntil:0,updatedAt:at});
   this.audit(tx,c,record.actorId,'CONVERSATION_SEND_'+status,at,'settled_'+record.id);
   return message?{message,conversation:next,status:'SENT' as const,duplicate:false}:null;
  });
 }
}
