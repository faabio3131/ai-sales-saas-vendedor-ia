import {FieldPath,type Query,type QueryDocumentSnapshot,type Transaction} from 'firebase-admin/firestore';
import {performance} from 'node:perf_hooks';
import {ApplicationError} from '../infrastructure/errors';

/** Bounds per reconstructed report, not a promise of production throughput.
 * All pages MUST use the caller's existing read-only transaction. */
export const HORIZONTAL_READ_LIMITS=Object.freeze({
 pageSize:250,sourceRows:10000,sectorRows:5000,foodEvents:60000,fiscalEvents:20000,versions:40000,
 documents:120000,requests:16000,elapsedMs:90000,parallel:8,
});
function unavailable(code='FINANCE_SOURCE_LIMIT_EXCEEDED'):never{
 throw new ApplicationError({category:'CONFLICT',code,message:'Financial reconstruction exceeded its safe read envelope; no partial totals were published.'});
}
export class HorizontalReadBudget{
 private docs=0;private calls=0;private readonly started:number;
 constructor(private readonly maxDocuments:number=HORIZONTAL_READ_LIMITS.documents,
  private readonly maxRequests:number=HORIZONTAL_READ_LIMITS.requests,
  private readonly maxElapsedMs:number=HORIZONTAL_READ_LIMITS.elapsedMs,
  private readonly clock=()=>performance.now()){
  this.started=clock();
  for(const n of [maxDocuments,maxRequests,maxElapsedMs])if(!Number.isSafeInteger(n)||n<1)unavailable();
 }
 checkpoint(){
  if(this.clock()-this.started>=this.maxElapsedMs)unavailable('FINANCE_RECONSTRUCTION_TIME_LIMIT');
 }
 beforeRead(){this.checkpoint();if(++this.calls>this.maxRequests)unavailable();}
 afterRead(count:number){
  this.checkpoint();
  if(!Number.isSafeInteger(count)||count<0||!Number.isSafeInteger(this.docs+count)||this.docs+count>this.maxDocuments)unavailable();
  this.docs+=count;
 }
 usage(){return {documents:this.docs,requests:this.calls};}
}
/** Stable full-path document ordering is required for collection-group cursors.
 * A final one-row probe distinguishes exactly-at-cap from truncated results. */
export async function readBoundedPages(tx:Pick<Transaction,'get'>,query:Query,maxRows:number,budget:HorizontalReadBudget,
 pageSize:number=HORIZONTAL_READ_LIMITS.pageSize,overflowCode='FINANCE_SOURCE_LIMIT_EXCEEDED'):Promise<{docs:QueryDocumentSnapshot[];size:number;empty:boolean}>{
 if(!Number.isSafeInteger(maxRows)||maxRows<0||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500)unavailable();
 const docs:QueryDocumentSnapshot[]=[],seen=new Set<string>();
 const base=query.orderBy(FieldPath.documentId());
 let cursor:QueryDocumentSnapshot|undefined;
 for(;;){
  const limit=Math.min(pageSize,maxRows-docs.length+1);
  budget.beforeRead();
  const page=await tx.get((cursor?base.startAfter(cursor):base).limit(limit));
  budget.afterRead(page.size);
  if(page.size!==page.docs.length||page.size>limit)unavailable('FINANCE_SOURCE_CURSOR_INVALID');
  if(docs.length+page.size>maxRows)unavailable(overflowCode);
  for(const d of page.docs){
   if(seen.has(d.ref.path))unavailable('FINANCE_SOURCE_CURSOR_INVALID');
   seen.add(d.ref.path);docs.push(d);
  }
  if(page.size<limit)break;
  cursor=page.docs.at(-1);
  if(!cursor)unavailable('FINANCE_SOURCE_CURSOR_INVALID');
 }
 return {docs,size:docs.length,empty:docs.length===0};
}
/** Keep a small bounded group of reads in flight, and settle every read before
 * propagating a failure. No retries or partial success. */
export async function mapReadBatches<T,R>(rows:readonly T[],read:(row:T)=>Promise<R>,parallel:number=HORIZONTAL_READ_LIMITS.parallel):Promise<R[]>{
 if(!Number.isSafeInteger(parallel)||parallel<1||parallel>HORIZONTAL_READ_LIMITS.parallel)unavailable();
 const output:R[]=[];
 for(let i=0;i<rows.length;i+=parallel){
  const batch=await Promise.allSettled(rows.slice(i,i+parallel).map(row=>Promise.resolve().then(()=>read(row))));
  const failed=batch.find(r=>r.status==='rejected');
  if(failed?.status==='rejected')throw failed.reason;
  for(const result of batch)if(result.status==='fulfilled')output.push(result.value);
 }
 return output;
}
