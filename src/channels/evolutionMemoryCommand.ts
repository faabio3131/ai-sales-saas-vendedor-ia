import {normalizedQuestion} from '../business/service';
export type EvolutionMemoryAction='GRANT'|'REVOKE';
export function memoryCommand(text:string):EvolutionMemoryAction|null{
 const q=normalizedQuestion(text);
 if(/^autorizo (a )?memoria comercial$/.test(q))return 'GRANT';
 if(/^(revogo (a )?memoria comercial|nao autorizo (a )?memoria comercial|esqueca minha memoria comercial)$/.test(q))return 'REVOKE';
 return null;
}
export interface InboundPointer {id:string;occurredAt:string;}
export interface MemoryDecision {eventId:string;action:EvolutionMemoryAction;occurredAt:string;sessionEpoch:string;}
export function recentPointers(raw:unknown):InboundPointer[]{
 if(!Array.isArray(raw)||raw.length>6)return [];
 return raw.filter((x):x is InboundPointer=>!!x&&typeof x==='object'&&/^[a-f0-9]{64}$/.test(x.id)&&typeof x.occurredAt==='string'&&Number.isFinite(Date.parse(x.occurredAt)));
}
export function recordPointer(raw:unknown,next:InboundPointer):InboundPointer[]{
 return [...recentPointers(raw).filter(x=>x.id!==next.id),next].sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)).slice(-6);
}
export function shouldRecordMemoryDecision(prior:unknown,next:MemoryDecision):boolean{
 if(!prior)return true;
 if(typeof prior!=='object')return false;
 const p=prior as Partial<MemoryDecision>;
 if(typeof p.occurredAt!=='string'||!Number.isFinite(Date.parse(p.occurredAt))||!['GRANT','REVOKE'].includes(p.action??''))return false;
 return next.occurredAt>p.occurredAt||next.occurredAt===p.occurredAt&&next.action==='REVOKE'&&p.action!=='REVOKE';
}
