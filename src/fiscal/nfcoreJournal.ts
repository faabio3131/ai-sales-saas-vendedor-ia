import {createHash} from 'node:crypto';
import type {Firestore,Transaction} from 'firebase-admin/firestore';
import type {OrderPayment} from '../orderPayments/model';
import type {Order} from '../orders/model';
import type {Payment} from '../payments/model';
import type {RetailOrder} from '../retail/model';
import type {Booking} from '../scheduling/model';
import type {SalesFiscalHandoff} from './model';
import type {MultisectorFiscalIntent} from './multisectorIntents';
import {NFCoreBridge,assertBridgeScope,assertFiscalJurisdiction,fiscalError,type BridgeScope,type CapabilityReceipt,type FiscalJurisdiction} from './nfcoreBridge';
import {foodSource,quoteSource,multisectorSource,fiscalSourceDigest,type FiscalSourceDomain,type FiscalSourceSnapshot} from './nfcoreSource';

export interface FiscalSourceSelector extends BridgeScope{domain:FiscalSourceDomain;recordId:string}
export interface FiscalCapabilityObservation extends BridgeScope {
 id:string;sourceSnapshotId:string;sourceFingerprint:string;environment:'homologation';jurisdiction:FiscalJurisdiction;
 receipt:CapabilityReceipt;observedAt:string;automaticIssuanceAuthorized:false;externalFiscalDocumentId:null;
}
export interface FiscalSourceJournal {
 capture(selector:FiscalSourceSelector):Promise<FiscalSourceSnapshot>;
 observe(selector:FiscalSourceSelector,expected:FiscalSourceSnapshot,jurisdiction:FiscalJurisdiction,receipt:CapabilityReceipt):Promise<FiscalCapabilityObservation>;
}
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(v);
const scoped=(v:{tenantId:string;unitId?:string;id:string}|undefined,s:BridgeScope,id:string)=>!!v&&v.id===id&&v.tenantId===s.tenantId&&v.unitId===s.unitId;
export function validateSourceSelector(s:FiscalSourceSelector):void{
 assertBridgeScope(s);
 if(!validId(s.recordId)||!['QUOTE_SALE','RETAIL','SERVICE_BOOKING','FOOD_ORDER'].includes(s.domain))fiscalError('NFCORE_SOURCE_SELECTOR_INVALID');
}
export function requireCandidate(s:FiscalSourceSnapshot,j:FiscalJurisdiction):void{
 assertFiscalJurisdiction(j);
 if(s.state!=='CLASSIFICATION_REQUIRED'||s.settlement!=='PSP_VERIFIED'||s.automaticIssuanceAuthorized!==false||s.externalFiscalDocumentId!==null||!s.eligibleKinds.includes(j.documentKind)||j.documentKind==='nfse')
  fiscalError('NFCORE_SOURCE_REVIEW_REQUIRED','FORBIDDEN');
}
function requireSame(a:FiscalSourceSnapshot,b:FiscalSourceSnapshot):void{
 if(fiscalSourceDigest(a)!==fiscalSourceDigest(b))fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
}
/** Server-only Firestore evidence. Never writes payment, order, fiscal-document
 * status or provider credentials. The active rules deny direct client access. */
export class FirestoreNFCoreJournal implements FiscalSourceJournal{
 constructor(private readonly db:Firestore){}
 private async read(tx:Transaction,s:FiscalSourceSelector):Promise<FiscalSourceSnapshot>{
  validateSourceSelector(s);
  if(s.domain==='QUOTE_SALE'){
   const h=(await tx.get(this.db.collection('salesFiscalHandoffs').doc(s.recordId))).data() as SalesFiscalHandoff|undefined;
   if(!scoped(h,s,s.recordId)||!h||!validId(h.paymentId))return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   const p=(await tx.get(this.db.collection('payments').doc(h.paymentId))).data() as Payment|undefined;
   if(!scoped(p,s,h.paymentId)||!p)return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   return quoteSource(h,p);
  }
  if(s.domain==='FOOD_ORDER'){
   const p=(await tx.get(this.db.collection('orderPayments').doc(s.recordId))).data() as OrderPayment|undefined;
   if(!scoped(p,s,s.recordId)||!p||!validId(p.orderId))return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   const o=(await tx.get(this.db.collection('orders').doc(p.orderId))).data() as Order|undefined;
   if(!scoped(o,s,p.orderId)||!o)return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   return foodSource(o,p);
  }
  const i=(await tx.get(this.db.collection('multisectorFiscalIntents').doc(s.recordId))).data() as MultisectorFiscalIntent|undefined;
  if(!scoped(i,s,s.recordId)||!i||i.sourceDomain!==s.domain||!validId(i.sourceId))return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
  const unitKey=createHash('sha256').update(JSON.stringify([s.tenantId,s.unitId])).digest('hex');
  if(s.domain==='RETAIL'){
   const o=(await tx.get(this.db.collection('retailUnits').doc(unitKey).collection('orders').doc(i.sourceId))).data() as RetailOrder|undefined;
   if(!scoped(o,s,i.sourceId)||!o||o.customerId!==i.customerId||o.version!==i.sourceVersion||o.status!=='COMPLETED'||
    o.currency!=='BRL'||o.totalMinor!==i.grossAmountMinor||(o.completedAt??o.updatedAt)!==i.sourceEventAt||
    (i.settlementEvidence==='PSP_VERIFIED'&&o.payment.state!=='VERIFIED')||
    (i.settlementEvidence==='OPERATOR_RECORDED'&&o.payment.state!=='MANUAL_RECORDED'))
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
  }else{
   const b=(await tx.get(this.db.collection('schedulingUnits').doc(unitKey).collection('bookings').doc(i.sourceId))).data() as Booking|undefined;
   if(!scoped(b,s,i.sourceId)||!b||b.customerId!==i.customerId||b.version!==i.sourceVersion||b.status!=='COMPLETED'||b.updatedAt!==i.sourceEventAt||
    (b.pack?.priceMinor??null)!==i.grossAmountMinor)return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
  }
  return multisectorSource(i);
 }
 async capture(s:FiscalSourceSelector):Promise<FiscalSourceSnapshot>{
  return this.db.runTransaction(async tx=>{
   const current=await this.read(tx,s),ref=this.db.collection('nfcoreSourceSnapshots').doc(current.id);
   const old=(await tx.get(ref)).data() as FiscalSourceSnapshot|undefined;
   if(old)requireSame(old,current);else tx.create(ref,current);
   return current;
  });
 }
 async observe(s:FiscalSourceSelector,expected:FiscalSourceSnapshot,j:FiscalJurisdiction,receipt:CapabilityReceipt):Promise<FiscalCapabilityObservation>{
  return this.db.runTransaction(async tx=>{
   const current=await this.read(tx,s);requireSame(current,expected);requireCandidate(current,j);
   const sourceRef=this.db.collection('nfcoreSourceSnapshots').doc(current.id);
   const saved=(await tx.get(sourceRef)).data() as FiscalSourceSnapshot|undefined;
   if(!saved)return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   requireSame(current,saved);
   if(!validId(receipt.correlationId))return fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
   const id=fiscalSourceDigest(['nfcore-capability-v1',current.id,receipt.correlationId]);
   const ref=this.db.collection('nfcoreCapabilityObservations').doc(id);
   const old=(await tx.get(ref)).data() as FiscalCapabilityObservation|undefined;
   const observation:FiscalCapabilityObservation={id,tenantId:current.tenantId,unitId:current.unitId,sourceSnapshotId:current.id,sourceFingerprint:current.sourceFingerprint,environment:'homologation',jurisdiction:j,receipt,observedAt:old?.observedAt??new Date().toISOString(),automaticIssuanceAuthorized:false,externalFiscalDocumentId:null};
   if(old&&fiscalSourceDigest(old)!==fiscalSourceDigest(observation))return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   if(!old)tx.create(ref,observation);
   return observation;
  });
 }
}
export class NFCoreReadinessService{
 constructor(private readonly journal:FiscalSourceJournal,private readonly bridge:NFCoreBridge){}
 async inspect(selector:FiscalSourceSelector,jurisdiction:FiscalJurisdiction):Promise<FiscalCapabilityObservation>{
  this.bridge.assertScope(selector);validateSourceSelector(selector);
  const snapshot=await this.journal.capture(selector);requireCandidate(snapshot,jurisdiction);
  const receipt=await this.bridge.capabilities(selector,jurisdiction);
  // Re-read all current source evidence after the network round trip.
  // Even positive readiness is only an observation, never an issuance grant.
  return this.journal.observe(selector,snapshot,jurisdiction,receipt);
 }
}
