import {HORIZONTAL_READ_LIMITS,HorizontalReadBudget,readBoundedPages,mapReadBatches} from './horizontalReadBudget';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {getFirestore,type Firestore,type Transaction,type QueryDocumentSnapshot} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';
import {requireFinanceAdmin} from './service';
import {requireBusinessScope} from '../business/service';
import {pagarmeOrderReference} from '../payments/pagarme';
import type {TenantContext} from '../types/contracts';
import type {RetailOrder} from '../retail/model';
import type {Booking} from '../scheduling/model';
import type {OrderPayment} from '../orderPayments/model';

type Scope={tenantId:string;unitId:string};
type Versioned=Scope&{id:string;customerId:string;version:number;createdAt:string;updatedAt:string};
export type History<T>={current:T;versions:T[]};
type Domain='RETAIL'|'BOOKING_DEPOSIT';
type EvidenceKind='PSP_SETTLEMENT_RECORDED'|'PSP_REFUND_RECORDED'|'MANUAL_RECEIPT_RECORDED';
export interface SectorEvidence extends Scope{
 source:Domain;sourceId:string;sourceVersion:number;id:string;occurredAt:string;
 currency:'BRL';amountMinor:number;kind:EvidenceKind;
 /** A digest only; no customer contact data, Pix code, or raw PSP identifier. */
 providerIdentity?:string;
}
type Review={source:Domain;sourceId:string;reason:string};
type Candidate={facts:SectorEvidence[];review:Review[]};
const hash=(...x:string[])=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const iso=(x:unknown):x is string=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const present=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0;
const money=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const inScope=(x:Scope,s:Scope)=>x.tenantId===s.tenantId&&x.unitId===s.unitId;
function fail(code:string):never{throw new ApplicationError({category:'CONFLICT',code,message:'Financial source history requires reconciliation.'});}
function versions<T extends Versioned>(s:Scope,h:History<T>):T[]{
 const current=h.current,rows=[...h.versions].sort((a,b)=>a.version-b.version);
 if(!inScope(current,s)||!present(current.id)||!present(current.customerId)||!iso(current.createdAt)||
  !Number.isSafeInteger(current.version)||current.version<1||rows.length!==current.version||
  rows.some((v,i)=>!inScope(v,s)||v.id!==current.id||v.customerId!==current.customerId||
   v.createdAt!==current.createdAt||v.version!==i+1||!iso(v.updatedAt)||v.updatedAt<v.createdAt||
   i>0&&v.updatedAt<rows[i-1].updatedAt)||!isDeepStrictEqual(rows[rows.length-1],current))
  fail('FINANCE_HISTORY_VERSION_MISMATCH');
 return rows;
}
type Psp={provider?:string;providerPaymentId?:string;referenceId?:string;merchantBindingHash?:string;verifiedAt?:string};
function canonicalReference(provider:string,tenant:string,id:string){
 if(provider==='PAGARME')return pagarmeOrderReference(tenant,id);
 if(provider==='PAGBANK')return 'av-'+createHash('sha256').update(tenant+':'+id).digest('hex').slice(0,32);
 return tenant+':'+id;
}
function providerIdentity(s:Scope,id:string,p:Psp):string|undefined{
 if(!present(p.provider)||p.provider==='OFFLINE'||!present(p.providerPaymentId)||
  !present(p.merchantBindingHash)||!/^[a-f0-9]{64}$/.test(p.merchantBindingHash)||
  p.referenceId!==canonicalReference(p.provider,s.tenantId,id))return;
 return hash(s.tenantId,p.provider,p.providerPaymentId);
}
function unchangedBinding(a:Psp,b:Psp){
 return ['provider','providerPaymentId','referenceId','merchantBindingHash'].every(key=>{
  const k=key as keyof Psp;return a[k]===undefined||a[k]===b[k];
 });
}
function observed(p:Psp,previousAt:string,updatedAt:string){
 return iso(p.verifiedAt)&&p.verifiedAt>=previousAt&&p.verifiedAt<=updatedAt;
}
function fact(s:Scope,source:Domain,row:Versioned,kind:EvidenceKind,amountMinor:number,occurredAt:string,identity?:string):SectorEvidence{
 return {...s,source,sourceId:row.id,sourceVersion:row.version,id:hash(s.tenantId,s.unitId,source,row.id,kind),
  kind,amountMinor,occurredAt,currency:'BRL',...(identity?{providerIdentity:identity}:{})};
}
function inspectRetail(s:Scope,h:History<RetailOrder>):Candidate{
 const rows=versions(s,h),facts:SectorEvidence[]=[];
 const review=(reason:string):Candidate=>({facts:[],review:[{source:'RETAIL',sourceId:h.current.id,reason}]});
 if(rows[0].status!=='CART'||rows[0].payment?.state!=='UNPAID')return review('RETAIL_ORIGIN_NOT_PROVEN');
 let accepted:number|undefined,identity:string|undefined,settled=false,refunded=false,manual=false;
 for(let i=0;i<rows.length;i++){
  const row=rows[i],p=row.payment,prev=rows[i-1];
  if(!money(row.totalMinor)||row.currency!=='BRL'||!p||!['CART','CONFIRMED','COMPLETED','CANCELLED'].includes(row.status)||
   !['UNPAID','CREATING','PENDING','VERIFIED','MANUAL_RECORDED','REVIEW_REQUIRED','REFUNDED'].includes(p.state))return review('RETAIL_STATE_INVALID');
  if(row.status==='CONFIRMED'||row.status==='COMPLETED'){
   if(!iso(row.confirmedAt)||row.acceptedTotalMinor!==row.totalMinor||!present(row.acceptanceRef))return review('RETAIL_ACCEPTANCE_MISSING');
   accepted??=row.totalMinor;
  }
  if(accepted!==undefined&&row.totalMinor!==accepted)return review('RETAIL_AMOUNT_CHANGED');
  if(prev&&!unchangedBinding(prev.payment,p))return review('PSP_BINDING_CHANGED');
  if(refunded&&p.state!=='REFUNDED'||manual&&p.state!=='MANUAL_RECORDED')return review('SETTLEMENT_STATE_REGRESSION');
  if(p.state==='MANUAL_RECORDED'&&!manual){
   if(settled||!prev||prev.status!=='CONFIRMED'||prev.payment.state!=='UNPAID'||
    !['CASH','CARD','PIX_MANUAL'].includes(String(p.method))||!present(p.recordedBy)||!present(p.evidenceRef))
    return review('MANUAL_PROOF_MISSING');
   manual=true;facts.push(fact(s,'RETAIL',row,'MANUAL_RECEIPT_RECORDED',row.totalMinor,row.updatedAt));
  }
  if(p.state==='VERIFIED'||p.state==='REFUNDED'){
   const candidate=providerIdentity(s,row.id,p);
   if(manual||!prev||accepted===undefined||row.totalMinor<=0||p.method!=='PIX'||!candidate||identity&&identity!==candidate)
    return review('PSP_PROOF_MISSING');
   identity=candidate;
   if(p.state==='VERIFIED'&&!settled){
    if(!observed(p,prev.updatedAt,row.updatedAt))return review('PSP_OBSERVATION_MISSING');
    settled=true;facts.push(fact(s,'RETAIL',row,'PSP_SETTLEMENT_RECORDED',row.totalMinor,p.verifiedAt!,identity));
   }
   if(p.state==='REFUNDED'&&!refunded){
    if(!settled||!observed(p,prev.updatedAt,row.updatedAt))return review('PSP_REFUND_ORIGIN_MISSING');
    refunded=true;facts.push(fact(s,'RETAIL',row,'PSP_REFUND_RECORDED',row.totalMinor,p.verifiedAt!,identity));
   }
  }
 }
 if(['CREATING','REVIEW_REQUIRED'].includes(h.current.payment.state))return review('CURRENT_STATE_UNCERTAIN');
 if(settled&&!['VERIFIED','REFUNDED'].includes(h.current.payment.state))return review('SETTLEMENT_STATE_REGRESSION');
 return {facts,review:[]};
}
function inspectBooking(s:Scope,h:History<Booking>):Candidate{
 const rows=versions(s,h),facts:SectorEvidence[]=[];
 const review=(reason:string):Candidate=>({facts:[],review:[{source:'BOOKING_DEPOSIT',sourceId:h.current.id,reason}]});
 const first=rows[0].deposit;
 if(rows[0].status!=='HELD'||!first||!money(first.amountMinor)||
  first.status!==(first.amountMinor?'UNPAID':'NOT_REQUIRED'))return review('DEPOSIT_ORIGIN_NOT_PROVEN');
 let identity:string|undefined,settled=false,refunded=false;
 for(let i=0;i<rows.length;i++){
  const row=rows[i],p=row.deposit,prev=rows[i-1];
  if(!p||p.currency!=='BRL'||!money(p.amountMinor)||p.amountMinor!==first.amountMinor||
   row.serviceId!==rows[0].serviceId||!['NOT_REQUIRED','UNPAID','CREATING','PENDING','CONFIRMED','FAILED','REVIEW_REQUIRED','REFUNDED'].includes(p.status))
   return review('DEPOSIT_IDENTITY_CHANGED');
  if(prev&&!unchangedBinding(prev.deposit,p))return review('PSP_BINDING_CHANGED');
  if(refunded&&p.status!=='REFUNDED')return review('SETTLEMENT_STATE_REGRESSION');
  if(p.status==='CONFIRMED'||p.status==='REFUNDED'){
   const candidate=providerIdentity(s,row.id,p);
   if(!prev||!candidate||p.amountMinor<=0||identity&&identity!==candidate)return review('PSP_PROOF_MISSING');
   identity=candidate;
   if(p.status==='CONFIRMED'&&!settled){
    if(!observed(p,prev.updatedAt,row.updatedAt))return review('PSP_OBSERVATION_MISSING');
    settled=true;facts.push(fact(s,'BOOKING_DEPOSIT',row,'PSP_SETTLEMENT_RECORDED',p.amountMinor,p.verifiedAt!,identity));
   }
   if(p.status==='REFUNDED'&&!refunded){
    if(!settled||!observed(p,prev.updatedAt,row.updatedAt))return review('PSP_REFUND_ORIGIN_MISSING');
    refunded=true;facts.push(fact(s,'BOOKING_DEPOSIT',row,'PSP_REFUND_RECORDED',p.amountMinor,p.verifiedAt!,identity));
   }
  }
 }
 if(['CREATING','REVIEW_REQUIRED'].includes(h.current.deposit.status))return review('CURRENT_STATE_UNCERTAIN');
 if(settled&&!['CONFIRMED','REFUNDED'].includes(h.current.deposit.status))return review('SETTLEMENT_STATE_REGRESSION');
 return {facts,review:[]};
}
/** Internal reconciliation candidate only. No aggregate, public API, official
 * cash balance, tax decision, or replacement of T05/T12 is authorized here.
 * Proof uniqueness is checked within the supplied unit; cross-unit/legacy
 * attribution still needs the horizontal ADR and reconciliation. */
export function reconstructSectorEvidence(s:Scope,retail:History<RetailOrder>[],bookings:History<Booking>[],food:OrderPayment[]){
 const result:Candidate={facts:[],review:[]},sourceIds=new Set<string>(),identities=new Map<string,string>();
 for(const p of food){
  if(!inScope(p,s))fail('FINANCE_SCOPE_VIOLATION');
  if(p.providerPaymentId){
   const id=hash(s.tenantId,p.provider,p.providerPaymentId);
   if(identities.has(id))fail('FINANCE_HISTORY_DUPLICATE_PSP');
   identities.set(id,'FOOD:'+p.id);
  }
 }
 function append(domain:Domain,id:string,c:Candidate){
  const source=domain+':'+id;
  if(sourceIds.has(source))fail('FINANCE_HISTORY_DUPLICATE_SOURCE');
  sourceIds.add(source);
  for(const item of c.facts)if(item.providerIdentity){
   const previous=identities.get(item.providerIdentity);
   if(previous&&previous!==source)fail('FINANCE_HISTORY_DUPLICATE_PSP');
   identities.set(item.providerIdentity,source);
  }
  result.facts.push(...c.facts);result.review.push(...c.review);
 }
 for(const h of retail)append('RETAIL',h.current.id,inspectRetail(s,h));
 for(const h of bookings)append('BOOKING_DEPOSIT',h.current.id,inspectBooking(s,h));
 return {...s,source:'VERSIONED_SECTOR_EVIDENCE_CANDIDATE' as const,officialLedger:false as const,
  facts:result.facts.sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)||a.id.localeCompare(b.id)),
  review:result.review,legacyAttribution:'NOT_AVAILABLE' as const,externalCoverage:'NOT_VERIFIED' as const};
}
const MAX_ENTITIES=HORIZONTAL_READ_LIMITS.sectorRows,MAX_VERSIONS=HORIZONTAL_READ_LIMITS.versions;
/** Shared snapshot reader. Call only after checking administrative authority. */
export async function readSectorHistories(db:Firestore,tx:Transaction,s:Scope,budget=new HorizontalReadBudget()){
 const key=hash(s.tenantId,s.unitId);
  budget.beforeRead();const profile=await tx.get(db.collection('businessProfiles').doc(key));budget.afterRead(1);
  if(!profile.exists||profile.get('tenantId')!==s.tenantId||profile.get('unitId')!==s.unitId)fail('FINANCE_BUSINESS_PROFILE_REQUIRED');
  const rr=db.collection('retailUnits').doc(key),br=db.collection('schedulingUnits').doc(key);
  budget.beforeRead();const rp=await tx.get(rr);budget.afterRead(1);
  budget.beforeRead();const bp=await tx.get(br);budget.afterRead(1);
  const r=await readBoundedPages(tx,rr.collection('orders'),MAX_ENTITIES,budget);
  const b=await readBoundedPages(tx,br.collection('bookings'),MAX_ENTITIES,budget);
  const food=await readBoundedPages(tx,db.collection('orderPayments').where('tenantId','==',s.tenantId).where('unitId','==',s.unitId),HORIZONTAL_READ_LIMITS.sourceRows,budget);
  for(const [parent,rows] of [[rp,r],[bp,b]] as const)if(parent.exists&&(parent.get('tenantId')!==s.tenantId||parent.get('unitId')!==s.unitId)||!parent.exists&&!rows.empty)fail('FINANCE_SCOPE_VIOLATION');
  let remaining=MAX_VERSIONS;
  async function load<T extends Versioned>(trx:Transaction,docs:QueryDocumentSnapshot[]):Promise<History<T>[]>{
   const prepared=docs.map(doc=>{
    const current=doc.data() as T;
    if(!inScope(current,s)||current.id!==doc.id||!Number.isSafeInteger(current.version)||current.version<1)fail('FINANCE_HISTORY_VERSION_MISMATCH');
    if(current.version>remaining)fail('FINANCE_SOURCE_LIMIT_EXCEEDED');
    remaining-=current.version;return {doc,current};
   });
   return mapReadBatches(prepared,async({doc,current})=>{
    const chain=await readBoundedPages(trx,doc.ref.collection('versions'),current.version,budget,HORIZONTAL_READ_LIMITS.pageSize,'FINANCE_HISTORY_VERSION_MISMATCH');
    if(chain.size!==current.version||chain.docs.some(v=>v.id!==String(v.get('version'))))fail('FINANCE_HISTORY_VERSION_MISMATCH');
    return {current,versions:chain.docs.map(d=>d.data() as T)};
   });
  }
  const retail=await load<RetailOrder>(tx,r.docs),bookings=await load<Booking>(tx,b.docs);
  const payments=food.docs.map(d=>{const p=d.data() as OrderPayment;if(p.id!==d.id)fail('FINANCE_SCOPE_VIOLATION');return p;});
  return {retail,bookings,payments};
}
/** Bounded read-only engineering inspection; not a route or scheduled worker. */
export async function readSectorEvidence(ctx:TenantContext,unitId:string){
 requireFinanceAdmin(ctx);
 const s=requireBusinessScope(ctx,unitId),db=getFirestore(ensureFirebaseAdminApp());
 return db.runTransaction(async tx=>{
  const {retail,bookings,payments}=await readSectorHistories(db,tx,s);
  return reconstructSectorEvidence(s,retail,bookings,payments);
 },{readOnly:true});
}
