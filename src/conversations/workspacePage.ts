import {createHash} from 'node:crypto';
import type {Query} from 'firebase-admin/firestore';
import {ApplicationError} from '../infrastructure/errors';

export interface WorkspacePageInput {limit:number;cursor?:string;}
export interface WorkspacePage<T> {items:T[];nextCursor:string|null;}
const invalid=()=>new ApplicationError({category:'VALIDATION',code:'ACTIVITY_PAGE_INVALID',message:'A valid scoped page is required.'});
export function workspacePageInput(query:Record<string,unknown>):WorkspacePageInput|undefined{
 if(query.limit===undefined&&query.cursor===undefined)return undefined;
 if(typeof query.limit!=='string'||!/^([1-9]|[1-4][0-9]|50)$/.test(query.limit)||
    query.cursor!==undefined&&(typeof query.cursor!=='string'||query.cursor.length>1500))throw invalid();
 return {limit:Number(query.limit),...(typeof query.cursor==='string'?{cursor:query.cursor}:{})};
}
const scopeHash=(scope:string[])=>createHash('sha256').update(JSON.stringify(scope)).digest('hex');
export function pageAfter(scope:string[],cursor?:string):{value:string;id:string}|undefined{
 if(cursor===undefined)return undefined;
 try{
  if(!/^[A-Za-z0-9_-]+$/.test(cursor)||cursor.length>1500)throw invalid();
  const decoded=Buffer.from(cursor,'base64url');
  if(decoded.toString('base64url')!==cursor)throw invalid();
  const c=JSON.parse(decoded.toString('utf8')) as {v?:unknown;s?:unknown;t?:unknown;i?:unknown};
  if(c.v!==1||c.s!==scopeHash(scope)||typeof c.t!=='string'||!Number.isFinite(Date.parse(c.t))||
   typeof c.i!=='string'||!c.i||c.i.length>256||c.i.includes('/'))throw invalid();
  return {value:c.t,id:c.i};
 }catch{throw invalid();}
}
export function finishPage<T extends {id:string}>(scope:string[],rows:T[],input:WorkspacePageInput,time:(row:T)=>string):WorkspacePage<T>{
 const items=rows.slice(0,input.limit),last=items.at(-1);
 return {items,nextCursor:rows.length>input.limit&&last?Buffer.from(JSON.stringify({v:1,s:scopeHash(scope),t:time(last),i:last.id})).toString('base64url'):null};
}
export async function readWorkspacePage<T extends {id:string;tenantId:string}>(query:Query,scope:string[],field:string,direction:'asc'|'desc',input:WorkspacePageInput):Promise<WorkspacePage<T>>{
 if(!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>50)throw invalid();
 const after=pageAfter(scope,input.cursor);
 let q=query.orderBy(field,direction).orderBy('__name__',direction);
 if(after)q=q.startAfter(after.value,after.id);
 const rows=(await q.limit(input.limit+1).get()).docs.map(doc=>{
  const row=doc.data() as T;
  if(row.id!==doc.id||row.tenantId!==scope[0])throw new ApplicationError({category:'CONFLICT',code:'ACTIVITY_SCOPE_INVALID',message:'Activity data requires review.'});
  return row;
 });
 return finishPage(scope,rows,input,row=>(row as unknown as Record<string,string>)[field]);
}
