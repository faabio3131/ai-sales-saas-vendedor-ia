import {createHash} from 'node:crypto';
import type {Firestore,Transaction} from 'firebase-admin/firestore';
import type {OrderPayment} from '../orderPayments/model';
import type {Order} from '../orders/model';
import type {Payment} from '../payments/model';
import type {Quote,QuoteItem} from '../quotes/model';
import {isCommercialBinding,sameCommercialBinding} from '../finance/commercialUnit';
import type {RetailOrder} from '../retail/model';
import type {Booking} from '../scheduling/model';
import type {SalesFiscalHandoff} from './model';
import {retailFiscalIntent,bookingFiscalIntent,type MultisectorFiscalIntent} from './multisectorIntents';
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
   if(!validId(h.quoteId))return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   const quoteRef=this.db.collection('quotes').doc(h.quoteId);
   const q=(await tx.get(quoteRef)).data() as Quote|undefined;
   if(!scoped(q,s,h.quoteId)||!q||q.status!=='ACCEPTED'||q.customerId!==h.customerId||q.totalMinor!==h.amountMinor||
    q.currency!=='BRL'||!Number.isSafeInteger(q.version)||q.version!==p.quoteVersion||!isCommercialBinding(p.unitBinding)||
    !sameCommercialBinding(q.unitBinding,p.unitBinding))return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   const rows=await tx.get(this.db.collection('quoteItems').where('tenantId','==',s.tenantId).where('quoteId','==',h.quoteId).limit(501));
   const items=rows.docs.map(doc=>doc.data() as QuoteItem);
   if(items.length<1||items.length>500||items.length!==h.items.length||items.some((item,i)=>!scoped(item,s,rows.docs[i].id)||item.quoteId!==h.quoteId))
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   const normalize=(items:SalesFiscalHandoff['items'])=>items.map(item=>fiscalSourceDigest(item)).sort();
   const currentItems=items.map(item=>({itemType:item.itemType,productId:item.productId,serviceId:item.serviceId,description:item.descriptionSnapshot,quantity:item.quantity,unitPriceMinor:item.unitPriceMinor,totalMinor:item.totalMinor}));
   if(fiscalSourceDigest(normalize(currentItems))!==fiscalSourceDigest(normalize(h.items)))return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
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
    (i.settlementEvidence==='PSP_VERIFIED'&&(o.payment.state!=='VERIFIED'||!o.payment.providerPaymentId||!o.payment.provider||o.payment.provider==='OFFLINE'||
      !/^[a-f0-9]{64}$/.test(o.payment.merchantBindingHash??'')||!o.payment.verifiedAt||!Number.isFinite(Date.parse(o.payment.verifiedAt))))||
    (i.settlementEvidence==='OPERATOR_RECORDED'&&o.payment.state!=='MANUAL_RECORDED'))
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   const derived=retailFiscalIntent(o);
   if(derived.id!==i.id||derived.classificationState!==i.classificationState||derived.paymentCoverage!==i.paymentCoverage||derived.settlementEvidence!==i.settlementEvidence)
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   // The original intent fingerprint predates canonical object ordering. Bind
   // both that immutable record and a canonical hash of the current evidence.
   const result=multisectorSource(i);
   return {...result,sourceFingerprint:fiscalSourceDigest([i.sourceFingerprint,o.lines,o.catalogVersion,o.totalMinor,o.payment,o.acceptanceRef??null,o.completedAt??o.updatedAt])};
  }else{
   const b=(await tx.get(this.db.collection('schedulingUnits').doc(unitKey).collection('bookings').doc(i.sourceId))).data() as Booking|undefined;
   if(!scoped(b,s,i.sourceId)||!b||b.customerId!==i.customerId||b.version!==i.sourceVersion||b.status!=='COMPLETED'||b.updatedAt!==i.sourceEventAt||
    (b.pack?.priceMinor??null)!==i.grossAmountMinor)return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   const derived=bookingFiscalIntent(b);
   if(derived.id!==i.id||derived.classificationState!==i.classificationState||derived.settlementEvidence!==i.settlementEvidence)
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   return {...multisectorSource(i),sourceFingerprint:fiscalSourceDigest([i.sourceFingerprint,b.serviceId,b.pack??null,b.deposit,b.updatedAt])};
  }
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
