import {describe,it,expect} from 'vitest';
import type {Query,QueryDocumentSnapshot,Transaction} from 'firebase-admin/firestore';
import {HorizontalReadBudget,readBoundedPages,mapReadBatches,HORIZONTAL_READ_LIMITS} from '../src/finance/horizontalReadBudget';
import {requireHorizontalReadMode} from '../src/finance/horizontalReadMode';
function fixture(n:number,replay=false){
 const docs=Array.from({length:n},(_,i)=>({id:'row-'+(i%1000),ref:{path:'units/'+String(Math.floor(i/1000)).padStart(3,'0')+'/rows/'+String(i%1000).padStart(4,'0')}})) as QueryDocumentSnapshot[];
 type FakeQuery={offset:number;max:number;orderBy:()=>FakeQuery;startAfter:(d:QueryDocumentSnapshot)=>FakeQuery;limit:(n:number)=>FakeQuery};
 const make=(offset=0,max=500):FakeQuery=>({offset,max,orderBy:()=>make(offset,max),startAfter:d=>make(replay?0:docs.indexOf(d)+1,max),limit:n=>make(offset,n)});
 const query=make() as unknown as Query;
 const tx={get:async(q:FakeQuery)=>{const page=docs.slice(q.offset,q.offset+q.max);return {docs:page,size:page.length};}} as unknown as Pick<Transaction,'get'>;
 return {query,tx,docs};
}
describe('FH-04 bounded consistent reads',()=>{
 it('walks beyond the former 5000-row cap without losing duplicate short IDs across units',async()=>{
  const {query,tx,docs}=fixture(6001),budget=new HorizontalReadBudget();
  const result=await readBoundedPages(tx,query,HORIZONTAL_READ_LIMITS.sourceRows,budget);
  expect(result.docs).toEqual(docs);
  expect(result.size).toBe(6001);
  expect(budget.usage()).toEqual({documents:6001,requests:25});
 });
 it('distinguishes exact cap, one-over, empty and duplicate cursor, never returns partial success',async()=>{
  const a=fixture(500);
  expect((await readBoundedPages(a.tx,a.query,500,new HorizontalReadBudget())).size).toBe(500);
  const b=fixture(501);await expect(readBoundedPages(b.tx,b.query,500,new HorizontalReadBudget())).rejects.toMatchObject({code:'FINANCE_SOURCE_LIMIT_EXCEEDED'});
  const c=fixture(0);expect(await readBoundedPages(c.tx,c.query,0,new HorizontalReadBudget())).toEqual({docs:[],size:0,empty:true});
  const d=fixture(501,true);await expect(readBoundedPages(d.tx,d.query,1000,new HorizontalReadBudget())).rejects.toMatchObject({code:'FINANCE_SOURCE_CURSOR_INVALID'});
 });
 it('shares aggregate request/document/time budgets across pages and sources',async()=>{
  const {query,tx}=fixture(5),budget=new HorizontalReadBudget(8,10,1000,()=>0);
  expect((await readBoundedPages(tx,query,5,budget,2)).size).toBe(5);
  await expect(readBoundedPages(tx,query,5,budget,2)).rejects.toMatchObject({code:'FINANCE_SOURCE_LIMIT_EXCEEDED'});
  await expect(readBoundedPages(tx,query,5,new HorizontalReadBudget(100,1,1000,()=>0),2)).rejects.toMatchObject({code:'FINANCE_SOURCE_LIMIT_EXCEEDED'});
  let now=0;const timeout=new HorizontalReadBudget(100,100,10,()=>now);
  timeout.beforeRead();now=10;
  expect(()=>timeout.afterRead(1)).toThrow(expect.objectContaining({code:'FINANCE_RECONSTRUCTION_TIME_LIMIT'}));
  expect(()=>new HorizontalReadBudget(0)).toThrow();
 });
 it('preserves batch order, caps concurrent reads and waits for all before failing',async()=>{
  let active=0,peak=0,finished=0;
  const read=async(n:number)=>{active++;peak=Math.max(peak,active);await Promise.resolve();active--;finished++;if(n===1)throw Error('fixture');return n;};
  await expect(mapReadBatches([0,1,2,3,4],read,3)).rejects.toThrow('fixture');
  expect({active,peak,finished}).toEqual({active:0,peak:3,finished:3});
  expect(await mapReadBatches([1,2,3],async x=>x*2,2)).toEqual([2,4,6]);
  await expect(mapReadBatches([0],async x=>x,9)).rejects.toThrow();
 });
 it('rollback accepts only the existing read mode and does not grant write authority',()=>{
  expect(()=>requireHorizontalReadMode('PARALLEL')).not.toThrow();
  for(const v of ['DISABLED','CUTOVER','true',''])expect(()=>requireHorizontalReadMode(v)).toThrow(expect.objectContaining({code:'HORIZONTAL_FINANCE_READ_DISABLED',statusCode:503}));
 });
});
