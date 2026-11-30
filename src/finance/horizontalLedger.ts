import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {ApplicationError} from '../infrastructure/errors';
import type {OrderPayment,OutboxRecord} from '../orderPayments/model';
import type {Order} from '../orders/model';
import type {Payment} from '../payments/model';
import type {Quote} from '../quotes/model';
import type {BusinessVertical,OperationMode} from '../business/model';
import {providerIdentityKey} from '../payments/providerIdentity';
import {sameCommercialBinding,isCommercialBinding} from './commercialUnit';
import type {SectorEvidence,History} from './sectorEvidence';
import type {FinancialWindow} from './model';
import {computeCommercialSnapshot} from './metrics';
import {assertFinanceSourceCompleteness} from './firestoreRepository';
import type {reconcileInventory} from './reconciliationInventory';
import {HORIZONTAL_DOMAINS,type HorizontalDomain,type LedgerFact,type LedgerKind,type LedgerAmounts,type HorizontalReport,type FoodParityDetail} from './horizontalModel';
type Scope={tenantId:string;unitId:string};
type Inventory=ReturnType<typeof reconcileInventory>;
type FoodSources={orders:Order[];events:OutboxRecord[];payments:OrderPayment[]};
type QuoteFactHistory={quote:Quote;payment:History<Payment>;fiscalEvents:Record<string,unknown>[]};
const hash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function fail(code:string):never{throw new ApplicationError({category:'CONFLICT',code,message:'Horizontal financial evidence is incomplete or inconsistent.'});}
const nonnegative=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const scoped=(s:Scope,x:{tenantId:string;unitId?:string})=>x.tenantId===s.tenantId&&x.unitId===s.unitId;
function fact(s:Scope,domain:HorizontalDomain,sourceId:string,sourceVersion:number,kind:LedgerKind,amountMinor:number,commercialAt:string,occurredAt:string,providerIdentity?:string):LedgerFact{
 if(!sourceId||!Number.isSafeInteger(sourceVersion)||sourceVersion<1||!nonnegative(amountMinor)||!iso(commercialAt)||!iso(occurredAt)||commercialAt>occurredAt||
  (kind==='MANUAL_RECEIPT'?providerIdentity!==undefined:!providerIdentity||!/^[a-f0-9]{64}$/.test(providerIdentity)))
  fail('HORIZONTAL_FACT_INVALID');
 return {...s,domain,sourceId,sourceVersion,kind,amountMinor,commercialAt,occurredAt,currency:'BRL',id:hash(s.tenantId,s.unitId,domain,sourceId,kind),...(providerIdentity?{providerIdentity}:{})};
}
export function reconstructQuoteFacts(s:Scope,h:QuoteFactHistory):LedgerFact[]{
 const q=h.quote,p=h.payment.current,rows=[...h.payment.versions].sort((a,b)=>(a.version??0)-(b.version??0));
 if(!scoped(s,q)||!scoped(s,p)||q.status!=='ACCEPTED'||q.currency!=='BRL'||!iso(q.acceptedAt)||!isCommercialBinding(q.unitBinding)||
  q.version!==p.quoteVersion||q.id!==p.quoteId||q.customerId!==p.customerId||q.totalMinor!==p.amountMinor||
  !nonnegative(p.amountMinor)||p.amountMinor===0||!iso(p.createdAt)||p.createdAt<q.acceptedAt||
  !Number.isSafeInteger(p.version)||p.version!<1||rows.length!==p.version||!isDeepStrictEqual(rows.at(-1),p))
   fail('HORIZONTAL_QUOTE_HISTORY_INVALID');
 const immutable=(row:Payment)=>scoped(s,row)&&['id','customerId','quoteId','quoteVersion','currency','amountMinor','provider','providerPaymentId','merchantBindingHash','method','createdAt','idempotencyKey','saleId'].every(k=>row[k as keyof Payment]===p[k as keyof Payment])&&sameCommercialBinding(q.unitBinding,row.unitBinding);
 const facts:LedgerFact[]=[],proofs=new Map<string,Record<string,unknown>>();
 for(const event of h.fiscalEvents){
  if(typeof event.id!=='string'||proofs.has(event.id))fail('HORIZONTAL_QUOTE_EVENT_INVALID');
  proofs.set(event.id,event);
 }
 if(!['CREATED','PENDING','FAILED','CANCELLED','EXPIRED'].includes(rows[0].status))fail('HORIZONTAL_QUOTE_HISTORY_INVALID');
 for(let i=0;i<rows.length;i++){
  const row=rows[i],prev=rows[i-1];
  if(!immutable(row)||row.version!==i+1||row.currency!=='BRL'||!iso(row.updatedAt)||row.updatedAt<row.createdAt||prev&&row.updatedAt<prev.updatedAt||
    !['CREATED','PENDING','FAILED','CANCELLED','EXPIRED','CONFIRMED','REFUNDED'].includes(row.status)||
    prev?.status==='REFUNDED'&&row.status!=='REFUNDED'||prev?.status==='CONFIRMED'&&!['CONFIRMED','REFUNDED'].includes(row.status))
   fail('HORIZONTAL_QUOTE_HISTORY_INVALID');
  if(!['CONFIRMED','REFUNDED'].includes(row.status)||row.status===prev?.status)continue;
  if(!prev||p.provider==='OFFLINE'||!p.providerPaymentId||!/^[a-f0-9]{64}$/.test(p.merchantBindingHash??'')||
   row.verificationSource!=='PSP_GET'||row.verifiedAt!==row.updatedAt||!iso(row.confirmedAt)||
   (row.status==='CONFIRMED'?row.confirmedAt!==row.updatedAt:prev.status!=='CONFIRMED'||prev.confirmedAt!==row.confirmedAt))
    fail('HORIZONTAL_QUOTE_SETTLEMENT_UNPROVEN');
  const eventId=hash(p.tenantId,p.id,row.status,row.confirmedAt),event=proofs.get(eventId);
  const expected={id:eventId,tenantId:s.tenantId,unitId:s.unitId,paymentId:p.id,quoteId:q.id,customerId:p.customerId,
   provider:p.provider,providerPaymentId:p.providerPaymentId,status:row.status,previousStatus:prev.status,amountMinor:p.amountMinor,
   currency:'BRL',confirmedAt:row.confirmedAt,source:'CANONICAL_PAYMENT_TRANSACTION',at:row.updatedAt,
   quoteVersion:q.version,paymentVersion:row.version,verificationSource:'PSP_GET',verifiedAt:row.verifiedAt,merchantBindingHash:p.merchantBindingHash};
  if(!event||Object.entries(expected).some(([k,v])=>event[k]!==v))fail('HORIZONTAL_QUOTE_EVENT_INVALID');
  proofs.delete(eventId);
  facts.push(fact(s,'QUOTE_PAYMENT',p.id,row.version!,row.status==='CONFIRMED'?'PSP_RECEIPT':'PSP_REFUND',p.amountMinor,q.acceptedAt,row.updatedAt,providerIdentityKey(s.tenantId,p.provider,p.providerPaymentId)));
 }
 if(proofs.size)fail('HORIZONTAL_QUOTE_EVENT_INVALID');
 return facts;
}
export function reconstructFoodFacts(s:Scope,food:FoodSources,window:FinancialWindow){
 assertFinanceSourceCompleteness(s.tenantId,s.unitId,food.orders,food.events,food.payments);
 // Validate ALL history, not only the selected reporting window.
 const validation={...window,asOf:'9999-12-31T23:59:59.999Z',endExclusive:'9999-12-31T23:59:59.999Z'};
 computeCommercialSnapshot({...s,window:validation,sources:food});
 const reference=computeCommercialSnapshot({...s,window,sources:food});
 const orderMap=new Map(food.orders.map(o=>[o.id,o])),paymentMap=new Map(food.payments.map(p=>[p.id,p]));
 const facts=food.events.filter(e=>['PAYMENT_CONFIRMED','PAYMENT_REFUNDED'].includes(e.kind)).map(e=>{
  const order=orderMap.get(e.orderId)!,payment=paymentMap.get(e.paymentId)!;
  const manual=e.provider==='OFFLINE';
  if(!manual&&(!payment.providerPaymentId||!/^[a-f0-9]{64}$/.test(payment.merchantBindingHash??'')))fail('HORIZONTAL_FOOD_IDENTITY_UNPROVEN');
  return fact(s,'ORDER_PAYMENT',e.paymentId,e.paymentVersion,e.kind==='PAYMENT_REFUNDED'?'PSP_REFUND':manual?'MANUAL_RECEIPT':'PSP_RECEIPT',
   e.amountMinor,order.customerConfirmation!.at,e.occurredAt,manual?undefined:providerIdentityKey(s.tenantId,e.provider,payment.providerPaymentId!));
 });
 return {facts,reference};
}
export function sectorLedgerFact(s:Scope,f:SectorEvidence,commercialAt:string){
 if(!scoped(s,f)||f.currency!=='BRL')fail('HORIZONTAL_FACT_INVALID');
 const kinds={PSP_SETTLEMENT_RECORDED:'PSP_RECEIPT',MANUAL_RECEIPT_RECORDED:'MANUAL_RECEIPT',PSP_REFUND_RECORDED:'PSP_REFUND'} as const;
 return fact(s,f.source,f.sourceId,f.sourceVersion,kinds[f.kind],f.amountMinor,commercialAt,f.occurredAt,f.providerIdentity);
}
function sum(a:number,b:number){if(!Number.isSafeInteger(a+b))fail('HORIZONTAL_AMOUNT_OVERFLOW');return a+b;}
function amounts(rows:LedgerFact[],w:FinancialWindow):LedgerAmounts{
 const out={pspReceiptsMinor:0,manualReceiptsMinor:0,refundsMinor:0,netReceiptsMinor:0};
 const cutoff=w.endExclusive<w.asOf?w.endExclusive:w.asOf;
 for(const f of rows){
  if(f.occurredAt<w.startInclusive||f.occurredAt>=cutoff)continue;
  const key=f.kind==='PSP_RECEIPT'?'pspReceiptsMinor':f.kind==='MANUAL_RECEIPT'?'manualReceiptsMinor':'refundsMinor';
  out[key]=sum(out[key],f.amountMinor);
 }
 out.netReceiptsMinor=sum(sum(out.pspReceiptsMinor,out.manualReceiptsMinor),-out.refundsMinor);
 return out;
}
export function projectHorizontal(input:{scope:Scope;window:FinancialWindow;profileVersion:number;vertical:BusinessVertical;mode:OperationMode;
 enabled:HorizontalDomain[];inventory:Inventory;facts:LedgerFact[];review:HorizontalDomain[];foodReference?:ReturnType<typeof computeCommercialSnapshot>}):HorizontalReport{
 const {scope:s,window:w,inventory,enabled}=input;
 if(inventory.tenantId!==s.tenantId)fail('HORIZONTAL_SCOPE_MISMATCH');
 const blocked=new Set(input.review),local=inventory.sources.filter(x=>x.owner.unitId===s.unitId);
 const sources=new Map(local.map(x=>[x.sourceKey,x])),keys=new Set<string>(),chains=new Map<string,LedgerFact[]>(),owners=new Map<string,string>();
 const relevant=inventory.issues.filter(i=>i.unitId===s.unitId&&i.code!=='PROVIDER_INDEX_NOT_MATERIALIZED');
 for(const issue of relevant){const source=sources.get(issue.sourceKey);if(source)blocked.add(source.owner.domain);else enabled.forEach(d=>blocked.add(d));}
 for(const f of input.facts){
  if(!scoped(s,f)||!HORIZONTAL_DOMAINS.includes(f.domain)||!['PSP_RECEIPT','MANUAL_RECEIPT','PSP_REFUND'].includes(f.kind)||
   !Number.isSafeInteger(f.sourceVersion)||f.sourceVersion<1||!nonnegative(f.amountMinor)||f.currency!=='BRL'||
   !iso(f.occurredAt)||!iso(f.commercialAt)||f.occurredAt<f.commercialAt||keys.has(f.id)||
   f.id!==hash(s.tenantId,s.unitId,f.domain,f.sourceId,f.kind))fail('HORIZONTAL_FACT_INVALID');
  keys.add(f.id);
  const k=hash(s.tenantId,s.unitId,f.domain,f.sourceId),source=sources.get(k);
  if(!source||source.version===null||source.version<f.sourceVersion||
   (f.kind==='MANUAL_RECEIPT'?f.providerIdentity!==undefined||source.providerIdentity!==null:!f.providerIdentity||source.providerIdentity!==f.providerIdentity))
    blocked.add(f.domain);
  if(f.providerIdentity){
   const previous=owners.get(f.providerIdentity);
   if(previous&&previous!==k){
    blocked.add(f.domain);const other=sources.get(previous);if(other)blocked.add(other.owner.domain);else enabled.forEach(d=>blocked.add(d));
   }
   owners.set(f.providerIdentity,k);
  }
  const chain=chains.get(k)??[];chain.push(f);chains.set(k,chain);
 }
 for(const source of local){
  const chain=chains.get(source.sourceKey)??[];
  if(!enabled.includes(source.owner.domain))continue;
  // A recorded settled state must have its corresponding canonical fact.
  if(['CONFIRMED','VERIFIED','MANUAL_RECORDED','REFUNDED'].includes(source.status)&&!chain.some(f=>f.kind==='PSP_RECEIPT'||f.kind==='MANUAL_RECEIPT')||
   source.status==='REFUNDED'&&!chain.some(f=>f.kind==='PSP_REFUND')||
   source.status==='MANUAL_RECORDED'&&!chain.some(f=>f.kind==='MANUAL_RECEIPT'))blocked.add(source.owner.domain);
 }
 for(const rows of chains.values()){
  rows.sort((a,b)=>a.sourceVersion-b.sourceVersion);
  const first=rows[0],last=rows.at(-1)!;
  if(first.kind==='PSP_REFUND'||rows.length>2||rows.length===2&&(first.kind!=='PSP_RECEIPT'||last.kind!=='PSP_REFUND'||
   first.amountMinor!==last.amountMinor||first.providerIdentity!==last.providerIdentity||first.sourceVersion>=last.sourceVersion||first.occurredAt>last.occurredAt))
   blocked.add(first.domain);
 }
 // The old T05 calculator remains the comparison oracle, not the input total.
 let foodParity:HorizontalReport['foodParity']='NOT_APPLICABLE';
 let foodParityDetail:FoodParityDetail={reason:'NOT_ENABLED',differenceMinor:null};
 if(enabled.includes('ORDER_PAYMENT')){
  const reference=input.foodReference,m=reference?.metrics,a=amounts(input.facts.filter(f=>f.domain==='ORDER_PAYMENT'),w);
  if(blocked.has('ORDER_PAYMENT'))foodParityDetail={reason:'SOURCE_REVIEW_REQUIRED',differenceMinor:null};
  else if(!reference||!m)foodParityDetail={reason:'REFERENCE_UNAVAILABLE',differenceMinor:null};
  else if(reference.tenantId!==s.tenantId||reference.unitId!==s.unitId||
    reference.source!=='CANONICAL_ORDERS_AND_TRANSACTIONAL_PAYMENT_OUTBOX'||reference.coverage!=='T03_T04_ORDER_PAYMENTS_ONLY'||
    !isDeepStrictEqual(reference.window,w))foodParityDetail={reason:'REFERENCE_SCOPE_OR_WINDOW_MISMATCH',differenceMinor:null};
  else if(!nonnegative(m.confirmedReceiptsMinor)||!nonnegative(m.refundsMinor)||!Number.isSafeInteger(m.netReceiptsMinor)||
    m.netReceiptsMinor!==m.confirmedReceiptsMinor-m.refundsMinor||m.currency!=='BRL'||reference.reconciliation.errors!==0)
     foodParityDetail={reason:'REFERENCE_METRICS_INVALID',differenceMinor:null};
  else{
   const differenceMinor={confirmedReceiptsMinor:sum(sum(a.pspReceiptsMinor,a.manualReceiptsMinor),-m.confirmedReceiptsMinor),
    refundsMinor:sum(a.refundsMinor,-m.refundsMinor),netReceiptsMinor:sum(a.netReceiptsMinor,-m.netReceiptsMinor)};
   foodParityDetail={reason:Object.values(differenceMinor).every(v=>v===0)?'MATCH':'AMOUNTS_MISMATCH',differenceMinor};
  }
  if(foodParityDetail.reason==='MATCH')foodParity='MATCH';
  else{blocked.add('ORDER_PAYMENT');foodParity='REVIEW_REQUIRED';}
 }
 const cutoff=w.endExclusive<w.asOf?w.endExclusive:w.asOf;
 const domains=HORIZONTAL_DOMAINS.map(domain=>{
  const rows=input.facts.filter(f=>f.domain===domain);
  const status=!enabled.includes(domain)?'NOT_ENABLED' as const:blocked.has(domain)?'REVIEW_REQUIRED' as const:'VERIFIED_INTERNAL' as const;
  return {domain,status,amounts:status==='VERIFIED_INTERNAL'?amounts(rows,w):null,
   eventCount:status==='VERIFIED_INTERNAL'?rows.filter(f=>f.occurredAt>=w.startInclusive&&f.occurredAt<cutoff).length:null};
 });
 const complete=enabled.length>0&&!domains.some(d=>d.status==='REVIEW_REQUIRED')&&!local.some(r=>!enabled.includes(r.owner.domain)&&!['UNPAID','NOT_REQUIRED'].includes(r.status));
 const totals=complete?amounts(input.facts.filter(f=>enabled.includes(f.domain)),w):null;
 return {...s,profileVersion:input.profileVersion,vertical:input.vertical,mode:input.mode,source:'HORIZONTAL_CANONICAL_RECONSTRUCTION',
  authority:'PARALLEL_INTERNAL_NOT_CUTOVER',externalCoverage:'NOT_VERIFIED',legacyAttribution:'EXCLUDED_UNTIL_PROVEN',commercialGoLiveAuthorized:false,
  currency:'BRL',window:w,domains,totals,legacyPaymentsExcluded:inventory.counts.unattributed,unitReviewCount:relevant.length+blocked.size,processingFeesMinor:null,foodParity,foodParityDetail};
}
