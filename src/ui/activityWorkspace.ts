import {commercialRequest,scopedList,scopedRecord,type ScopedRecord} from './commercialWorkspaceApi';

export type ActivityKind='conversations'|'followups'|'recovery';
export type HandlingMode='AI'|'HUMAN'|'HANDOFF';
type Row=ScopedRecord&Record<string,unknown>;
export interface ActivityRow {
 id:string;customerId:string;customerName:string;status:string;rawStatus:string;date:string;summary:string;updatedAt:string;
 handlingMode?:HandlingMode;
}
export interface ActivityMessage {
 id:string;occurredAt:string;direction:'INBOUND'|'OUTBOUND';sender:string;type:string;text?:string;hasMedia:boolean;
}
export interface ActivityPage<T> {rows:T[];nextCursor:string|null}
export interface ActivityMedia {contentType:string;bytes:Uint8Array;fileName:string}
const channels={WEB:'Web',WHATSAPP:'WhatsApp',OTHER:'Outro canal'};
const conversationStatuses={OPEN:'Aberto',CLOSED:'Encerrado'};
const modes={AI:'IA',HUMAN:'Humano',HANDOFF:'Transferência para humano'};
const followupStatuses={SCHEDULED:'Agendado',PROCESSING:'Em processamento',COMPLETED:'Concluído',RETRY:'Nova tentativa',FAILED:'Falhou',CANCELLED:'Cancelado'};
const recoveryStatuses={OPEN:'Aberta',ACTION_PREPARED:'Ação preparada',RECOVERED:'Recuperada',DISMISSED:'Descartada'};
const recoveryReasons:Record<string,string>={LOST_OPPORTUNITY:'Oportunidade perdida',RECOVERY_STAGE:'Em recuperação',OVERDUE_NEXT_ACTION:'Próxima ação atrasada'};
const senders={CUSTOMER:'Cliente',AI:'IA',HUMAN:'Humano',SYSTEM:'Sistema'};
const types={TEXT:'Texto',IMAGE:'Imagem',AUDIO:'Áudio',VIDEO:'Vídeo',DOCUMENT:'Documento',OTHER:'Outro'};
function invalid():never{throw Error('CRM_RESPONSE_INVALID');}
function required(value:unknown):string {if(typeof value!=='string'||!value.trim())return invalid();return value;}
function time(value:unknown):string{const v=required(value);if(!Number.isFinite(Date.parse(v)))return invalid();return v;}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))return invalid();return value as Record<string,unknown>;}
function label(value:unknown,labels:Record<string,string>):string{
 const k=required(value);if(!Object.prototype.hasOwnProperty.call(labels,k))return invalid();return labels[k];
}
export function parseActivityRows(kind:ActivityKind,data:unknown,customers:unknown,tenantId:string):ActivityRow[]{
 const names=new Map(scopedList<Row>(customers,tenantId).map(row=>[row.id,required(row.name)]));
 return scopedList<Row>(data,tenantId).map(row=>{
  const customerId=required(row.customerId),customerName=names.get(customerId)??'Cliente não localizado no cadastro';
  const base={id:row.id,customerId,customerName,rawStatus:required(row.status),updatedAt:time(row.updatedAt)};
  if(kind==='conversations')return {...base,status:label(row.status,conversationStatuses),date:time(row.lastMessageAt),summary:label(row.channel,channels)+' · '+label(row.handlingMode,modes),handlingMode:required(row.handlingMode) as HandlingMode};
  if(kind==='followups')return {...base,status:label(row.status,followupStatuses),date:time(row.scheduledAt),summary:required(row.reason)};
  const reason=required(row.reason);
  return {...base,status:label(row.status,recoveryStatuses),date:time(row.detectedAt),summary:(Object.prototype.hasOwnProperty.call(recoveryReasons,reason)?recoveryReasons[reason]:'Motivo registrado')+' — '+required(row.strategy)};
 });
}
export function parseActivityMessages(data:unknown,tenantId:string,conversation:Pick<ActivityRow,'id'|'customerId'>):ActivityMessage[]{
 return scopedList<Row>(data,tenantId).map<ActivityMessage>(row=>{
  if(row.conversationId!==conversation.id||row.customerId!==conversation.customerId)throw Error('CRM_SCOPE_INVALID');
  const direction=row.direction;
  if(direction!=='INBOUND'&&direction!=='OUTBOUND')return invalid();
  if(row.text!==undefined&&typeof row.text!=='string')return invalid();
  if(row.mediaRef!==undefined&&typeof row.mediaRef!=='string')return invalid();
  return {id:row.id,occurredAt:time(row.occurredAt),direction,sender:label(row.senderType,senders),type:label(row.type,types),hasMedia:row.type!=='TEXT'&&typeof row.mediaRef==='string'&&!!row.mediaRef.trim(),...(typeof row.text==='string'?{text:row.text}:{})};
 }).sort((x,y)=>Date.parse(x.occurredAt)-Date.parse(y.occurredAt)||x.id.localeCompare(y.id));
}
function page(value:unknown):{items:unknown;nextCursor:string|null;customers:unknown}{
 const v=object(value);
 if(!Array.isArray(v.items)||v.items.length>25||!(v.nextCursor===null||typeof v.nextCursor==='string'&&v.nextCursor.length>0&&v.nextCursor.length<=4096))return invalid();
 return {items:v.items,nextCursor:v.nextCursor as string|null,customers:v.customers};
}
function pageQuery(cursor:string|null){return '?limit=25'+(cursor?'&cursor='+encodeURIComponent(cursor):'');}
const routes:Record<ActivityKind,string>={conversations:'/api/conversations',followups:'/api/followups',recovery:'/api/recovery'};
const conversationPath=(id:string)=>'/api/conversations/'+encodeURIComponent(id);
export async function readActivity(kind:ActivityKind,tenantId:string,signal:AbortSignal,cursor:string|null=null):Promise<ActivityPage<ActivityRow>>{
 const data=page(await commercialRequest(tenantId,routes[kind]+pageQuery(cursor),signal));
 return {rows:parseActivityRows(kind,data.items,data.customers,tenantId),nextCursor:data.nextCursor};
}
export async function readActivityConversation(tenantId:string,conversation:ActivityRow,signal:AbortSignal):Promise<ActivityRow>{
 const data=scopedRecord<Row>(await commercialRequest(tenantId,conversationPath(conversation.id),signal),tenantId,conversation.id);
 if(data.customerId!==conversation.customerId)throw Error('CRM_SCOPE_INVALID');
 return parseActivityRows('conversations',[data],[{id:conversation.customerId,tenantId,name:conversation.customerName}],tenantId)[0];
}
export async function readActivityMessages(tenantId:string,conversation:Pick<ActivityRow,'id'|'customerId'>,signal:AbortSignal,cursor:string|null=null):Promise<ActivityPage<ActivityMessage>>{
 const data=page(await commercialRequest(tenantId,conversationPath(conversation.id)+'/messages'+pageQuery(cursor),signal));
 return {rows:parseActivityMessages(data.items,tenantId,conversation),nextCursor:data.nextCursor};
}
export async function changeActivityHandling(tenantId:string,conversation:ActivityRow,handlingMode:HandlingMode,signal:AbortSignal):Promise<void>{
 const data=scopedRecord<Row>(await commercialRequest(tenantId,conversationPath(conversation.id)+'/handling',signal,'POST',{handlingMode,expectedUpdatedAt:conversation.updatedAt}),tenantId,conversation.id);
 if(data.customerId!==conversation.customerId||data.handlingMode!==handlingMode)throw Error('CRM_SCOPE_INVALID');
 time(data.updatedAt);
}
export async function sendActivityMessage(tenantId:string,conversation:ActivityRow,text:string,idempotencyKey:string,signal:AbortSignal):Promise<void>{
 const data=object(await commercialRequest(tenantId,conversationPath(conversation.id)+'/send',signal,'POST',{text,idempotencyKey,expectedUpdatedAt:conversation.updatedAt}));
 if(data.status!=='SENT'||typeof data.duplicate!=='boolean')return invalid();
 const messages=parseActivityMessages([data.message],tenantId,conversation);
 if(messages[0].direction!=='OUTBOUND'||messages[0].sender!=='Humano'||messages[0].text!==text) return invalid();
 const current=scopedRecord<Row>(data.conversation,tenantId,conversation.id);
 if(current.customerId!==conversation.customerId)throw Error('CRM_SCOPE_INVALID');
 time(current.updatedAt);
}
export function followupSchedule(value:string):string{
 value=value.trim();
 const match=/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(value);
 const day=match?new Date(match[1]+'T00:00:00.000Z'):new Date(NaN);
 if(!match||!Number.isFinite(day.valueOf())||day.toISOString().slice(0,10)!==match[1]||!Number.isFinite(Date.parse(value)))throw Error('CRM_DATE_INVALID');
 return new Date(value).toISOString();
}
export async function createActivityFollowup(tenantId:string,conversation:ActivityRow,input:{reason:string;scheduledAt:string;idempotencyKey:string},signal:AbortSignal):Promise<void>{
 const data=scopedRecord<Row>(await commercialRequest(tenantId,'/api/followups',signal,'POST',{customerId:conversation.customerId,conversationId:conversation.id,...input,scheduledAt:followupSchedule(input.scheduledAt)}),tenantId);
 if(data.customerId!==conversation.customerId||data.conversationId!==conversation.id)throw Error('CRM_SCOPE_INVALID');
 label(data.status,followupStatuses);
 time(data.updatedAt);
}
export async function updateActivityFollowup(tenantId:string,row:ActivityRow,action:'cancel'|'execute',outcome:'COMPLETED'|'RETRY'|'FAILED',signal:AbortSignal):Promise<void>{
 const data=scopedRecord<Row>(await commercialRequest(tenantId,'/api/followups/'+encodeURIComponent(row.id)+'/'+action,signal,'POST',{expectedUpdatedAt:row.updatedAt,...(action==='execute'?{outcome}:{})}),tenantId,row.id);
 if(data.customerId!==row.customerId)throw Error('CRM_SCOPE_INVALID');
 label(data.status,followupStatuses);time(data.updatedAt);
}
export async function detectActivityRecovery(tenantId:string,signal:AbortSignal):Promise<number>{
 return scopedList<Row>(await commercialRequest(tenantId,'/api/recovery/detect',signal,'POST',{}),tenantId).length;
}
export async function prepareActivityRecovery(tenantId:string,row:ActivityRow,signal:AbortSignal):Promise<string>{
 const data=scopedRecord<Row>(await commercialRequest(tenantId,'/api/recovery/'+encodeURIComponent(row.id)+'/actions',signal,'POST',{expectedUpdatedAt:row.updatedAt}),tenantId);
 if(data.customerId!==row.customerId||data.candidateId!==row.id)throw Error('CRM_SCOPE_INVALID');
 if(typeof data.requiresHumanApproval!=='boolean'||!['PREPARED','APPROVAL_REQUIRED','APPROVED'].includes(String(data.status)))return invalid();
 return data.requiresHumanApproval?'Ação preparada. A aprovação humana continua necessária antes de qualquer execução.':'Ação preparada e registrada para acompanhamento.';
}
const mediaTypes=new Set(['image/jpeg','image/png','image/webp','image/gif','audio/mpeg','audio/ogg','audio/wav','video/mp4','video/webm','application/pdf']);
export async function readActivityMedia(tenantId:string,conversationId:string,messageId:string,signal:AbortSignal):Promise<ActivityMedia>{
 const data=object(await commercialRequest(tenantId,conversationPath(conversationId)+'/messages/'+encodeURIComponent(messageId)+'/media',signal));
 if(data.tenantId!==tenantId||data.conversationId!==conversationId||data.messageId!==messageId)throw Error('CRM_SCOPE_INVALID');
 const contentType=required(data.contentType),contentBase64=required(data.contentBase64),fileName=required(data.fileName);
 if(!mediaTypes.has(contentType)||contentBase64.length>800_000||(contentBase64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64))||fileName.length>128||/[\x00-\x1f\x7f/\\]/.test(fileName))return invalid();
 const binary=atob(contentBase64),bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
 if(!bytes.length)return invalid();
 return {contentType,bytes,fileName};
}
