import {createHash,randomUUID} from 'node:crypto';
import {getFirestore,type Firestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {crmId} from '../infrastructure/crmWrites';
import type {TenantContext} from '../types/contracts';
import {activityError} from './operatorWorkspace';

export interface ConversationMedia {
 tenantId:string;conversationId:string;messageId:string;contentType:string;fileName:string;contentBase64:string;
}
export interface ConversationMediaAsset extends ConversationMedia {schemaVersion:1;id:string;mediaRef:string;sha256:string;}
export const conversationMediaId=(tenantId:string,conversationId:string,messageId:string,mediaRef:string)=>createHash('sha256').update(JSON.stringify([tenantId,conversationId,messageId,mediaRef])).digest('hex');
export interface ConversationMediaPort {read(ctx:TenantContext,conversationId:string,messageId:string):Promise<ConversationMedia>;}
const types=new Set(['image/jpeg','image/png','image/webp','image/gif','audio/mpeg','audio/ogg','audio/wav','video/mp4','video/webm','application/pdf']);
/** Small private media assets only. No caller-controlled URL is fetched or returned. */
export function validateConversationMedia(asset:ConversationMediaAsset):ConversationMedia{
 if(asset.schemaVersion!==1||!types.has(asset.contentType)||typeof asset.contentBase64!=='string'||!asset.contentBase64||asset.contentBase64.length>800000||
  typeof asset.fileName!=='string'||!asset.fileName||asset.fileName.length>128||/[\\/\x00-\x1f\x7f]/.test(asset.fileName))throw activityError('CONVERSATION_MEDIA_INVALID','PROVIDER');
 const data=Buffer.from(asset.contentBase64,'base64');
 if(!data.length||data.toString('base64')!==asset.contentBase64||createHash('sha256').update(data).digest('hex')!==asset.sha256)throw activityError('CONVERSATION_MEDIA_INVALID','PROVIDER');
 const magic=asset.contentType==='image/png'?data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
  asset.contentType==='image/jpeg'?data[0]===255&&data[1]===216&&data[2]===255:
  asset.contentType==='image/gif'?/^GIF8[79]a/.test(data.toString('ascii',0,6)):
  asset.contentType==='image/webp'?data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP':
  asset.contentType==='application/pdf'?data.toString('ascii',0,5)==='%PDF-':
  asset.contentType==='audio/ogg'?data.toString('ascii',0,4)==='OggS':
  asset.contentType==='audio/wav'?data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WAVE':
  asset.contentType==='audio/mpeg'?data.toString('ascii',0,3)==='ID3'||data[0]===255&&(data[1]&224)===224:
  asset.contentType==='video/mp4'?data.toString('ascii',4,8)==='ftyp':data.subarray(0,4).equals(Buffer.from([26,69,223,163]));
 if(!magic)throw activityError('CONVERSATION_MEDIA_INVALID','PROVIDER');
 const {tenantId,conversationId,messageId,contentType,fileName,contentBase64}=asset;
 return {tenantId,conversationId,messageId,contentType,fileName,contentBase64};
}
/** Only trusted ingestion adapters may write conversationMediaAssets. Firestore client rules deny it. */
export class FirestoreConversationMediaPort implements ConversationMediaPort {
 constructor(private readonly database:Firestore=getFirestore(ensureFirebaseAdminApp())){}
 async read(ctx:TenantContext,conversationId:string,messageId:string):Promise<ConversationMedia>{
  crmId(conversationId);crmId(messageId);
  if(!ctx.userId||!['OWNER','ADMIN'].includes(ctx.role??''))throw activityError('CONVERSATION_ROLE_DENIED','FORBIDDEN');
  return this.database.runTransaction(async tx=>{
   const [member,c,m]=await Promise.all([tx.get(this.database.collection('users').doc(crmId(ctx.userId))),tx.get(this.database.collection('conversations').doc(conversationId)),tx.get(this.database.collection('messages').doc(messageId))]);
   if(member.get('tenantId')!==ctx.tenantId||member.get('status')!=='ACTIVE'||member.get('role')!==ctx.role)throw activityError('CONVERSATION_ROLE_DENIED','FORBIDDEN');
   if(c.get('tenantId')!==ctx.tenantId||c.get('id')!==conversationId||m.get('tenantId')!==ctx.tenantId||m.get('conversationId')!==conversationId||m.get('id')!==messageId||m.get('customerId')!==c.get('customerId'))throw activityError('CONVERSATION_MEDIA_NOT_FOUND','NOT_FOUND');
   const mediaRef=m.get('mediaRef');
   if(typeof mediaRef!=='string'||!mediaRef||mediaRef.length>2000)throw activityError('CONVERSATION_MEDIA_UNAVAILABLE','NOT_FOUND');
   const id=conversationMediaId(ctx.tenantId,conversationId,messageId,mediaRef),asset=(await tx.get(this.database.collection('conversationMediaAssets').doc(id))).data() as ConversationMediaAsset|undefined;
   if(!asset)throw activityError('CONVERSATION_MEDIA_UNAVAILABLE','NOT_FOUND');
   if(asset.id!==id||asset.tenantId!==ctx.tenantId||asset.conversationId!==conversationId||asset.messageId!==messageId||asset.mediaRef!==mediaRef)throw activityError('CONVERSATION_MEDIA_INVALID','PROVIDER');
   const result=validateConversationMedia(asset);
   tx.create(this.database.collection('activityAudit').doc(randomUUID()),{tenantId:ctx.tenantId,conversationId,messageId,actorId:ctx.userId,action:'CONVERSATION_MEDIA_READ',occurredAt:new Date().toISOString()});
   return result;
  });
 }
}
