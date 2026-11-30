import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore,type Transaction } from 'firebase-admin/firestore';
import {createHash,randomUUID} from 'node:crypto';
import { RevenueExpansionRepository } from './contracts';
import { RevenueExpansion } from './model';
import type {TenantContext} from '../types/contracts';
import type {Subscription} from '../plans/model';
import {FeatureEntitlementService} from '../plans/service';
import {ApplicationError} from '../infrastructure/errors';
import {assertCrmRevision,definedFields} from '../infrastructure/crmWrites';

const expansionError=(code:string,category:'FORBIDDEN'|'CONFLICT'|'NOT_FOUND'='CONFLICT')=>new ApplicationError({category,code,message:'Revenue expansion requires current authorized source evidence.'});
const key=(...values:string[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');

function db() {
  if (!getApps().length) {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    initializeApp(projectId ? { projectId } : undefined);
  }
  return getFirestore();
}

export class FirestoreRevenueExpansionRepository implements RevenueExpansionRepository {
  private async authority(tx:Transaction,ctx:TenantContext,x:RevenueExpansion,checkCatalog:boolean){
    const database=db();
    if(!ctx.userId||!['OWNER','ADMIN'].includes(ctx.role??'')||ctx.tenantId!==x.tenantId)throw expansionError('EXPANSION_ROLE_DENIED','FORBIDDEN');
    const [member,customer,subscription]=await Promise.all([tx.get(database.collection('users').doc(ctx.userId)),tx.get(database.collection('customers').doc(x.customerId)),tx.get(database.collection('subscriptions').doc(ctx.tenantId))]);
    if(member.get('tenantId')!==ctx.tenantId||member.get('status')!=='ACTIVE'||member.get('role')!==ctx.role)throw expansionError('EXPANSION_ROLE_DENIED','FORBIDDEN');
    if(customer.get('tenantId')!==ctx.tenantId||customer.get('id')!==x.customerId||customer.get('status')!=='ACTIVE')throw expansionError('EXPANSION_CUSTOMER_NOT_FOUND','NOT_FOUND');
    const entitlements=new FeatureEntitlementService({findByTenant:async t=>t===ctx.tenantId?(subscription.data() as Subscription|undefined)??null:null,upsert:async()=>{throw expansionError('EXPANSION_SUBSCRIPTION_READ_ONLY');}});
    if(!await entitlements.canUse(ctx.tenantId,x.type))throw expansionError('EXPANSION_ENTITLEMENT_DENIED','FORBIDDEN');
    if(x.opportunityId){const opportunity=await tx.get(database.collection('opportunities').doc(x.opportunityId));if(opportunity.get('id')!==x.opportunityId||opportunity.get('tenantId')!==ctx.tenantId||opportunity.get('customerId')!==x.customerId)throw expansionError('EXPANSION_OPPORTUNITY_NOT_FOUND','NOT_FOUND');}
    if(checkCatalog){
      const item=await tx.get(database.collection('catalogItems').doc(x.catalogItemId));
      if(item.get('id')!==x.catalogItemId||item.get('tenantId')!==ctx.tenantId||item.get('active')!==true||item.get('currency')!=='BRL'||item.get('priceMinor')!==x.suggestedAmountMinor||item.get('name')!==x.catalogItemName||(x.catalogUpdatedAt!==undefined&&item.get('updatedAt')!==x.catalogUpdatedAt))throw expansionError('EXPANSION_CATALOG_STALE');
    }
  }
  async createAtomic(expansion:RevenueExpansion,ctx:TenantContext):Promise<RevenueExpansion>{
    const database=db(),id=expansion.idempotencyKey?'exp_'+key(expansion.tenantId,expansion.idempotencyKey):expansion.id,ref=database.collection('revenueExpansions').doc(id);
    return database.runTransaction(async tx=>{
      const current=(await tx.get(ref)).data() as RevenueExpansion|undefined;
      await this.authority(tx,ctx,expansion,true);
      if(current){
        if(current.id!==id||current.tenantId!==expansion.tenantId||current.idempotencyKey!==expansion.idempotencyKey||current.requestHash!==expansion.requestHash)throw expansionError('EXPANSION_IDEMPOTENCY_CONFLICT');
        return current;
      }
      const next=definedFields({...expansion,id});tx.create(ref,next);
      tx.create(database.collection('revenueExpansionAudit').doc(id+'_created'),{tenantId:ctx.tenantId,expansionId:id,actorId:ctx.userId,action:'SUGGESTED',occurredAt:next.createdAt});return next;
    });
  }
  async updateAtomic(expansion:RevenueExpansion,expectedUpdatedAt:string,ctx:TenantContext,action:'APPROVE'|'ATTRIBUTE'):Promise<RevenueExpansion>{
    const database=db(),ref=database.collection('revenueExpansions').doc(expansion.id);
    return database.runTransaction(async tx=>{
      const current=(await tx.get(ref)).data() as RevenueExpansion|undefined;
      if(!current||current.id!==expansion.id||current.tenantId!==ctx.tenantId)throw expansionError('EXPANSION_NOT_FOUND','NOT_FOUND');
      await this.authority(tx,ctx,current,action==='APPROVE');
      if(action==='ATTRIBUTE'&&current.status==='ATTRIBUTED'){
        if(current.attributedPaymentId===expansion.attributedPaymentId)return current;
        throw expansionError('EXPANSION_ALREADY_ATTRIBUTED');
      }
      assertCrmRevision(current,expectedUpdatedAt);
      if(action==='APPROVE'){
        if(!['SUGGESTED','APPROVAL_REQUIRED','APPROVED'].includes(current.status))throw expansionError('EXPANSION_NOT_APPROVABLE');
        if(current.status==='APPROVED')return current;
      }else{
        if(current.status!=='APPROVED'||!expansion.attributedPaymentId)throw expansionError('EXPANSION_NOT_APPROVED');
        const paymentId=expansion.attributedPaymentId,claimRef=database.collection('revenueExpansionPaymentClaims').doc(key(ctx.tenantId,paymentId));
        const [payment,claim,legacy]=await Promise.all([tx.get(database.collection('payments').doc(paymentId)),tx.get(claimRef),tx.get(database.collection('revenueExpansions').where('tenantId','==',ctx.tenantId).where('attributedPaymentId','==',paymentId).limit(2))]);
        if(payment.get('tenantId')!==ctx.tenantId||payment.get('customerId')!==current.customerId||payment.get('id')!==paymentId)throw expansionError('EXPANSION_PAYMENT_NOT_FOUND','NOT_FOUND');
        if(payment.get('status')!=='CONFIRMED'||payment.get('currency')!=='BRL'||!Number.isSafeInteger(payment.get('amountMinor'))||payment.get('amountMinor')<=0||payment.get('amountMinor')!==expansion.attributedRevenueMinor)throw expansionError('PAYMENT_NOT_CONFIRMED');
        if(claim.exists&&(claim.get('tenantId')!==ctx.tenantId||claim.get('paymentId')!==paymentId||claim.get('expansionId')!==current.id)||legacy.docs.some(row=>row.id!==current.id))throw expansionError('PAYMENT_ALREADY_ATTRIBUTED');
        if(!claim.exists)tx.create(claimRef,{tenantId:ctx.tenantId,paymentId,expansionId:current.id,amountMinor:payment.get('amountMinor'),createdAt:expansion.updatedAt});
      }
      const next=definedFields({...current,status:action==='APPROVE'?'APPROVED' as const:'ATTRIBUTED' as const,updatedAt:expansion.updatedAt,lastActorId:ctx.userId,
        ...(action==='ATTRIBUTE'?{attributedPaymentId:expansion.attributedPaymentId,attributedRevenueMinor:expansion.attributedRevenueMinor,attributedAt:expansion.attributedAt}:{})});
      tx.set(ref,next);tx.create(database.collection('revenueExpansionAudit').doc(randomUUID()),{tenantId:ctx.tenantId,expansionId:current.id,actorId:ctx.userId,action,occurredAt:next.updatedAt});return next;
    });
  }
  async listByTenant(tenantId: string): Promise<RevenueExpansion[]> {
    const snapshot = await db().collection('revenueExpansions').where('tenantId', '==', tenantId).get();
    return snapshot.docs.map((doc) => doc.data() as RevenueExpansion).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async findById(tenantId: string, id: string): Promise<RevenueExpansion | null> {
    const doc = await db().collection('revenueExpansions').doc(id).get();
    if (!doc.exists) return null;
    const value = doc.data() as RevenueExpansion;
    return value.tenantId === tenantId ? value : null;
  }
  async findByPaymentId(tenantId: string, paymentId: string): Promise<RevenueExpansion | null> {
    const snapshot = await db().collection('revenueExpansions').where('tenantId', '==', tenantId).where('attributedPaymentId', '==', paymentId).limit(1).get();
    return snapshot.empty ? null : snapshot.docs[0].data() as RevenueExpansion;
  }
  async create(expansion: RevenueExpansion): Promise<RevenueExpansion> {
    await db().collection('revenueExpansions').doc(expansion.id).create(expansion);
    return expansion;
  }
  async update(expansion: RevenueExpansion): Promise<RevenueExpansion> {
    await db().collection('revenueExpansions').doc(expansion.id).set(expansion, { merge: false });
    return expansion;
  }
}
