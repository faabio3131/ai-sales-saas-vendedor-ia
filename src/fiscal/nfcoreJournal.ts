import {createHash,randomUUID} from 'node:crypto';
import {ApplicationError} from '../infrastructure/errors';
import {buildSalesPreparation,type SaleCommercialFacts,type SalesPreparationRequest,type SalesPreparationReceipt} from './nfcoreSaleContract';
import {buildGovernedPreparation,sameGovernedRef,type GovernedPreparationCommand,type GovernedPreparationReceipt,type GovernedRecord,type GovernedRef} from './nfcoreGovernanceContract';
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
/** Read-only commercial facts; service price is not proof of full settlement. */
export interface FiscalReviewSource {
 snapshot:FiscalSourceSnapshot;facts:SaleCommercialFacts|null;serviceId:string|null;
}
export interface FiscalReviewLink extends BridgeScope{
 sourceSnapshotId:string;sourceFingerprint:string;documentKind:'nfe'|'nfce'|'nfse';
 draft:GovernedRef;actorId:string;proposalDigest:string;
}
export interface FiscalSourceJournal {
 capture(selector:FiscalSourceSelector):Promise<FiscalSourceSnapshot>;
 observe(selector:FiscalSourceSelector,expected:FiscalSourceSnapshot,jurisdiction:FiscalJurisdiction,receipt:CapabilityReceipt):Promise<FiscalCapabilityObservation>;
}
export interface FiscalSalePreparationRecord extends BridgeScope{
 id:string;sourceSnapshotId:string;sourceFingerprint:string;requestDigest:string;idempotencyKey:string;
 selector:FiscalSourceSelector;phase:'SENDING'|'UNCONFIRMED'|'PREPARED'|'REVIEW_REQUIRED'|'SOURCE_CHANGED_REVIEW';
 attemptToken:string;leaseUntil:number;revision:number;receipt:SalesPreparationReceipt|null;
 automaticIssuanceAuthorized:false;externalFiscalDocumentId:null;createdAt:string;updatedAt:string;
}
export interface FiscalSalePreparationReservation<T=SalesPreparationRequest>{
 attempt:FiscalSalePreparationRecord;request:T;dispatch:boolean;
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
 private async read(tx:Transaction,s:FiscalSourceSelector,sale?:{facts?:SaleCommercialFacts;serviceId?:string}):Promise<FiscalSourceSnapshot>{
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
   const snapshot=quoteSource(h,p);
   if(sale){
    if(h.items.some(item=>item.itemType!=='PRODUCT'||!validId(item.productId)))return fiscalError('NFCORE_SALE_PREPARATION_SOURCE_DENIED','FORBIDDEN');
    sale.facts={method:p.method,lines:h.items.map(item=>({sourceItemId:item.productId!,quantity:item.quantity,unitPriceMinor:item.unitPriceMinor,totalMinor:item.totalMinor})),discountMinor:q.discountMinor,freightMinor:0};
   }
   return snapshot;
  }
  if(s.domain==='FOOD_ORDER'){
   const p=(await tx.get(this.db.collection('orderPayments').doc(s.recordId))).data() as OrderPayment|undefined;
   if(!scoped(p,s,s.recordId)||!p||!validId(p.orderId))return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   const o=(await tx.get(this.db.collection('orders').doc(p.orderId))).data() as Order|undefined;
   if(!scoped(o,s,p.orderId)||!o)return fiscalError('NFCORE_SOURCE_SCOPE_DENIED','FORBIDDEN');
   const snapshot=foodSource(o,p);
   if(sale)sale.facts={method:p.method,lines:o.lines.map(item=>({sourceItemId:item.catalogItemId,quantity:item.quantity,unitPriceMinor:item.unitPriceMinor,totalMinor:item.totalMinor})),discountMinor:o.discountMinor,freightMinor:o.deliveryFeeMinor};
   return snapshot;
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
   if(sale)sale.facts={method:o.payment.method,lines:o.lines.map(item=>({sourceItemId:item.itemId,quantity:item.quantity,unitPriceMinor:item.unitPriceMinor,totalMinor:item.totalMinor})),discountMinor:0,freightMinor:0};
   return {...result,sourceFingerprint:fiscalSourceDigest([i.sourceFingerprint,o.lines,o.catalogVersion,o.totalMinor,o.payment,o.acceptanceRef??null,o.completedAt??o.updatedAt])};
  }else{
   const b=(await tx.get(this.db.collection('schedulingUnits').doc(unitKey).collection('bookings').doc(i.sourceId))).data() as Booking|undefined;
   if(!scoped(b,s,i.sourceId)||!b||b.customerId!==i.customerId||b.version!==i.sourceVersion||b.status!=='COMPLETED'||b.updatedAt!==i.sourceEventAt||
    (b.pack?.priceMinor??null)!==i.grossAmountMinor)return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   const derived=bookingFiscalIntent(b);
   if(derived.id!==i.id||derived.classificationState!==i.classificationState||derived.settlementEvidence!==i.settlementEvidence)
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   if(sale&&validId(b.serviceId))sale.serviceId=b.serviceId;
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
 /** Read the source and freeze the same immutable snapshot used by preparation.
  * The browser never supplies quantity, price, settlement or fingerprint authority. */
 async captureReviewSource(s:FiscalSourceSelector):Promise<FiscalReviewSource>{
  return this.db.runTransaction(async tx=>{
   const detail:{facts?:SaleCommercialFacts;serviceId?:string}={};
   const snapshot=await this.read(tx,s,detail),ref=this.db.collection('nfcoreSourceSnapshots').doc(snapshot.id);
   const old=(await tx.get(ref)).data() as FiscalSourceSnapshot|undefined;
   if(old)requireSame(old,snapshot);else tx.create(ref,snapshot);
   return {snapshot,facts:detail.facts??null,serviceId:detail.serviceId??null};
  });
 }
 /** Durable metadata only: no recipient, product facts, secret or request body. */
 async saveCatalogReceipt(scope:BridgeScope,actorId:string,command:string,receipt:GovernedRecord):Promise<void>{
  assertBridgeScope(scope);
  if(!validId(actorId)||!validId(command)||receipt.kind==='review'||receipt.state!=='draft'||!validId(receipt.external_id))
   return fiscalError('NFCORE_WORKSPACE_AUDIT_INVALID','CONFLICT');
  const id=fiscalSourceDigest(['nfcore-governed-catalog-receipt-v1',scope,command]);
  const evidence={id,...scope,actorId,kind:receipt.kind,externalId:receipt.external_id,
   version:receipt.version,pin:receipt.pin,recordedAt:receipt.recorded_at,expiresAt:receipt.expires_at,
   automaticIssuanceAuthorized:false};
  await this.db.runTransaction(async tx=>{
   const ref=this.db.collection('nfcoreGovernedCatalogReceipts').doc(id);
   const old=(await tx.get(ref)).data();
   if(old&&fiscalSourceDigest(old)!==fiscalSourceDigest(evidence))return fiscalError('NFCORE_WORKSPACE_AUDIT_CONFLICT','CONFLICT');
   if(!old)tx.create(ref,evidence);
  });
 }
 async saveReviewLink(s:FiscalSourceSelector,expected:FiscalSourceSnapshot,link:FiscalReviewLink):Promise<void>{
  await this.db.runTransaction(async tx=>{
   const current=await this.read(tx,s);requireSame(current,expected);
   if(link.tenantId!==s.tenantId||link.unitId!==s.unitId||link.sourceSnapshotId!==current.id||
    link.sourceFingerprint!==current.sourceFingerprint||link.draft.external_id!==current.id||
    !validId(link.actorId)||!current.eligibleKinds.includes(link.documentKind))return fiscalError('NFCORE_REVIEW_LINK_INVALID','CONFLICT');
   const ref=this.db.collection('nfcoreSourceSnapshots').doc(current.id).collection('governedReviewLinks').doc(String(link.draft.version));
   const prior=(await tx.get(ref)).data() as FiscalReviewLink|undefined;
   if(prior&&fiscalSourceDigest(prior)!==fiscalSourceDigest(link))return fiscalError('NFCORE_REVIEW_LINK_CONFLICT','CONFLICT');
   if(!prior)tx.create(ref,link);
  });
 }
 async approvedReviewLink(s:FiscalSourceSelector,expected:FiscalSourceSnapshot,record:GovernedRecord):Promise<FiscalReviewLink>{
  return this.db.runTransaction(async tx=>{
   const current=await this.read(tx,s);requireSame(current,expected);
   if(record.kind!=='review'||record.external_id!==current.id||record.state!=='approved'||record.version<2||
    Date.parse(record.expires_at)<=Date.now())return fiscalError('NFCORE_GOVERNED_REVIEW_UNAVAILABLE','CONFLICT');
   const ref=this.db.collection('nfcoreSourceSnapshots').doc(current.id).collection('governedReviewLinks').doc(String(record.version-1));
   const link=(await tx.get(ref)).data() as FiscalReviewLink|undefined;
   if(!link||link.tenantId!==s.tenantId||link.unitId!==s.unitId||link.sourceSnapshotId!==current.id||
    link.sourceFingerprint!==current.sourceFingerprint||link.draft.external_id!==current.id||
    link.draft.version+1!==record.version||link.draft.pin!==record.previous_pin||
    !current.eligibleKinds.includes(link.documentKind))return fiscalError('NFCORE_REVIEW_LINK_REQUIRED','CONFLICT');
   return link;
  });
 }
 /** Reserve the immutable reviewed payload before HTTP. An ambiguous preparation
  * may retry only the same request and key; this never retries issuance. */
 async reserveSale(s:FiscalSourceSelector,review:unknown):Promise<FiscalSalePreparationReservation>{
  return this.reserveSaleCommand(s,review,buildSalesPreparation);
 }
 async reserveGovernedSale(s:FiscalSourceSelector,review:unknown):Promise<FiscalSalePreparationReservation<GovernedPreparationCommand>>{
  return this.reserveSaleCommand(s,review,buildGovernedPreparation);
 }
 private async reserveSaleCommand<T>(s:FiscalSourceSelector,review:unknown,build:(source:FiscalSourceSnapshot,facts:SaleCommercialFacts,review:unknown)=>T):Promise<FiscalSalePreparationReservation<T>>{
  validateSourceSelector(s);
  if(s.domain==='SERVICE_BOOKING')return fiscalError('NFCORE_SERVICE_PREPARATION_UNSUPPORTED','FORBIDDEN');
  return this.db.runTransaction(async tx=>{
   const facts:{facts?:SaleCommercialFacts}={};
   const current=await this.read(tx,s,facts);
   if(!facts.facts)return fiscalError('NFCORE_SALE_PREPARATION_SOURCE_DENIED','FORBIDDEN');
   const request=build(current,facts.facts,review);
   const sourceRef=this.db.collection('nfcoreSourceSnapshots').doc(current.id);
   const saved=(await tx.get(sourceRef)).data() as FiscalSourceSnapshot|undefined;
   if(saved)requireSame(saved,current);
   const id=fiscalSourceDigest(['nfcore-sales-preparation-v1',current.id]);
   const ref=this.db.collection('nfcoreSalePreparations').doc(id);
   const old=(await tx.get(ref)).data() as FiscalSalePreparationRecord|undefined;
   const requestDigest=fiscalSourceDigest(request),idempotencyKey='nfcore-prepare-'+id,now=Date.now(),stamp=new Date(now).toISOString();
   if(old){
    if(old.id!==id||old.tenantId!==s.tenantId||old.unitId!==s.unitId||old.sourceSnapshotId!==current.id||
     old.sourceFingerprint!==current.sourceFingerprint||old.requestDigest!==requestDigest||old.idempotencyKey!==idempotencyKey||
     fiscalSourceDigest(old.selector)!==fiscalSourceDigest(s)||old.automaticIssuanceAuthorized!==false||old.externalFiscalDocumentId!==null)
      return fiscalError('NFCORE_SALE_PREPARATION_CONFLICT','CONFLICT');
    if(old.receipt!==null||old.phase==='SENDING'&&old.leaseUntil>now)return {attempt:old,request,dispatch:false};
    if(!['SENDING','UNCONFIRMED'].includes(old.phase))return fiscalError('NFCORE_SALE_PREPARATION_CONFLICT','CONFLICT');
   }
   const attempt:FiscalSalePreparationRecord={id,tenantId:s.tenantId,unitId:s.unitId,sourceSnapshotId:current.id,sourceFingerprint:current.sourceFingerprint,requestDigest,idempotencyKey,
    selector:{tenantId:s.tenantId,unitId:s.unitId,domain:s.domain,recordId:s.recordId},phase:'SENDING',attemptToken:randomUUID(),leaseUntil:now+60000,
    revision:(old?.revision??0)+1,receipt:null,automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,createdAt:old?.createdAt??stamp,updatedAt:stamp};
   if(!saved)tx.create(sourceRef,current);
   if(old)tx.set(ref,attempt);else tx.create(ref,attempt);
   return {attempt,request,dispatch:true};
  });
 }
 async saleUnconfirmed(a:FiscalSalePreparationRecord):Promise<void>{
  await this.db.runTransaction(async tx=>{
   const ref=this.db.collection('nfcoreSalePreparations').doc(a.id),old=(await tx.get(ref)).data() as FiscalSalePreparationRecord|undefined;
   if(!old||old.tenantId!==a.tenantId||old.unitId!==a.unitId||old.requestDigest!==a.requestDigest||old.attemptToken!==a.attemptToken||old.revision!==a.revision||old.phase!=='SENDING')return;
   tx.set(ref,{...old,phase:'UNCONFIRMED',leaseUntil:0,revision:old.revision+1,updatedAt:new Date().toISOString()});
  });
 }
 async acknowledgeSale(a:FiscalSalePreparationRecord,request:SalesPreparationRequest,receipt:SalesPreparationReceipt):Promise<FiscalSalePreparationRecord>{
  return this.acknowledgeSaleCommand(a,request,request.source,request.document_kind,receipt);
 }
 async acknowledgeGovernedSale(a:FiscalSalePreparationRecord,command:GovernedPreparationCommand,receipt:GovernedPreparationReceipt):Promise<FiscalSalePreparationRecord>{
  if(!receipt.review||!sameGovernedRef(receipt.review,command.request.review))return fiscalError('NFCORE_GOVERNED_RECEIPT_INVALID','PROVIDER');
  return this.acknowledgeSaleCommand(a,command,command.request.source,command.documentKind,receipt);
 }
 private async acknowledgeSaleCommand(a:FiscalSalePreparationRecord,command:SalesPreparationRequest|GovernedPreparationCommand,source:SalesPreparationRequest['source'],documentKind:SalesPreparationRequest['document_kind'],receipt:SalesPreparationReceipt):Promise<FiscalSalePreparationRecord>{
  if(fiscalSourceDigest(command)!==a.requestDigest||fiscalSourceDigest(receipt.source)!==fiscalSourceDigest(source)||
   receipt.documentKind!==documentKind||receipt.transmitted!==false||receipt.environment!=='homologation')
    return fiscalError('NFCORE_SALE_RECEIPT_INVALID','PROVIDER');
  return this.db.runTransaction(async tx=>{
   const ref=this.db.collection('nfcoreSalePreparations').doc(a.id),old=(await tx.get(ref)).data() as FiscalSalePreparationRecord|undefined;
   if(!old||old.tenantId!==a.tenantId||old.unitId!==a.unitId||old.requestDigest!==a.requestDigest||old.attemptToken!==a.attemptToken||old.revision!==a.revision||old.phase!=='SENDING')
    return fiscalError('NFCORE_SALE_PREPARATION_STALE','CONFLICT');
   let same=false;
   try{
    const current=await this.read(tx,a.selector);
    const saved=(await tx.get(this.db.collection('nfcoreSourceSnapshots').doc(a.sourceSnapshotId))).data() as FiscalSourceSnapshot|undefined;
    same=!!saved&&current.id===a.sourceSnapshotId&&current.sourceFingerprint===a.sourceFingerprint&&fiscalSourceDigest(saved)===fiscalSourceDigest(current);
   }catch(e){
    // Persist an actual remote ACK even when the commercial source was refunded
    // or removed during the network round trip. Do not swallow storage failures.
    if(!(e instanceof ApplicationError)||!e.code.startsWith('NFCORE_SOURCE_'))throw e;
   }
   const next:FiscalSalePreparationRecord={...old,receipt,phase:!same?'SOURCE_CHANGED_REVIEW':receipt.status==='ready_to_transmit'?'PREPARED':'REVIEW_REQUIRED',
    leaseUntil:0,revision:old.revision+1,updatedAt:new Date().toISOString()};
   tx.set(ref,next);return next;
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

/** Explicit operator-reviewed preparation only. No automated fiscal dispatch. */
export class NFCoreSalePreparationService{
 constructor(private readonly journal:FirestoreNFCoreJournal,private readonly bridge:NFCoreBridge){}
 async prepare(selector:FiscalSourceSelector,review:unknown):Promise<FiscalSalePreparationRecord>{
  this.bridge.assertSalesPreparation(selector);
  const reservation=await this.journal.reserveSale(selector,review);
  if(!reservation.dispatch)return reservation.attempt;
  try{
   const receipt=await this.bridge.prepareSale(selector,reservation.request,reservation.attempt.idempotencyKey);
   return await this.journal.acknowledgeSale(reservation.attempt,reservation.request,receipt);
  }catch(e){
   await this.journal.saleUnconfirmed(reservation.attempt);
   throw e;
  }
 }
}

/** Governed preparation consumes only a current NFCore review pin and a freshly
 * re-read commercial source. Reuses the same reservation namespace to prevent
 * double preparation through a legacy/governed mode switch. */
export class NFCoreGovernedSalePreparationService{
 constructor(private readonly journal:FirestoreNFCoreJournal,private readonly bridge:NFCoreBridge){}
 async prepare(selector:FiscalSourceSelector,selection:unknown):Promise<FiscalSalePreparationRecord>{
  this.bridge.assertGovernedSales(selector);
  const reservation=await this.journal.reserveGovernedSale(selector,selection);
  if(!reservation.dispatch){
   if(!reservation.attempt.receipt)return reservation.attempt;
   // A historical ACK does not prove that the fiscal product/policy/review is
   // still authorized. NFCore revalidates the same canonical source and review;
   // a fresh HTTP command key avoids replaying an old HTTP cache entry. Its
   // durable source identity must return the same preparation, never a new one.
   const current=await this.bridge.prepareGovernedSale(selector,reservation.request,'nfcore-revalidate-'+randomUUID());
   const {correlationId:_oldCorrelation,replay:_oldReplay,...previous}=reservation.attempt.receipt;
   const {correlationId:_currentCorrelation,replay:_currentReplay,...confirmed}=current;
   if(!current.replay||fiscalSourceDigest(previous)!==fiscalSourceDigest(confirmed))
    return fiscalError('NFCORE_GOVERNED_RECEIPT_INVALID','PROVIDER');
   const source=await this.journal.capture(selector);
   if(source.id!==reservation.attempt.sourceSnapshotId||source.sourceFingerprint!==reservation.attempt.sourceFingerprint)
    return fiscalError('NFCORE_SOURCE_CHANGED','CONFLICT');
   return reservation.attempt;
  }
  try{
   const receipt=await this.bridge.prepareGovernedSale(selector,reservation.request,reservation.attempt.idempotencyKey);
   return await this.journal.acknowledgeGovernedSale(reservation.attempt,reservation.request,receipt);
  }catch(e){await this.journal.saleUnconfirmed(reservation.attempt);throw e;}
 }
}
