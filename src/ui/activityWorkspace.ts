import {commercialRequest,scopedList,type ScopedRecord} from './commercialWorkspaceApi';

export type ActivityKind='conversations'|'followups'|'recovery';
type Row=ScopedRecord&Record<string,unknown>;
export interface ActivityRow {
 id:string;customerId:string;customerName:string;status:string;date:string;summary:string;
}
export interface ActivityMessage {
 id:string;occurredAt:string;direction:'INBOUND'|'OUTBOUND';sender:string;type:string;text?:string;
}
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
function label(value:unknown,labels:Record<string,string>):string{
 const k=required(value);if(!Object.prototype.hasOwnProperty.call(labels,k))return invalid();return labels[k];
}
export function parseActivityRows(kind:ActivityKind,data:unknown,customers:unknown,tenantId:string):ActivityRow[]{
 const names=new Map(scopedList<Row>(customers,tenantId).map(row=>[row.id,required(row.name)]));
 const rows=scopedList<Row>(data,tenantId).map(row=>{
  const customerId=required(row.customerId),customerName=names.get(customerId)??'Cliente não localizado no cadastro';
  const base={id:row.id,customerId,customerName};
  if(kind==='conversations')return {...base,status:label(row.status,conversationStatuses),date:time(row.lastMessageAt),summary:label(row.channel,channels)+' · '+label(row.handlingMode,modes)};
  if(kind==='followups')return {...base,status:label(row.status,followupStatuses),date:time(row.scheduledAt),summary:required(row.reason)};
  const reason=required(row.reason);
  return {...base,status:label(row.status,recoveryStatuses),date:time(row.detectedAt),summary:(Object.prototype.hasOwnProperty.call(recoveryReasons,reason)?recoveryReasons[reason]:'Motivo registrado')+' — '+required(row.strategy)};
 });
 return rows.sort((x,y)=>Date.parse(y.date)-Date.parse(x.date)||x.id.localeCompare(y.id));
}
export function parseActivityMessages(data:unknown,tenantId:string,conversation:Pick<ActivityRow,'id'|'customerId'>):ActivityMessage[]{
 return scopedList<Row>(data,tenantId).map<ActivityMessage>(row=>{
  if(row.conversationId!==conversation.id||row.customerId!==conversation.customerId)throw Error('CRM_SCOPE_INVALID');
  const direction=row.direction;
  if(direction!=='INBOUND'&&direction!=='OUTBOUND')return invalid();
  if(row.text!==undefined&&typeof row.text!=='string')return invalid();
  return {id:row.id,occurredAt:time(row.occurredAt),direction,sender:label(row.senderType,senders),type:label(row.type,types),...(typeof row.text==='string'?{text:row.text}:{})};
 }).sort((x,y)=>Date.parse(x.occurredAt)-Date.parse(y.occurredAt)||x.id.localeCompare(y.id));
}
const routes:Record<ActivityKind,string>={conversations:'/api/conversations',followups:'/api/followups',recovery:'/api/recovery'};
export async function readActivity(kind:ActivityKind,tenantId:string,signal:AbortSignal):Promise<ActivityRow[]>{
 const [data,customers]=await Promise.all([
  commercialRequest(tenantId,routes[kind],signal),commercialRequest(tenantId,'/api/customers',signal),
 ]);
 return parseActivityRows(kind,data,customers,tenantId);
}
export async function readActivityMessages(tenantId:string,conversation:Pick<ActivityRow,'id'|'customerId'>,signal:AbortSignal):Promise<ActivityMessage[]>{
 const data=await commercialRequest(tenantId,'/api/conversations/'+encodeURIComponent(conversation.id)+'/messages',signal);
 return parseActivityMessages(data,tenantId,conversation);
}
