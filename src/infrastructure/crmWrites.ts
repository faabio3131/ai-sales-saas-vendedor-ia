import {isDeepStrictEqual} from 'node:util';
import {ApplicationError} from './errors';

/** Keep absent optional fields out of Firestore without changing database-wide settings. */
export function definedFields<T extends object>(row:T):T{
 return Object.fromEntries(Object.entries(row).filter(([,v])=>v!==undefined)) as T;
}
export function crmInput(input:unknown,keys:readonly string[]):void{
 if(!input||typeof input!=='object'||Array.isArray(input)||
  Object.keys(input).some(k=>!keys.includes(k)))
  throw new ApplicationError({category:'VALIDATION',code:'CRM_INPUT_INVALID',message:'Invalid CRM fields.'});
}
export function crmId(value:unknown):string{
 if(typeof value!=='string'||!value.trim()||value.trim().length>200||/[\/\x00-\x1f]/.test(value)||['.','..'].includes(value.trim())||/^__.*__$/.test(value.trim()))
  throw new ApplicationError({category:'VALIDATION',code:'CRM_INPUT_INVALID',message:'Invalid CRM identifier.'});
 return value.trim();
}
export function crmConflict():never{
 throw new ApplicationError({category:'CONFLICT',code:'CRM_CONCURRENT_STATE_CHANGED',message:'CRM record changed; reload before saving.'});
}
export function assertCrmRevision(current:{updatedAt:string},expected:unknown):void{
 if(expected!==undefined&&(typeof expected!=='string'||expected!==current.updatedAt))crmConflict();
}
export function sameCrmSnapshot<T extends object>(current:T,expected:T|undefined):boolean{
 return expected===undefined||isDeepStrictEqual(definedFields(current),definedFields(expected));
}

/** Even two edits in the same clock tick must carry distinct browser revisions. */
export function nextCrmRevision(current:{updatedAt:string},now=Date.now()):string{
 const previous=Date.parse(current.updatedAt);
 const next=Math.max(now,previous+1);
 if(!Number.isFinite(next)||next>8640000000000000)crmConflict();
 return new Date(next).toISOString();
}
export function assertEvolutionIdentityPreserved(before:{id:string;phone?:string;externalIdentities:{source:string;value:string}[]} | undefined,
 after:{id:string;phone?:string;externalIdentities:{source:string;value:string}[]}):void{
 const own=(x:typeof after)=>x.externalIdentities.filter(i=>i.source.toLowerCase()==='evolution');
 const next=own(after),previous=before?own(before):[];
 if(!isDeepStrictEqual(next,previous)||(before&&(before.id.startsWith('evo_')||previous.length>0)&&before.phone!==after.phone)||
  (!before&&after.id.startsWith('evo_')))
  throw new ApplicationError({category:'CONFLICT',code:'CRM_CHANNEL_IDENTITY_IMMUTABLE',message:'Authenticated channel identity cannot be edited by CRM.'});
}
