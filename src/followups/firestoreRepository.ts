import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { FollowUpRepository } from './contracts';
import { FollowUp } from './model';
import {createHash} from 'node:crypto';
import {ApplicationError} from '../infrastructure/errors';
import {assertCrmRevision,definedFields} from '../infrastructure/crmWrites';
import {assertFollowUpRequest} from './service';
import {readWorkspacePage,type WorkspacePageInput} from '../conversations/workspacePage';
import {assertActivityWriteAuthority} from '../conversations/workspaceAuthority';
import type {TenantContext} from '../types/contracts';
import {reserveUsageInTransaction} from '../plans/quotaFirestore';
import {quotaError} from '../plans/quotaModel';

function db() {
  if (!getApps().length) {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    initializeApp(projectId ? { projectId } : undefined);
  }
  return getFirestore();
}

export class FirestoreFollowUpRepository implements FollowUpRepository {
  listPage(tenantId:string,input:WorkspacePageInput){return readWorkspacePage<FollowUp>(db().collection('followUps').where('tenantId','==',tenantId),[tenantId,'followups'],'scheduledAt','asc',input);}
  async createAtomic(followUp:FollowUp,operatorContext?:TenantContext):Promise<FollowUp>{
    const database=db(),id='fu_'+createHash('sha256').update(JSON.stringify([followUp.tenantId,followUp.idempotencyKey])).digest('hex');
    return database.runTransaction(async tx=>{
      if(operatorContext)await assertActivityWriteAuthority(database,tx,operatorContext,followUp.tenantId,'FOLLOW_UP');
      const prior=await tx.get(database.collection('followUps').where('tenantId','==',followUp.tenantId).where('idempotencyKey','==',followUp.idempotencyKey).limit(2));
      if(prior.size>1)throw new ApplicationError({category:'CONFLICT',code:'FOLLOWUP_IDEMPOTENCY_CONFLICT',message:'Follow-up history requires review.'});
      if(!prior.empty){const current=prior.docs[0].data() as FollowUp;assertFollowUpRequest(current,followUp);return current;}
      const customer=(await tx.get(database.collection('customers').doc(followUp.customerId))).data();
      if(!customer||customer.tenantId!==followUp.tenantId||customer.id!==followUp.customerId||customer.status!=='ACTIVE')throw new ApplicationError({category:'NOT_FOUND',code:'CUSTOMER_NOT_FOUND',message:'Customer not found.'});
      for(const [collection,key] of [['conversations','conversationId'],['opportunities','opportunityId']] as const){
        const linkedId=followUp[key];if(!linkedId)continue;
        const linked=(await tx.get(database.collection(collection).doc(linkedId))).data();
        if(!linked||linked.tenantId!==followUp.tenantId||linked.customerId!==followUp.customerId||linked.id!==linkedId)throw new ApplicationError({category:'NOT_FOUND',code:'FOLLOWUP_REFERENCE_NOT_FOUND',message:'Follow-up reference not found.'});
      }
      const next=definedFields({...followUp,id,...(operatorContext?{lastActorId:operatorContext.userId}:{})});tx.create(database.collection('followUps').doc(id),next);
      tx.create(database.collection('activityAudit').doc('followup_'+id),{tenantId:next.tenantId,entityId:id,action:'FOLLOWUP_SCHEDULED',actorId:next.lastActorId??'internal',occurredAt:next.createdAt});
      return next;
    });
  }
  async updateIfCurrent(followUp:FollowUp,expectedUpdatedAt:string,operatorContext?:TenantContext):Promise<FollowUp>{
    const database=db(),ref=database.collection('followUps').doc(followUp.id);
    return database.runTransaction(async tx=>{
      const current=(await tx.get(ref)).data() as FollowUp|undefined;
      if(!current||current.id!==followUp.id||current.tenantId!==followUp.tenantId||current.customerId!==followUp.customerId)throw new ApplicationError({category:'NOT_FOUND',code:'FOLLOWUP_NOT_FOUND',message:'Follow-up not found.'});
      if(operatorContext)await assertActivityWriteAuthority(database,tx,operatorContext,followUp.tenantId,followUp.status==='CANCELLED'?undefined:'FOLLOW_UP');
      assertCrmRevision(current,expectedUpdatedAt);
      if(followUp.status!=='CANCELLED'){
        if(!['SCHEDULED','RETRY'].includes(current.status)||!['COMPLETED','RETRY','FAILED'].includes(followUp.status)||!Number.isSafeInteger(current.attempt)||current.attempt<0||followUp.attempt!==current.attempt+1)
          return quotaError('FOLLOWUP_TRANSITION_INVALID','CONFLICT');
        const admission=await reserveUsageInTransaction(database,tx,{tenantId:current.tenantId,metric:'followUps',operationId:'execute:'+createHash('sha256').update(JSON.stringify([current.id,followUp.attempt])).digest('hex'),amount:1,state:'CONSUMED'},Date.now());
        if(!admission.fresh)return quotaError('USAGE_REPLAY_REQUIRES_RECONCILIATION','CONFLICT');
      }
      const next=definedFields({...followUp,...(operatorContext?{lastActorId:operatorContext.userId}:{})});tx.set(ref,next);
      tx.create(database.collection('activityAudit').doc(createHash('sha256').update(JSON.stringify([next.tenantId,next.id,next.updatedAt])).digest('hex')),{tenantId:next.tenantId,entityId:next.id,action:'FOLLOWUP_'+next.status,actorId:next.lastActorId??'internal',occurredAt:next.updatedAt});
      return next;
    });
  }
  async listByTenant(tenantId: string): Promise<FollowUp[]> {
    const snapshot = await db().collection('followUps').where('tenantId', '==', tenantId).get();
    return snapshot.docs.map((doc) => doc.data() as FollowUp).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }

  async findById(tenantId: string, id: string): Promise<FollowUp | null> {
    const doc = await db().collection('followUps').doc(id).get();
    if (!doc.exists) return null;
    const item = doc.data() as FollowUp;
    return item.tenantId === tenantId ? item : null;
  }

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<FollowUp | null> {
    const snapshot = await db().collection('followUps')
      .where('tenantId', '==', tenantId)
      .where('idempotencyKey', '==', idempotencyKey)
      .limit(1)
      .get();
    return snapshot.empty ? null : snapshot.docs[0].data() as FollowUp;
  }

  async listDue(tenantId: string, dueBefore: string): Promise<FollowUp[]> {
    const snapshot = await db().collection('followUps')
      .where('tenantId', '==', tenantId)
      .where('scheduledAt', '<=', dueBefore)
      .get();
    return snapshot.docs
      .map((doc) => doc.data() as FollowUp)
      .filter((item) => item.status === 'SCHEDULED' || item.status === 'RETRY')
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }

  async create(followUp: FollowUp): Promise<FollowUp> {
    await db().collection('followUps').doc(followUp.id).create(followUp);
    return followUp;
  }

  async update(followUp: FollowUp): Promise<FollowUp> {
    await db().collection('followUps').doc(followUp.id).set(followUp, { merge: false });
    return followUp;
  }
}
