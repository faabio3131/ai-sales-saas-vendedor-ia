import type {Customer} from '../customers/model';
import {FUNNEL_STAGES,type Lead,type Opportunity,type FunnelStage} from '../leads/model';
import {scopedList,scopedRecord,type ScopedRecord} from './commercialWorkspaceApi';

export type CrmData={customers:Customer[];leads:Lead[];opportunities:Opportunity[]};
export const LEAD_TEXT_FIELDS=['interest','purchaseIntent','urgency','objection','sentiment','nextAction'] as const;
export const LEAD_LABELS:Record<typeof LEAD_TEXT_FIELDS[number],string>={interest:'Interesse',purchaseIntent:'Intenção de compra',urgency:'Urgência',objection:'Objeção',sentiment:'Sentimento',nextAction:'Próxima ação'};
export const LEAD_MAX:Record<typeof LEAD_TEXT_FIELDS[number],number>={interest:500,purchaseIntent:100,urgency:100,objection:500,sentiment:100,nextAction:500};
export type LeadDraft=Record<typeof LEAD_TEXT_FIELDS[number],string>&{budget:string};
export type OpportunityDraft={title:string;value:string;nextAction:string;nextActionAt:string;lostReason:string};
export const blankLead=():LeadDraft=>({interest:'',purchaseIntent:'',urgency:'',objection:'',sentiment:'',nextAction:'',budget:''});
export const blankOpportunity=():OpportunityDraft=>({title:'',value:'',nextAction:'',nextActionAt:'',lostReason:''});
const fail=():never=>{throw Error('CRM_RESPONSE_INVALID');};
const text=(v:unknown,max:number)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const id=(v:unknown)=>text(v,200)&&!/[\/\x00-\x1f]/.test(String(v));
const minor=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const opt=(v:unknown,valid:(v:unknown)=>boolean)=>v===undefined||valid(v);
function base(row:ScopedRecord&{createdAt:string;updatedAt:string}){
 if(!id(row.id)||!iso(row.createdAt)||!iso(row.updatedAt)||row.updatedAt<row.createdAt)fail();
}
export function customerRecord(value:unknown,tenant:string,expectedId?:string){
 const r=scopedRecord<Customer>(value,tenant,expectedId);base(r);
 if(!text(r.name,160)||!['ACTIVE','INACTIVE'].includes(r.status)||!opt(r.phone,v=>text(v,30))||
  !opt(r.email,v=>text(v,254))||!Array.isArray(r.externalIdentities)||r.externalIdentities.length>20||
  r.externalIdentities.some(x=>!x||!text(x.source,60)||!text(x.value,300)))fail();
 return r;
}
export function leadRecord(value:unknown,tenant:string,expectedId?:string){
 const r=scopedRecord<Lead>(value,tenant,expectedId);base(r);
 if(!id(r.customerId)||!FUNNEL_STAGES.includes(r.stage)||!opt(r.conversationId,id)||
  LEAD_TEXT_FIELDS.some(k=>!opt(r[k],v=>text(v,LEAD_MAX[k])))||
  !opt(r.budgetMinor,minor)||!opt(r.confidence,v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1))fail();
 return r;
}
export function opportunityRecord(value:unknown,tenant:string,expectedId?:string){
 const r=scopedRecord<Opportunity>(value,tenant,expectedId);base(r);
 if(!id(r.customerId)||!opt(r.leadId,id)||!FUNNEL_STAGES.includes(r.stage)||r.currency!=='BRL'||
  !opt(r.title,v=>text(v,160))||!opt(r.nextAction,v=>text(v,500))||
  !opt(r.lostReason,v=>text(v,500))||!opt(r.nextActionAt,iso)||!opt(r.estimatedValueMinor,minor))fail();
 return r;
}
export function parseCrmData(customers:unknown,leads:unknown,opportunities:unknown,tenant:string):CrmData{
 const c=scopedList<Customer>(customers,tenant).map(v=>customerRecord(v,tenant)),
  l=scopedList<Lead>(leads,tenant).map(v=>leadRecord(v,tenant)),
  o=scopedList<Opportunity>(opportunities,tenant).map(v=>opportunityRecord(v,tenant));
 const customerIds=new Set(c.map(v=>v.id)),leadOwners=new Map(l.map(v=>[v.id,v.customerId]));
 if(l.some(v=>!customerIds.has(v.customerId))||o.some(v=>!customerIds.has(v.customerId)||v.leadId!==undefined&&leadOwners.get(v.leadId)!==v.customerId))fail();
 return {customers:c,leads:l,opportunities:o};
}
export function brlMinor(raw:string):number|undefined{
 const v=raw.trim().replace(',','.');
 if(!v)return undefined;
 if(v.length>20||!/^\d+(\.\d{1,2})?$/.test(v))throw Error('CRM_AMOUNT_INVALID');
 const [whole,decimal='']=v.split('.');
 // BigInt avoids floating point rounding at the safe-integer boundary.
 const amount=BigInt(whole)*100n+BigInt(decimal.padEnd(2,'0'));
 if(amount>BigInt(Number.MAX_SAFE_INTEGER))throw Error('CRM_AMOUNT_INVALID');
 return Number(amount);
}
const brl=(n:number|undefined)=>n===undefined?'':(BigInt(n)/100n).toString()+','+(BigInt(n)%100n).toString().padStart(2,'0');
export function leadDraft(row:Lead):LeadDraft{
 return {...Object.fromEntries(LEAD_TEXT_FIELDS.map(k=>[k,row[k]??''])) as Omit<LeadDraft,'budget'>,budget:brl(row.budgetMinor)};
}
export function leadFields(d:LeadDraft,original?:Lead){
 const patch:Record<string,unknown>={};
 for(const k of LEAD_TEXT_FIELDS){
  const next=d[k].trim();
  if(next.length>LEAD_MAX[k])throw Error('CRM_INPUT_INVALID');
  if(next!==(original?.[k]??''))patch[k]=next||null;
 }
 const amount=brlMinor(d.budget);
 if(amount!==original?.budgetMinor)patch.budgetMinor=amount??null;
 return patch;
}
export function opportunityDraft(row:Opportunity):OpportunityDraft{
 return {title:row.title??'',value:brl(row.estimatedValueMinor),nextAction:row.nextAction??'',nextActionAt:row.nextActionAt??'',lostReason:row.lostReason??''};
}
export function opportunityFields(d:OpportunityDraft,original?:Opportunity){
 const patch:Record<string,unknown>={};
 for(const [k,max] of [['title',160],['nextAction',500],['lostReason',500]] as const){
  const next=d[k].trim();
  if(next.length>max)throw Error('CRM_INPUT_INVALID');
  if(next!==(original?.[k]??''))patch[k]=next||null;
 }
 const amount=brlMinor(d.value);
 if(amount!==original?.estimatedValueMinor)patch.estimatedValueMinor=amount??null;
 const time=d.nextActionAt.trim();
 if(time!==(original?.nextActionAt??'')){
  // Require an explicit offset. Never interpret a local appointment as UTC.
  if(time){
   const match=/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(time);
   const day=match?new Date(match[1]+'T00:00:00.000Z'):new Date(NaN);
   if(!match||!Number.isFinite(day.valueOf())||day.toISOString().slice(0,10)!==match[1]||!Number.isFinite(Date.parse(time)))throw Error('CRM_DATE_INVALID');
  }
  patch.nextActionAt=time?new Date(time).toISOString():null;
 }
 return patch;
}
export function createFields(patch:Record<string,unknown>){return Object.fromEntries(Object.entries(patch).filter(([,v])=>v!==null));}
export function stagePatch(stage:FunnelStage,original:{stage:FunnelStage;updatedAt:string},fields:Record<string,unknown>){
 return {...fields,...(stage!==original.stage?{stage}:{}),expectedUpdatedAt:original.updatedAt};
}
