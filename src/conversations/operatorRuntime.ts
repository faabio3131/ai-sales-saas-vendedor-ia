import {getFirestore,type Firestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ChannelService} from '../channels/service';
import type {ChannelInterface,OutboundChannelMessage} from '../channels/contracts';
import {createErrorResult} from '../infrastructure/errors';
import {EvolutionV2Client,GoogleEvolutionVault,type EvolutionVault,evolutionInstance} from '../channels/evolutionClient';
import {attendanceHash,sameAttendanceSession} from '../channels/evolutionAttendance';
import {channelDocId,evolutionReconciliationPending} from '../channels/whatsappConnections';
import {requirePilotLiveFeature} from '../operations/pilotFlags';
import {activityError,FirestoreOperatorConversationStore,OperatorConversationService,type OperatorSendRecord,type OperatorConversationDelivery} from './operatorWorkspace';

/** Existing ChannelService and provider adapter, restricted to one already reserved human reply. */
class ReservedConversationAdapter implements ChannelInterface {
 readonly id:'WEB'|'WHATSAPP';
 constructor(private readonly record:OperatorSendRecord,private readonly deliver:()=>Promise<string>){this.id=record.channel;}
 async authorizeScopedOutbound(message:OutboundChannelMessage){
  return this.record.status==='RESERVED'&&!!this.record.unitId&&message.tenantId===this.record.tenantId&&message.unitId===this.record.unitId&&message.recipient===this.record.recipient&&message.text===this.record.text&&message.type==='TEXT'&&message.idempotencyKey===this.record.idempotencyKey;
 }
 async sendMessage(message:OutboundChannelMessage){
  if(message.tenantId!==this.record.tenantId||message.unitId!==this.record.unitId||message.recipient!==this.record.recipient||message.text!==this.record.text||message.type!=='TEXT'||message.idempotencyKey!==this.record.idempotencyKey)
   return createErrorResult('FORBIDDEN','CONVERSATION_SEND_SCOPE_INVALID','Invalid conversation delivery scope.',false);
  return {ok:true,data:{channel:this.id,externalMessageId:await this.deliver(),acceptedAt:new Date().toISOString()}};
 }
 async validateWebhook(){return createErrorResult<boolean>('FORBIDDEN','CONVERSATION_RECEIVE_DISABLED','This adapter only delivers an authorized reply.',false);}
 async normalizeInbound(){return createErrorResult<never>('FORBIDDEN','CONVERSATION_RECEIVE_DISABLED','This adapter only delivers an authorized reply.',false);}
}
export class RuntimeOperatorConversationDelivery implements OperatorConversationDelivery {
 constructor(private readonly database:Firestore,private readonly store:FirestoreOperatorConversationStore,
  private readonly vault:EvolutionVault,private readonly client:Pick<EvolutionV2Client,'state'|'ownerPhone'|'verifyWebhook'|'sendText'>,
  private readonly env:NodeJS.ProcessEnv=process.env){}
 async send(record:OperatorSendRecord){
  const channel=new ChannelService([new ReservedConversationAdapter(record,async()=>{
   if(record.channel==='WEB'){await this.store.assertSend(record);return 'web_'+record.id;}
   if(!record.unitId||this.env.EVOLUTION_PAIRING_ENABLED!=='true'||this.env.EVOLUTION_INBOUND_ENABLED!=='true'||this.env.EVOLUTION_ATTENDANCE_ENABLED!=='true'||this.env.PUBLIC_APP_URL!=='https://app.atendevendeia.com.br')throw activityError('CONVERSATION_CHANNEL_UNAVAILABLE','FORBIDDEN');
   requirePilotLiveFeature('WHATSAPP_OUTBOUND',record.tenantId,record.unitId,this.env);
   const credentials=await this.vault.load(record.tenantId,record.unitId);
   if(!credentials||credentials.instanceName!==evolutionInstance(record.tenantId,record.unitId)||credentials.instanceName!==record.instanceName||credentials.expectedOwnerPhone!==record.ownerPhone||credentials.expectedOwnerPhone===record.recipient)throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
   const [binding,claim,meta]=await Promise.all([
    this.database.collection('merchantEvolutionConnections').doc(channelDocId(record.tenantId,record.unitId)).get(),
    this.database.collection('evolutionPhoneReservations').doc(attendanceHash(credentials.expectedOwnerPhone)).get(),
    this.database.collection('merchantWhatsAppConnections').doc(channelDocId(record.tenantId,record.unitId)).get(),
   ]);
   if(binding.get('tenantId')!==record.tenantId||binding.get('unitId')!==record.unitId||binding.get('instanceName')!==record.instanceName||binding.get('status')!=='CONNECTED'||binding.get('ownerPhone')!==credentials.expectedOwnerPhone||binding.get('outboundLeaseId')!==record.claimId||binding.get('outboundLeaseUntil')<=Date.now()||binding.get('leaseUntil')>Date.now()||!sameAttendanceSession(binding.get('sessionEpoch'),record.sessionEpoch)||evolutionReconciliationPending(binding.get('reconciliationRequired'))||
    claim.get('tenantId')!==record.tenantId||claim.get('unitId')!==record.unitId||claim.get('instanceName')!==record.instanceName||claim.get('ownerPhone')!==credentials.expectedOwnerPhone||meta.get('status')==='ACTIVE')throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
   if(await this.client.state(credentials)!=='open'||await this.client.ownerPhone(credentials)!==credentials.expectedOwnerPhone)throw activityError('CONVERSATION_CHANNEL_UNVERIFIED','FORBIDDEN');
   await this.client.verifyWebhook(credentials,this.env.PUBLIC_APP_URL+'/api/channels/webhooks/evolution/'+record.tenantId+'/'+record.unitId);
   // Recheck membership, consent, session, conversation and send fencing after provider reads.
   await this.store.assertSend(record);
   return this.client.sendText(credentials,record.recipient,record.text);
  })]);
  const result=await channel.send({tenantId:record.tenantId,unitId:record.unitId,channel:record.channel,recipient:record.recipient,type:'TEXT',text:record.text,idempotencyKey:record.idempotencyKey});
  if(!result.ok||!result.data)throw activityError(result.error?.code??'CONVERSATION_SEND_UNCERTAIN','PROVIDER');
  return result.data.externalMessageId;
 }
}
export function createOperatorConversationRuntime(database:Firestore=getFirestore(ensureFirebaseAdminApp()),env:NodeJS.ProcessEnv=process.env){
 const store=new FirestoreOperatorConversationStore(database,Date.now,env);
 return new OperatorConversationService(store,new RuntimeOperatorConversationDelivery(database,store,new GoogleEvolutionVault(),new EvolutionV2Client(env.EVOLUTION_API_ORIGIN??''),env));
}
