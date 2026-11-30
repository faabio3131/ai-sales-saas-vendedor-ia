import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {createHash} from 'node:crypto';
import {getFirestore,type Transaction,type Firestore} from 'firebase-admin/firestore';
import {isDeepStrictEqual} from 'node:util';
import {sameCommercialBinding,isCommercialBinding} from '../finance/commercialUnit';
import {assertPayableScopedQuote,quoteReservationKey,type ScopedPaymentCreationIntent} from './creationIntent';
import type {Quote} from '../quotes/model';
import {ApplicationError} from '../infrastructure/errors';
import {stageProviderIdentity} from './providerIdentity';
import type {PaymentRepository,PaymentWebhookEventRepository} from './contracts';
import type {Payment,PaymentStatus,PaymentWebhookEvent} from './model';

/** Payment state and its fiscal *source event* share one Firestore transaction.
 * This is NOT a fiscal document, a tax decision, or authority to issue one.
 */
function database(){
 ensureFirebaseAdminApp();
 return getFirestore(ensureFirebaseAdminApp());
}
function conflict(code:string):never{
 throw new ApplicationError({category:'CONFLICT',code,message:'Canonical payment state conflict.'});
}
function fiscalFact(payment:Payment,oldStatus:PaymentStatus|null){
 if(payment.status!=='CONFIRMED'&&payment.status!=='REFUNDED')return null;
 if(payment.status==='CONFIRMED'&&(!payment.confirmedAt||
    !Number.isFinite(Date.parse(payment.confirmedAt))))conflict('PAYMENT_CONFIRMATION_TIMESTAMP_REQUIRED');
 const id=createHash('sha256').update(JSON.stringify([
  payment.tenantId,payment.id,payment.status,payment.confirmedAt??null,
 ])).digest('hex');
 return {id,tenantId:payment.tenantId,paymentId:payment.id,
  quoteId:payment.quoteId,customerId:payment.customerId,
  provider:payment.provider,providerPaymentId:payment.providerPaymentId??null,
  status:payment.status,previousStatus:oldStatus,amountMinor:payment.amountMinor,
  currency:payment.currency,confirmedAt:payment.confirmedAt??null,
  source:'CANONICAL_PAYMENT_TRANSACTION',at:payment.updatedAt,
  ...(payment.unitId!==undefined?{unitId:payment.unitId,quoteVersion:payment.quoteVersion,paymentVersion:payment.version,
   verificationSource:payment.verificationSource,verifiedAt:payment.verifiedAt,merchantBindingHash:payment.merchantBindingHash}:{} )};
}
function assertIdentity(old:Payment,next:Payment){
 if(old.id!==next.id||old.tenantId!==next.tenantId||old.unitId!==next.unitId||old.quoteVersion!==next.quoteVersion||
   !sameCommercialBinding(old.unitBinding,next.unitBinding)||old.saleId!==next.saleId||
   old.quoteId!==next.quoteId||old.customerId!==next.customerId||
   old.amountMinor!==next.amountMinor||old.currency!==next.currency||
   old.provider!==next.provider||old.providerPaymentId!==next.providerPaymentId||
   old.merchantBindingHash!==next.merchantBindingHash||
   old.idempotencyKey!==next.idempotencyKey||old.method!==next.method)
  conflict('PAYMENT_FINANCIAL_IDENTITY_CONFLICT');
}
async function verifyScopedPayment(db:Firestore,tx:Transaction,p:Payment){
 if(!p.unitId||!isCommercialBinding(p.unitBinding)||!Number.isSafeInteger(p.version)||p.version!<1||
  !Number.isSafeInteger(p.quoteVersion)||!Number.isSafeInteger(p.amountMinor)||p.amountMinor<=0||
  p.currency!=='BRL')conflict('PAYMENT_SCOPED_BINDING_INVALID');
 const [quote,reservation,intent]=await Promise.all([
  tx.get(db.collection('quotes').doc(p.quoteId)),
  tx.get(db.collection('quotePaymentReservations').doc(quoteReservationKey(p.tenantId,p.unitId,p.quoteId))),
  tx.get(db.collection('paymentCreationIntents').doc(p.id))
 ]);
 const q=quote.data() as Quote|undefined,i=intent.data() as ScopedPaymentCreationIntent|undefined;
 assertPayableScopedQuote(q,p.tenantId,p.unitId);
 if(q.id!==p.quoteId||q.version!==p.quoteVersion||q.customerId!==p.customerId||q.totalMinor!==p.amountMinor||
  !sameCommercialBinding(q.unitBinding,p.unitBinding)||
  reservation.get('tenantId')!==p.tenantId||reservation.get('unitId')!==p.unitId||
  reservation.get('quoteId')!==p.quoteId||reservation.get('quoteVersion')!==p.quoteVersion||reservation.get('paymentId')!==p.id||
  !i||i.tenantId!==p.tenantId||i.unitId!==p.unitId||i.paymentId!==p.id||i.quoteId!==p.quoteId||i.quoteVersion!==p.quoteVersion||
  i.amountMinor!==p.amountMinor||i.method!==p.method||i.providerId!==p.provider||i.idempotencyKey!==p.idempotencyKey||
  i.merchantBindingHash!==p.merchantBindingHash||!sameCommercialBinding(i.unitBinding,p.unitBinding))
   conflict('PAYMENT_SCOPED_BINDING_INVALID');
 const version=await tx.get(quote.ref.collection('versions').doc(String(q.version)));
 if(!version.exists||!isDeepStrictEqual(version.data(),q))conflict('PAYMENT_SCOPED_BINDING_INVALID');
}
export class FirestorePaymentRepository implements PaymentRepository{
 async listByTenant(tenantId:string){
  const result=await database().collection('payments').where('tenantId','==',tenantId).get();
  return result.docs.map(doc=>doc.data() as Payment);
 }
 async findById(tenantId:string,id:string){
  const doc=await database().collection('payments').doc(id).get();
  const p=doc.data() as Payment|undefined;
  return p?.tenantId===tenantId?p:null;
 }
 async findByIdempotencyKey(tenantId:string,key:string){
  const result=await database().collection('payments').where('tenantId','==',tenantId)
   .where('idempotencyKey','==',key).limit(1).get();
  return result.empty?null:result.docs[0].data() as Payment;
 }
 async findByProviderPaymentId(tenantId:string,provider:string,providerPaymentId:string){
  const result=await database().collection('payments').where('tenantId','==',tenantId)
   .where('provider','==',provider).where('providerPaymentId','==',providerPaymentId).limit(2).get();
  if(result.size>1)conflict('PAYMENT_GLOBAL_IDENTITY_CONFLICT');
  return result.empty?null:result.docs[0].data() as Payment;
 }
 async create(payment:Payment){
  const db=database(),ref=db.collection('payments').doc(payment.id);
  if(payment.unitId!==undefined||payment.unitBinding!==undefined){
   return db.runTransaction(async tx=>{
    await verifyScopedPayment(db,tx,payment);
    if(payment.version!==1||!['PENDING','FAILED','CANCELLED','EXPIRED','CREATED'].includes(payment.status)||payment.confirmedAt||payment.verificationSource||payment.verifiedAt)
     conflict('PAYMENT_SCOPED_CREATION_INVALID');
    const commit=await stageProviderIdentity(db,tx,{tenantId:payment.tenantId,unitId:payment.unitId!,domain:'QUOTE_PAYMENT',sourceId:payment.id},payment.provider,payment.providerPaymentId);
    commit();tx.create(ref,payment);tx.create(ref.collection('versions').doc('1'),payment);return payment;
   });
  }
  const event=fiscalFact(payment,null);
  const eventRef=event?db.collection('fiscalPaymentEvents').doc(event.id):null;
  await db.runTransaction(async tx=>{
   const existing=await tx.get(ref),eventExisting=eventRef?await tx.get(eventRef):null;
   if(existing.exists||eventExisting?.exists)conflict('PAYMENT_CREATION_CONFLICT');
   const commit=await stageProviderIdentity(db,tx,{tenantId:payment.tenantId,unitId:null,domain:'QUOTE_PAYMENT',sourceId:payment.id},payment.provider,payment.providerPaymentId);
   commit();tx.create(ref,payment);
   if(eventRef&&event)tx.create(eventRef,event);
  });
  return payment;
 }
 async update(payment:Payment,expectedStatus?:PaymentStatus):Promise<Payment>{
  const db=database(),ref=db.collection('payments').doc(payment.id);
  const event=fiscalFact(payment,expectedStatus??null);
  const eventRef=event?db.collection('fiscalPaymentEvents').doc(event.id):null;
  return db.runTransaction(async tx=>{
   const current=await tx.get(ref),prior=current.data() as Payment|undefined;
   if(!prior)conflict('PAYMENT_NOT_FOUND');
   assertIdentity(prior,payment);
   const priorStatus=prior.status;
   if(payment.unitId!==undefined){
    await verifyScopedPayment(db,tx,payment);
    if(!Number.isSafeInteger(prior.version))conflict('PAYMENT_SCOPED_VERSION_CONFLICT');
    const proof=await tx.get(ref.collection('versions').doc(String(prior.version)));
    if(!proof.exists||!isDeepStrictEqual(proof.data(),prior))conflict('PAYMENT_SCOPED_VERSION_CONFLICT');
    if(priorStatus===payment.status&&prior.confirmedAt===payment.confirmedAt)return prior;
    if(payment.version!==prior.version!+1||payment.updatedAt<prior.updatedAt||
     prior.confirmedAt&&prior.confirmedAt!==payment.confirmedAt||
     ['CONFIRMED','REFUNDED'].includes(payment.status)&&(payment.provider==='OFFLINE'||!payment.providerPaymentId||
      !payment.merchantBindingHash||payment.verificationSource!=='PSP_GET'||payment.verifiedAt!==payment.updatedAt||
      payment.status==='CONFIRMED'&&payment.confirmedAt!==payment.updatedAt||
      payment.status==='REFUNDED'&&(priorStatus!=='CONFIRMED'||!prior.confirmedAt)))
      conflict('PAYMENT_SCOPED_VERSION_CONFLICT');
   }
   if(expectedStatus&&priorStatus!==expectedStatus){
    if(priorStatus===payment.status&&prior.confirmedAt===payment.confirmedAt)return prior;
    conflict('PAYMENT_CONCURRENT_STATUS_CONFLICT');
   }
   if(priorStatus==='REFUNDED'&&payment.status!=='REFUNDED')conflict('PAYMENT_TERMINAL_STATUS_CONFLICT');
   if(priorStatus==='CONFIRMED'&&!['CONFIRMED','REFUNDED'].includes(payment.status))
    conflict('PAYMENT_TERMINAL_STATUS_CONFLICT');
   const oldEvent=eventRef?await tx.get(eventRef):null;
   if(priorStatus===payment.status&&prior.confirmedAt===payment.confirmedAt&&oldEvent?.exists)
    return prior;
   const commit=await stageProviderIdentity(db,tx,{tenantId:payment.tenantId,unitId:payment.unitId??null,domain:'QUOTE_PAYMENT',sourceId:payment.id},payment.provider,payment.providerPaymentId);
   commit();tx.set(ref,payment);
   if(payment.unitId!==undefined)tx.create(ref.collection('versions').doc(String(payment.version)),payment);
   if(eventRef&&event&&!oldEvent?.exists)
    tx.create(eventRef,{...event,previousStatus:priorStatus});
   return payment;
  });
 }
}
export class FirestorePaymentWebhookEventRepository implements PaymentWebhookEventRepository{
 async findByEventId(tenantId:string,provider:string,eventId:string){
  const result=await database().collection('paymentWebhookEvents').where('tenantId','==',tenantId)
   .where('provider','==',provider).where('eventId','==',eventId).limit(1).get();
  return result.empty?null:result.docs[0].data() as PaymentWebhookEvent;
 }
 async create(event:PaymentWebhookEvent){
  await database().collection('paymentWebhookEvents').doc(event.id).create(event);
  return event;
 }
}
