import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {getFirestore} from 'firebase-admin/firestore';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readMembershipStringField} from '../tenancy/firebaseMembershipRepository';
import {ApplicationError} from '../infrastructure/errors';
import type {TenantContext} from '../types/contracts';
import type {Quote} from '../quotes/model';
import {commercialScope,readCommercialUnit,isCommercialBinding,sameCommercialBinding,commercialDenied,type CommercialUnitBinding} from '../finance/commercialUnit';

export interface PaymentCreationIntent {
 tenantId:string;paymentId:string;quoteId:string;method:string;providerId:string;createdAt:string;
}
export interface ScopedPaymentCreationIntent extends PaymentCreationIntent{
 unitId:string;quoteVersion:number;amountMinor:number;unitBinding:CommercialUnitBinding;
 idempotencyKey:string;merchantBindingHash?:string;
}
export const quoteReservationKey=(t:string,u:string,q:string)=>createHash('sha256').update(JSON.stringify([t,u,q])).digest('hex');
export interface PaymentCreationIntentRepository {
 /** Must be an atomic create-only operation; never silently overwrite a prior attempt. */
 reserve(intent:PaymentCreationIntent):Promise<void>;
 reserveScoped?(context:TenantContext,intent:ScopedPaymentCreationIntent):Promise<void>;
 readScopedForRecovery?(context:TenantContext,unitId:string,paymentId:string):Promise<{intent:ScopedPaymentCreationIntent;quote:Quote}>;
}
export function assertPayableScopedQuote(q:Quote|undefined,t:string,u:string):asserts q is Quote&{unitId:string;unitBinding:CommercialUnitBinding;version:number}{
 if(!q||q.tenantId!==t||q.unitId!==u||!isCommercialBinding(q.unitBinding)||
  !Number.isSafeInteger(q.version)||q.version!<3||q.status!=='ACCEPTED'||q.currency!=='BRL'||
  !Number.isSafeInteger(q.totalMinor)||q.totalMinor<=0||typeof q.acceptedAt!=='string'||
  !Number.isFinite(Date.parse(q.acceptedAt)))commercialDenied('PAYMENT_SCOPED_QUOTE_REQUIRED');
}
export class FirestorePaymentCreationIntentRepository implements PaymentCreationIntentRepository {
 async reserve(_intent:PaymentCreationIntent):Promise<void>{
  return commercialDenied('PAYMENT_SCOPED_QUOTE_REQUIRED');
 }
 async readScopedForRecovery(context:TenantContext,unitId:string,paymentId:string){
  const s=commercialScope(context,unitId);
  if(!['OWNER','ADMIN'].includes(context.role??'')||!/^[a-f0-9]{64}$/.test(paymentId))return commercialDenied('PAYMENT_RECOVERY_AUTHORITY_REQUIRED');
  const db=getFirestore(ensureFirebaseAdminApp());
  return db.runTransaction(async tx=>{
   const [member,snapshot]=await Promise.all([tx.get(db.collection('users').doc(context.userId!)),tx.get(db.collection('paymentCreationIntents').doc(paymentId))]);
   const m=member.data(),i=snapshot.data() as ScopedPaymentCreationIntent|undefined;
   if(!m||readMembershipStringField(m,'tenantId')!==s.tenantId||readMembershipStringField(m,'status')!=='ACTIVE'||
    readMembershipStringField(m,'role')!==context.role||!readMembershipStringField(m,'authUserId'))
    return commercialDenied('PAYMENT_RECOVERY_AUTHORITY_REQUIRED');
   if(!i||i.tenantId!==s.tenantId||i.unitId!==s.unitId||i.paymentId!==paymentId||
    !['PIX','PAYMENT_LINK'].includes(i.method)||i.providerId==='OFFLINE'||!/^[a-f0-9]{64}$/.test(i.merchantBindingHash??'')||
    !isCommercialBinding(i.unitBinding)||paymentId!==createHash('sha256').update(JSON.stringify([s.tenantId,i.idempotencyKey])).digest('hex'))
    return commercialDenied('PAYMENT_RECOVERY_SCOPE_UNPROVEN');
   const [qdoc,res]=await Promise.all([tx.get(db.collection('quotes').doc(i.quoteId)),
    tx.get(db.collection('quotePaymentReservations').doc(quoteReservationKey(s.tenantId,s.unitId,i.quoteId)))]);
   const q=qdoc.data() as Quote|undefined;
   assertPayableScopedQuote(q,s.tenantId,s.unitId);
   if(q.id!==i.quoteId||q.version!==i.quoteVersion||q.totalMinor!==i.amountMinor||!sameCommercialBinding(q.unitBinding,i.unitBinding)||
    res.get('tenantId')!==s.tenantId||res.get('unitId')!==s.unitId||res.get('quoteId')!==q.id||res.get('paymentId')!==paymentId||res.get('quoteVersion')!==q.version)
    return commercialDenied('PAYMENT_RECOVERY_SCOPE_UNPROVEN','CONFLICT');
   const version=await tx.get(qdoc.ref.collection('versions').doc(String(q.version)));
   if(!version.exists||!isDeepStrictEqual(version.data(),q))return commercialDenied('PAYMENT_RECOVERY_SCOPE_UNPROVEN','CONFLICT');
   return {intent:i,quote:q};
  },{readOnly:true});
 }
 async reserveScoped(context:TenantContext,intent:ScopedPaymentCreationIntent):Promise<void>{
  const s=commercialScope(context,intent.unitId),db=getFirestore(ensureFirebaseAdminApp());
  const reservation=db.collection('quotePaymentReservations').doc(quoteReservationKey(s.tenantId,s.unitId,intent.quoteId));
  const ref=db.collection('paymentCreationIntents').doc(intent.paymentId);
  return db.runTransaction(async tx=>{
   const binding=await readCommercialUnit(db,tx,context,s.unitId,'PAYMENTS',new Date());
   const [quote,prior,byQuote,payment]=await Promise.all([
    tx.get(db.collection('quotes').doc(intent.quoteId)),tx.get(ref),tx.get(reservation),tx.get(db.collection('payments').doc(intent.paymentId))
   ]);
   const q=quote.data() as Quote|undefined;
   assertPayableScopedQuote(q,s.tenantId,s.unitId);
   if(q.id!==intent.quoteId||intent.tenantId!==s.tenantId||q.version!==intent.quoteVersion||
    q.totalMinor!==intent.amountMinor||!sameCommercialBinding(q.unitBinding,intent.unitBinding)||
    binding.vertical!==q.unitBinding.vertical||binding.operationMode!==q.unitBinding.operationMode||
    intent.paymentId!==createHash('sha256').update(JSON.stringify([s.tenantId,intent.idempotencyKey])).digest('hex')||
    (intent.providerId!=='OFFLINE'&&!/^[a-f0-9]{64}$/.test(intent.merchantBindingHash??'')))
     return commercialDenied('PAYMENT_QUOTE_BINDING_MISMATCH','CONFLICT');
   const version=await tx.get(quote.ref.collection('versions').doc(String(q.version)));
   if(!version.exists||!isDeepStrictEqual(version.data(),q))return commercialDenied('PAYMENT_QUOTE_BINDING_MISMATCH','CONFLICT');
   if(intent.providerId==='OFFLINE'){
    const m=await tx.get(db.collection('paymentMethodSettings').doc(s.tenantId));
    if(m.get('tenantId')!==s.tenantId||!(
      intent.method==='PIX_MANUAL'&&m.get('pixManualEnabled')===true&&typeof m.get('pixKey')==='string'&&m.get('pixKey').trim()||
      intent.method==='CARD_ON_DELIVERY'&&m.get('cardOnDeliveryEnabled')===true||
      intent.method==='CASH_ON_DELIVERY'&&m.get('cashOnDeliveryEnabled')===true))return commercialDenied('PAYMENT_METHOD_DISABLED');
   }else if(!['PIX','PAYMENT_LINK'].includes(intent.method))return commercialDenied('PAYMENT_METHOD_DISABLED');
   if(prior.exists||byQuote.exists||payment.exists)return commercialDenied('PAYMENT_CREATION_UNCERTAIN','CONFLICT');
   // Distinct idempotency keys cannot create a second payment for a quote.
   tx.create(ref,intent);tx.create(reservation,{...s,quoteId:q.id,paymentId:intent.paymentId,quoteVersion:q.version});
  });
 }
}
export class InMemoryPaymentCreationIntentRepository implements PaymentCreationIntentRepository {
 private readonly keys=new Set<string>();
 async reserve(intent:PaymentCreationIntent):Promise<void>{
  if(this.keys.has(intent.paymentId))throw new ApplicationError({
   category:'CONFLICT',code:'PAYMENT_CREATION_UNCERTAIN',message:'Payment attempt already recorded.'});
  this.keys.add(intent.paymentId);
 }
}
