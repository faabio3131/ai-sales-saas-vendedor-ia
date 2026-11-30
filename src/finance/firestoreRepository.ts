import {HorizontalReadBudget,readBoundedPages,HORIZONTAL_READ_LIMITS} from './horizontalReadBudget';
import {createHash} from 'node:crypto';
import {getFirestore,FieldPath,type QueryDocumentSnapshot,type Firestore,type Transaction} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';
import type {Order} from '../orders/model';
import type {OutboxRecord,OrderPayment,OrderPaymentStatus} from '../orderPayments/model';
import type {FinanceSources,FinanceSourceRepository,
  FinanceUnitSettings,FinanceSettingsRepository} from './model';

const db=()=>getFirestore(ensureFirebaseAdminApp());
const key=(t:string,u:string)=>createHash('sha256').update(JSON.stringify([t,u])).digest('hex');
function failed(code:string):never{
 throw new ApplicationError({category:'CONFLICT',code,
   message:'Financial data integrity cannot be established.'});
}
// A bounded, paginated scan prevents the original 5,000-document truncation
// from silently breaking a busy restaurant after a few weeks. At 100k the
// service fails closed and requires a materialized projection, not fake totals.
const MAX_SOURCES=100_000;
const PAGE_SIZE=500;
async function collect<T extends {id:string;tenantId:string;unitId:string}>(
 database:Firestore,tx:Transaction,collection:string,tenantId:string,unitId:string):Promise<T[]>{
 const records:T[]=[];
 const base=database.collection(collection).where('tenantId','==',tenantId)
   .where('unitId','==',unitId).orderBy(FieldPath.documentId());
 let cursor:QueryDocumentSnapshot|undefined;
 do{
  const page=await tx.get((cursor?base.startAfter(cursor):base).limit(PAGE_SIZE));
  if(page.empty)break;
  if(records.length+page.size>MAX_SOURCES)failed('FINANCE_SOURCE_LIMIT_EXCEEDED');
  for(const d of page.docs){
   const record=d.data() as T;
   if(record.id!==d.id||record.tenantId!==tenantId||record.unitId!==unitId)
     failed('FINANCE_SCOPE_VIOLATION');
   records.push(record);
  }
  cursor=page.docs.at(-1);
  if(page.size<PAGE_SIZE)break;
 }while(cursor);
 return records;
}
const projection:Record<OrderPaymentStatus,Order['paymentState']>={
 CREATION_RESERVED:'PENDING',PENDING:'PENDING',RECONCILIATION_REQUIRED:'PENDING',
 CONFIRMED:'CONFIRMED',REFUND_PENDING:'REFUND_PENDING',REFUNDED:'REFUNDED',
 EXPIRED:'EXPIRED',FAILED:'FAILED',CANCELLED:'FAILED'
};
const eventKey=(paymentId:string,version:number)=>key(paymentId,String(version));
/** Corroborate complete canonical sources, including orders outside the report
 * period. The payment document is a completeness witness, not a second sum. */
export function assertFinanceSourceCompleteness(tenantId:string,unitId:string,orders:Order[],events:OutboxRecord[],payments:OrderPayment[]):void{
 const scoped=(x:{tenantId:string;unitId:string})=>x.tenantId===tenantId&&x.unitId===unitId;
 const byOrder=new Map(orders.map(o=>[o.id,o])),byPayment=new Map<string,OrderPayment>(),paidOrders=new Set<string>();
 if(byOrder.size!==orders.length||orders.some(o=>!scoped(o)||!o.id))failed('FINANCE_SCOPE_VIOLATION');
 const chains=new Map<string,OutboxRecord[]>(),ids=new Set<string>();
 for(const event of events){
  if(!scoped(event)||!event.paymentId||!Number.isSafeInteger(event.paymentVersion)||event.paymentVersion<1||
   event.id!==eventKey(event.paymentId,event.paymentVersion)||ids.has(event.id))failed('FINANCE_OUTBOX_IDENTITY_MISMATCH');
  ids.add(event.id);const list=chains.get(event.paymentId)??[];list.push(event);chains.set(event.paymentId,list);
 }
 for(const p of payments){
  const o=byOrder.get(p.orderId);
  if(!scoped(p)||!p.id||byPayment.has(p.id)||paidOrders.has(p.orderId)||!o||o.customerId!==p.customerId||
   o.status!=='CONFIRMED'||!o.customerConfirmation||o.customerConfirmation.totalMinor!==p.amountMinor||
   p.currency!=='BRL'||o.currency!==p.currency||!Number.isSafeInteger(p.amountMinor)||p.amountMinor<=0||
   p.amountMinor!==o.totalMinor||!Number.isSafeInteger(p.version)||p.version<1||
   !Object.hasOwn(projection,p.status)||projection[p.status]!==o.paymentState)
   failed('FINANCE_PAYMENT_PROJECTION_MISMATCH');
  const chain=(chains.get(p.id)??[]).sort((a,b)=>a.paymentVersion-b.paymentVersion);
  if(chain.length!==p.version||chain.some((v,i)=>v.paymentVersion!==i+1||v.orderId!==p.orderId||
   v.amountMinor!==p.amountMinor||v.method!==p.method||v.provider!==p.provider))
   failed('FINANCE_PAYMENT_OUTBOX_INCOMPLETE');
  const latest=chain[chain.length-1];
  if(chain[0].kind!=='PAYMENT_INTENT_RESERVED'||chain[0].occurredAt!==p.createdAt||
   latest.status!==p.status||latest.occurredAt!==p.updatedAt||latest.verificationSource!==p.verificationSource||
   latest.verifiedBy!==p.verifiedBy||latest.receiptRef!==p.receiptRef)
   failed('FINANCE_PAYMENT_OUTBOX_INCOMPLETE');
  byPayment.set(p.id,p);paidOrders.add(p.orderId);
 }
 if([...chains.keys()].some(id=>!byPayment.has(id))||
  orders.some(o=>o.paymentState!=='NOT_REQUESTED'&&!paidOrders.has(o.id)))
  failed('FINANCE_PAYMENT_OUTBOX_INCOMPLETE');
}
export async function readCanonicalFoodSources(database:Firestore,tx:Transaction,tenantId:string,unitId:string,budget?:HorizontalReadBudget){
   if(budget){
    async function paged<T extends {id:string;tenantId:string;unitId:string}>(collection:string,maxRows:number=HORIZONTAL_READ_LIMITS.sourceRows){
     const page=await readBoundedPages(tx,database.collection(collection).where('tenantId','==',tenantId).where('unitId','==',unitId),maxRows,budget!);
     return page.docs.map(d=>{const row=d.data() as T;if(row.id!==d.id||row.tenantId!==tenantId||row.unitId!==unitId)failed('FINANCE_SCOPE_VIOLATION');return row;});
    }
    const orders=await paged<Order>('orders'),events=await paged<OutboxRecord>('orderPaymentOutbox',HORIZONTAL_READ_LIMITS.foodEvents),payments=await paged<OrderPayment>('orderPayments');
    assertFinanceSourceCompleteness(tenantId,unitId,orders,events,payments);return {orders,events,payments};
   }
   const [orders,events,payments]=await Promise.all([
    collect<Order>(database,tx,'orders',tenantId,unitId),
    collect<OutboxRecord>(database,tx,'orderPaymentOutbox',tenantId,unitId),
    collect<OrderPayment>(database,tx,'orderPayments',tenantId,unitId),
   ]);
   assertFinanceSourceCompleteness(tenantId,unitId,orders,events,payments);
   return {orders,events,payments};
}
export class FirestoreFinanceSourceRepository implements FinanceSourceRepository{
 async read(tenantId:string,unitId:string):Promise<FinanceSources>{
  const database=db();
  return database.runTransaction(async tx=>{
   const {orders,events}=await readCanonicalFoodSources(database,tx,tenantId,unitId);
   return {orders,events};
  },{readOnly:true});
 }
}
export class FirestoreFinanceSettingsRepository implements FinanceSettingsRepository {
 async get(t:string,u:string):Promise<FinanceUnitSettings|null>{
  const doc=await db().collection('financeUnitSettings').doc(key(t,u)).get();
  const entry=doc.data() as FinanceUnitSettings|undefined;
  if(doc.exists&&(!entry||entry.tenantId!==t||entry.unitId!==u))failed('FINANCE_SETTINGS_INTEGRITY');
  return entry??null;
 }
 async update(next:FinanceUnitSettings,expectedVersion:number):Promise<FinanceUnitSettings>{
  const ref=db().collection('financeUnitSettings').doc(key(next.tenantId,next.unitId));
  return db().runTransaction(async tx=>{
   const old=await tx.get(ref);
   const current=old.data() as FinanceUnitSettings|undefined;
   if((current&&(current.tenantId!==next.tenantId||current.unitId!==next.unitId))||
     (current?.version??0)!==expectedVersion||
     next.version!==expectedVersion+1)
     failed('FINANCE_SETTINGS_VERSION_CONFLICT');
   tx.set(ref,next);
   return next;
  });
 }
}
