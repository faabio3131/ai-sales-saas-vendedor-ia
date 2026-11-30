import {createHash} from 'node:crypto';
import {getFirestore,type Firestore,type Transaction,type QueryDocumentSnapshot} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';

export const PAYMENT_SOURCE_DOMAINS=['QUOTE_PAYMENT','ORDER_PAYMENT','RETAIL','BOOKING_DEPOSIT'] as const;
export type PaymentSourceDomain=typeof PAYMENT_SOURCE_DOMAINS[number];
export interface PaymentIdentityOwner {
 tenantId:string;unitId:string|null;domain:PaymentSourceDomain;sourceId:string;
}
export interface ProviderIdentityLookup {
 locate(tenantId:string,provider:string,providerPaymentId:string):Promise<PaymentIdentityOwner|null>;
}
const hash=(...v:string[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const segment=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v&&!/[\/\x00-\x1f]/.test(v);
function conflict(code='PAYMENT_GLOBAL_IDENTITY_CONFLICT'):never{
 throw new ApplicationError({category:'CONFLICT',code,message:'Payment identity is not uniquely bound; reconciliation required.'});
}
export function providerIdentityKey(t:string,p:string,pid:string){
 if(!segment(t)||!segment(p)||p==='OFFLINE'||typeof pid!=='string'||!pid.trim()||pid.trim()!==pid||pid.length>200||/[\x00-\x1f]/.test(pid))return conflict('PAYMENT_GLOBAL_IDENTITY_INVALID');
 return hash(t,p,pid);
}
export function validPaymentOwner(o:PaymentIdentityOwner){
 return !!o&&typeof o==='object'&&segment(o.tenantId)&&segment(o.sourceId)&&PAYMENT_SOURCE_DOMAINS.includes(o.domain)&&
  (o.unitId===null?o.domain==='QUOTE_PAYMENT':segment(o.unitId));
}
export function samePaymentOwner(a:PaymentIdentityOwner,b:PaymentIdentityOwner){
 return a.tenantId===b.tenantId&&a.unitId===b.unitId&&a.domain===b.domain&&a.sourceId===b.sourceId;
}
export function ownerFromDocument(doc:QueryDocumentSnapshot,domain:PaymentSourceDomain,t:string):PaymentIdentityOwner{
 const row=doc.data(),unitId=row.unitId===undefined&&domain==='QUOTE_PAYMENT'?null:row.unitId;
 const owner:PaymentIdentityOwner={tenantId:row.tenantId,unitId,domain,sourceId:row.id};
 if(!validPaymentOwner(owner)||row.tenantId!==t||doc.id!==row.id)return conflict('PAYMENT_GLOBAL_SOURCE_SCOPE_INVALID');
 const expected=domain==='QUOTE_PAYMENT'?'payments/'+row.id:domain==='ORDER_PAYMENT'?'orderPayments/'+row.id:
  domain==='RETAIL'?'retailUnits/'+hash(t,unitId)+'/orders/'+row.id:'schedulingUnits/'+hash(t,unitId)+'/bookings/'+row.id;
 if(doc.ref.path!==expected)return conflict('PAYMENT_GLOBAL_SOURCE_SCOPE_INVALID');
 return owner;
}
async function matches(db:Firestore,tx:Transaction,t:string,p:string,pid:string){
 const find=(q:FirebaseFirestore.Query,providerField:string,idField:string)=>tx.get(q.where('tenantId','==',t).where(providerField,'==',p).where(idField,'==',pid).limit(2));
 const rows=await Promise.all([
  find(db.collection('payments'),'provider','providerPaymentId'),
  find(db.collection('orderPayments'),'provider','providerPaymentId'),
  find(db.collectionGroup('orders'),'payment.provider','payment.providerPaymentId'),
  find(db.collectionGroup('bookings'),'deposit.provider','deposit.providerPaymentId')
 ]);
 const found=rows.flatMap((result,i)=>result.docs.map(d=>ownerFromDocument(d,PAYMENT_SOURCE_DOMAINS[i],t)));
 if(found.length>1)return conflict();
 return found[0]??null;
}
export function readIdentityIndexOwner(raw:FirebaseFirestore.DocumentData|undefined,key:string,t:string,p:string):PaymentIdentityOwner|null{
 if(!raw)return null;
 const o=raw.owner as PaymentIdentityOwner|undefined;
 if(raw.id!==key||raw.schemaVersion!==1||raw.tenantId!==t||!segment(p)||p==='OFFLINE'||raw.provider!==p||!o||!validPaymentOwner(o)||o.tenantId!==t)
  return conflict('PAYMENT_GLOBAL_INDEX_CORRUPT');
 return o;
}
/** All canonical writers use the same tenant/provider/reference fence. Existing
 * pre-index data is checked too, including pending and legacy payments.
 * Return a deferred write so callers can finish ALL transaction reads first. */
export async function stageProviderIdentity(db:Firestore,tx:Transaction,owner:PaymentIdentityOwner,provider:string,pid:string|undefined):Promise<()=>void>{
 if(pid===undefined)return ()=>{};
 if(!validPaymentOwner(owner))return conflict('PAYMENT_GLOBAL_SOURCE_SCOPE_INVALID');
 const t=owner.tenantId,id=providerIdentityKey(t,provider,pid),ref=db.collection('financialProviderIdentities').doc(id);
 const [claim,found]=await Promise.all([tx.get(ref),matches(db,tx,t,provider,pid)]);
 const indexed=readIdentityIndexOwner(claim.data(),id,t,provider);
 if(found&&!samePaymentOwner(found,owner)||indexed&&!samePaymentOwner(indexed,owner))return conflict();
 if(indexed&&!found)return conflict('PAYMENT_GLOBAL_INDEX_ORPHAN');
 if(indexed)return ()=>{};
 // Never store the raw PSP identifier, merchant secret or customer data here.
 return ()=>{tx.create(ref,{id,schemaVersion:1,tenantId:t,provider,owner});};
}
export class FirestoreProviderIdentityLookup implements ProviderIdentityLookup{
 async locate(t:string,p:string,pid:string){
  const id=providerIdentityKey(t,p,pid),db=getFirestore(ensureFirebaseAdminApp());
  return db.runTransaction(async tx=>{
   const [claim,found]=await Promise.all([tx.get(db.collection('financialProviderIdentities').doc(id)),matches(db,tx,t,p,pid)]);
   const indexed=readIdentityIndexOwner(claim.data(),id,t,p);
   if(indexed&&(!found||!samePaymentOwner(indexed,found)))return conflict('PAYMENT_GLOBAL_INDEX_CORRUPT');
   return found;
  },{readOnly:true});
 }
}
