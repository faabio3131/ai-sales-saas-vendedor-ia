import { getFirestore,type Transaction } from 'firebase-admin/firestore';
import {randomUUID} from 'node:crypto';
import { ensureFirebaseAdminApp } from '../infrastructure/firebaseAdmin';
import { CatalogRepository } from './contracts';
import { CatalogItem } from './model';
import type {TenantContext} from '../types/contracts';
import {ApplicationError} from '../infrastructure/errors';
import {crmConflict,crmId,sameCrmSnapshot} from '../infrastructure/crmWrites';
import {requireBusinessAdmin} from '../business/service';

function db() {
  return getFirestore(ensureFirebaseAdminApp());
}

function toFirestoreCatalogDocument(item: CatalogItem): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(item).filter(([, value]) => value !== undefined),
  );
}
async function catalogAuthority(tx:Transaction,context:TenantContext|undefined,tenantId:string){
  if(!context)return;
  requireBusinessAdmin(context);
  const member=await tx.get(db().collection('users').doc(crmId(context.userId)));
  if(context.tenantId!==tenantId||!member.exists||member.get('tenantId')!==tenantId||member.get('role')!==context.role||member.get('status')!=='ACTIVE')
    throw new ApplicationError({category:'FORBIDDEN',code:'CATALOG_MEMBERSHIP_REQUIRED',message:'Catalog administration requires active authority.'});
}

export class FirestoreCatalogRepository implements CatalogRepository {
  async listByTenant(tenantId: string): Promise<CatalogItem[]> {
    const snapshot = await db().collection('catalogItems').where('tenantId', '==', tenantId).get();
    return snapshot.docs.map((doc) => doc.data() as CatalogItem);
  }

  async findById(tenantId: string, id: string): Promise<CatalogItem | null> {
    const doc = await db().collection('catalogItems').doc(id).get();
    if (!doc.exists) return null;
    const item = doc.data() as CatalogItem;
    return item.tenantId === tenantId ? item : null;
  }

  async create(item: CatalogItem,context?:TenantContext): Promise<CatalogItem> {
    return db().runTransaction(async tx=>{
      await catalogAuthority(tx,context,item.tenantId);
      const ref=db().collection('catalogItems').doc(item.id),prior=await tx.get(ref);
      if(prior.exists){
        if(!item.creationFingerprint||prior.get('tenantId')!==item.tenantId||prior.get('id')!==item.id||prior.get('creationFingerprint')!==item.creationFingerprint)
          throw new ApplicationError({category:'CONFLICT',code:'CATALOG_IDEMPOTENCY_CONFLICT',message:'Catalog request key is already used.'});
        return prior.data() as CatalogItem;
      }
      tx.create(ref,toFirestoreCatalogDocument(item));
      if(context?.userId)tx.create(db().collection('commercialWorkspaceAudit').doc(randomUUID()),{tenantId:item.tenantId,entityId:item.id,actorId:context.userId,action:'CATALOG_CREATED',occurredAt:item.createdAt});
      return item;
    });
  }

  async update(item: CatalogItem,expected?:CatalogItem,context?:TenantContext): Promise<CatalogItem> {
    return db().runTransaction(async tx=>{
      await catalogAuthority(tx,context,item.tenantId);
      const ref=db().collection('catalogItems').doc(item.id),current=(await tx.get(ref)).data() as CatalogItem|undefined;
      if(!current||current.id!==item.id||current.tenantId!==item.tenantId||current.type!==item.type||current.currency!==item.currency||!sameCrmSnapshot(current,expected))return crmConflict();
      tx.set(ref,toFirestoreCatalogDocument(item));
      if(context?.userId)tx.create(db().collection('commercialWorkspaceAudit').doc(randomUUID()),{tenantId:item.tenantId,entityId:item.id,actorId:context.userId,action:'CATALOG_UPDATED',occurredAt:item.updatedAt});
      return item;
    });
  }
}
