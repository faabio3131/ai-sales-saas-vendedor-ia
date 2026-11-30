import {createHash} from 'node:crypto';
import {getFirestore,type Firestore,type Transaction,type QueryDocumentSnapshot} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';
import {readMembershipStringField} from '../tenancy/firebaseMembershipRepository';
import type {TenantContext} from '../types/contracts';
import {requireFinanceAdmin} from './service';
import {isCommercialBinding,sameCommercialBinding} from './commercialUnit';
import {ownerFromDocument,providerIdentityKey,readIdentityIndexOwner,samePaymentOwner,validPaymentOwner,type PaymentIdentityOwner,type PaymentSourceDomain} from '../payments/providerIdentity';
import type {Payment} from '../payments/model';
import type {Quote} from '../quotes/model';
import type {ScopedPaymentCreationIntent} from '../payments/creationIntent';

const digest=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
import {HORIZONTAL_READ_LIMITS,HorizontalReadBudget,readBoundedPages} from './horizontalReadBudget';
const MAX_ROWS=HORIZONTAL_READ_LIMITS.sourceRows;
function fail(code:string,category:'CONFLICT'|'FORBIDDEN'='CONFLICT'):never{
 throw new ApplicationError({category,code,message:'Financial reconciliation requires a complete authorized source inventory.'});
}
export interface InventorySource {
 owner:PaymentIdentityOwner;
 provider?:string;
 providerPaymentId?:string;
 status:string;
 version?:number;
 reviewCodes?:string[];
}
export interface InventoryClaim {id:string;provider:string;owner:PaymentIdentityOwner}
export interface ReconciliationIssue {code:string;sourceKey:string;unitId:string|null}
const sourceKey=(o:PaymentIdentityOwner)=>digest([o.tenantId,o.unitId,o.domain,o.sourceId]);
/** Deterministic, read-only reconciliation. Raw PSP IDs, contacts, credentials
 * and payment instruments are NOT exposed by the result. */
export function reconcileInventory(tenantId:string,sources:InventorySource[],claims:InventoryClaim[],otherIssues:ReconciliationIssue[]=[]){
 const entries=new Map<string,PaymentIdentityOwner[]>(),unique=new Set<string>(),issues:ReconciliationIssue[]=[...otherIssues];
 const add=(o:PaymentIdentityOwner,code:string)=>issues.push({code,sourceKey:sourceKey(o),unitId:o.unitId});
 const rows=sources.map(s=>{
  const o=s.owner;
  if(!validPaymentOwner(o)||o.tenantId!==tenantId)return fail('FINANCE_INVENTORY_SCOPE_OR_DUPLICATE');
  const key=sourceKey(o);
  if(unique.has(key))return fail('FINANCE_INVENTORY_SCOPE_OR_DUPLICATE');
  unique.add(key);
  if(o.unitId===null)add(o,'LEGACY_UNIT_UNATTRIBUTED');
  for(const code of s.reviewCodes??[])add(o,code);
  if(['CREATING','CREATION_RESERVED','REVIEW_REQUIRED','RECONCILIATION_REQUIRED','REFUND_PENDING'].includes(s.status))add(o,'PAYMENT_OUTCOME_REVIEW_REQUIRED');
  let identity:string|null=null;
  if(s.providerPaymentId!==undefined){
   try{identity=providerIdentityKey(tenantId,s.provider??'',s.providerPaymentId);}
   catch{add(o,'PROVIDER_IDENTITY_INVALID');}
   if(identity){const owners=entries.get(identity)??[];owners.push(o);entries.set(identity,owners);}
  }else if(s.provider&&s.provider!=='OFFLINE'&&['PENDING','VERIFIED','CONFIRMED','REFUNDED'].includes(s.status))
   add(o,'PROVIDER_REFERENCE_MISSING');
  return {owner:o,sourceKey:key,status:s.status,version:s.version??null,providerIdentity:identity};
 });
 const index=new Map<string,InventoryClaim>();
 for(const c of claims){
  if(!/^[a-f0-9]{64}$/.test(c.id)||!validPaymentOwner(c.owner)||c.owner.tenantId!==tenantId||index.has(c.id))
   return fail('FINANCE_INVENTORY_INDEX_CORRUPT');
  index.set(c.id,c);
  const owners=entries.get(c.id)??[];
  if(!owners.length)add(c.owner,'PROVIDER_INDEX_ORPHAN');
  else if(!owners.some(o=>samePaymentOwner(o,c.owner)))add(c.owner,'PROVIDER_INDEX_OWNER_MISMATCH');
 }
 for(const [key,owners] of entries){
  if(owners.length>1)owners.forEach(o=>add(o,'PROVIDER_IDENTITY_COLLISION'));
  else if(!index.has(key))add(owners[0],'PROVIDER_INDEX_NOT_MATERIALIZED');
  else if(!samePaymentOwner(owners[0],index.get(key)!.owner))add(owners[0],'PROVIDER_INDEX_OWNER_MISMATCH');
 }
 const dedup=new Map(issues.map(i=>[JSON.stringify([i.code,i.sourceKey,i.unitId]),i]));
 const ordered=[...dedup.values()].sort((a,b)=>a.sourceKey.localeCompare(b.sourceKey)||a.code.localeCompare(b.code));
 rows.sort((a,b)=>a.sourceKey.localeCompare(b.sourceKey));
 return {tenantId,source:'CANONICAL_FINANCIAL_RECONCILIATION' as const,officialLedger:false as const,
  externalCoverage:'NOT_VERIFIED' as const,legacyAttribution:'EXCLUDED_UNTIL_PROVEN' as const,
  counts:{sources:rows.length,unattributed:rows.filter(r=>r.owner.unitId===null).length,issues:ordered.length,
   collisions:[...entries.values()].filter(o=>o.length>1).length},sources:rows,issues:ordered,
  fingerprint:digest([tenantId,rows,ordered])};
}
function docIdentity(doc:QueryDocumentSnapshot,tenantId:string){
 const r=doc.data();
 if(r.tenantId!==tenantId||r.id!==doc.id)fail('FINANCE_INVENTORY_SCOPE_OR_DUPLICATE');
}
export async function readReconciliationInTransaction(db:Firestore,tx:Transaction,ctx:TenantContext,budget=new HorizontalReadBudget()){
 requireFinanceAdmin(ctx);
 if(!/^[A-Za-z0-9_-]{1,96}$/.test(ctx.tenantId)||ctx.userId!.includes('/'))return fail('FINANCE_ADMIN_ACCESS_DENIED','FORBIDDEN');
 const t=ctx.tenantId;
  budget.beforeRead();
  const membershipDoc=await tx.get(db.collection('users').doc(ctx.userId!));budget.afterRead(1);
  const membership=membershipDoc.data();
  if(!membership||readMembershipStringField(membership,'tenantId')!==t||
   readMembershipStringField(membership,'status')!=='ACTIVE'||readMembershipStringField(membership,'role')!==ctx.role||
   !readMembershipStringField(membership,'authUserId'))return fail('FINANCE_ADMIN_ACCESS_DENIED','FORBIDDEN');
  const read=(q:FirebaseFirestore.Query)=>readBoundedPages(tx,q.where('tenantId','==',t),MAX_ROWS,budget);
  const quotes=await read(db.collection('quotes')),payments=await read(db.collection('payments')),
   food=await read(db.collection('orderPayments')),orders=await read(db.collectionGroup('orders')),
   bookings=await read(db.collectionGroup('bookings')),indices=await read(db.collection('financialProviderIdentities')),
   intents=await read(db.collection('paymentCreationIntents')),reservations=await read(db.collection('quotePaymentReservations'));
  const sourceRows:InventorySource[]=[],issues:ReconciliationIssue[]=[];
  const quoteMap=new Map<string,Quote>(),paymentMap=new Map<string,Payment>();
  const intentMap=new Map<string,ScopedPaymentCreationIntent>();
  const reservationMap=new Map<string,FirebaseFirestore.DocumentData>();
  function issue(kind:string,id:string,unitId:string|null,code:string){
   issues.push({code,sourceKey:digest([t,kind,id]),unitId});
  }
  for(const doc of quotes.docs){
   docIdentity(doc,t);const q=doc.data() as Quote;quoteMap.set(q.id,q);
   if(!q.unitId||!isCommercialBinding(q.unitBinding))issue('QUOTE',q.id,null,'QUOTE_UNIT_UNATTRIBUTED');
  }
  for(const doc of intents.docs){
   const i=doc.data() as ScopedPaymentCreationIntent;
   if(i.tenantId!==t||i.paymentId!==doc.id)return fail('FINANCE_INVENTORY_SCOPE_OR_DUPLICATE');
   intentMap.set(i.paymentId,i);
  }
  for(const doc of reservations.docs){
   const x=doc.data();
   if(x.tenantId!==t||typeof x.unitId!=='string'||typeof x.quoteId!=='string'||typeof x.paymentId!=='string'||
    doc.id!==digest([t,x.unitId,x.quoteId])||reservationMap.has(x.paymentId))return fail('FINANCE_INVENTORY_SCOPE_OR_DUPLICATE');
   reservationMap.set(x.paymentId,x);
  }
  for(const doc of payments.docs){
   const owner=ownerFromDocument(doc,'QUOTE_PAYMENT',t),p=doc.data() as Payment,q=quoteMap.get(p.quoteId),i=intentMap.get(p.id),res=reservationMap.get(p.id);
   paymentMap.set(p.id,p);
   const codes:string[]=[];
   if(!q||q.customerId!==p.customerId||q.totalMinor!==p.amountMinor||q.currency!==p.currency||q.status!=='ACCEPTED')codes.push('QUOTE_PAYMENT_SOURCE_MISMATCH');
   if(owner.unitId!==null&&(!q||q.unitId!==p.unitId||q.version!==p.quoteVersion||
    !isCommercialBinding(p.unitBinding)||!sameCommercialBinding(q.unitBinding,p.unitBinding)||
    !i||i.unitId!==p.unitId||i.quoteId!==p.quoteId||i.quoteVersion!==p.quoteVersion||i.amountMinor!==p.amountMinor||
    i.providerId!==p.provider||i.method!==p.method||i.merchantBindingHash!==p.merchantBindingHash||!sameCommercialBinding(i.unitBinding,p.unitBinding)||
    !res||res.unitId!==p.unitId||res.quoteId!==p.quoteId||res.quoteVersion!==p.quoteVersion))
    codes.push('QUOTE_PAYMENT_SCOPE_UNPROVEN');
   if(['CONFIRMED','REFUNDED'].includes(p.status)&&owner.unitId!==null&&p.verificationSource!=='PSP_GET')codes.push('SETTLEMENT_EVIDENCE_MISSING');
   sourceRows.push({owner,provider:p.provider,providerPaymentId:p.providerPaymentId,status:p.status,version:p.version,reviewCodes:codes});
  }
  for(const [id,i] of intentMap){
   if(!paymentMap.has(id))issue('INTENT',id,typeof i.unitId==='string'&&isCommercialBinding(i.unitBinding)?i.unitId:null,'PAYMENT_RESERVATION_UNRESOLVED');
  }
  for(const [id,r] of reservationMap){
   const i=intentMap.get(id);
   if(!i||i.quoteId!==r.quoteId||i.unitId!==r.unitId)issue('RESERVATION',id,r.unitId,'PAYMENT_RESERVATION_SOURCE_MISSING');
  }
  function addDomain(doc:QueryDocumentSnapshot,domain:PaymentSourceDomain,nested?:'payment'|'deposit'){
   const owner=ownerFromDocument(doc,domain,t),row=doc.data(),p=nested?row[nested]:row;
   if(!p||typeof p!=='object')return fail('FINANCE_INVENTORY_SOURCE_INVALID');
   const status=nested==='payment'?p.state:p.status;
   if(typeof status!=='string'||!status)return fail('FINANCE_INVENTORY_SOURCE_INVALID');
   const codes:string[]=[];
   if(p.providerPaymentId!==undefined&&!/^[a-f0-9]{64}$/.test(p.merchantBindingHash??''))codes.push('MERCHANT_BINDING_UNPROVEN');
   sourceRows.push({owner,provider:p.provider,providerPaymentId:p.providerPaymentId,status,version:row.version,reviewCodes:codes});
  }
  for(const doc of food.docs)addDomain(doc,'ORDER_PAYMENT');
  for(const doc of orders.docs){
   if(doc.ref.path==='orders/'+doc.id){docIdentity(doc,t);continue;}
   addDomain(doc,'RETAIL','payment');
  }
  for(const doc of bookings.docs)addDomain(doc,'BOOKING_DEPOSIT','deposit');
  const claims:InventoryClaim[]=indices.docs.map(d=>{
   const row=d.data(),owner=readIdentityIndexOwner(row,d.id,t,row.provider);
   if(!owner)return fail('FINANCE_INVENTORY_INDEX_CORRUPT');
   return {id:d.id,provider:row.provider,owner};
  });
  return reconcileInventory(t,sourceRows,claims,issues);
}
export async function readTenantFinanceReconciliation(ctx:TenantContext){
 requireFinanceAdmin(ctx);
 const db=getFirestore(ensureFirebaseAdminApp());
 return db.runTransaction(tx=>readReconciliationInTransaction(db,tx,ctx),{readOnly:true});
}
