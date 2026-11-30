import { getFirestore } from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {isDeepStrictEqual} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import type {TenantContext} from '../types/contracts';
import {readCommercialUnit,commercialDenied,commercialScope,isCommercialBinding,sameCommercialBinding} from '../finance/commercialUnit';
import { QuoteItemRepository, QuoteRepository,type QuoteRequestIdentity } from './contracts';
import { Quote, QuoteItem } from './model';
import type {CatalogItem} from '../catalog/model';
import {readWorkspacePage,type WorkspacePageInput} from '../conversations/workspacePage';

function db(){return getFirestore(ensureFirebaseAdminApp());}
const clean=<T extends object>(row:T)=>Object.fromEntries(Object.entries(row).filter(([,v])=>v!==undefined)) as T;
function conflict(code:string):never{return commercialDenied(code,'CONFLICT');}
export class FirestoreQuoteRepository implements QuoteRepository {
 async listByTenant(tenantId:string):Promise<Quote[]>{
  const snapshot=await db().collection('quotes').where('tenantId','==',tenantId).get();
  return snapshot.docs.map(doc=>doc.data() as Quote).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
 }
 async listPageByTenant(tenantId:string,unitId:string,input:WorkspacePageInput){
  return readWorkspacePage<Quote>(db().collection('quotes').where('tenantId','==',tenantId).where('unitId','==',unitId),[tenantId,'quotes',unitId],'createdAt','desc',input);
 }
 async findById(tenantId:string,id:string):Promise<Quote|null>{
  const doc=await db().collection('quotes').doc(id).get(),quote=doc.data() as Quote|undefined;
  return quote?.tenantId===tenantId&&quote.id===id?quote:null;
 }
 async create(_quote:Quote):Promise<Quote>{return commercialDenied('COMMERCIAL_UNIT_AUTHORITY_REQUIRED');}
 async createScoped(context:TenantContext,unitId:string,quote:Quote,items:QuoteItem[],identity?:QuoteRequestIdentity):Promise<Quote>{
  const s=commercialScope(context,unitId),database=db();
  return database.runTransaction(async tx=>{
   const now=new Date(),binding=await readCommercialUnit(database,tx,context,s.unitId,'QUOTE',now);
   if(identity&&(!/^[-A-Za-z0-9_]{8,128}$/.test(identity.key)||!/^[a-f0-9]{64}$/.test(identity.fingerprint)))return conflict('QUOTE_IDEMPOTENCY_CONFLICT');
   const requestRef=identity?database.collection('quoteCreationRequests').doc(createHash('sha256').update(JSON.stringify([s.tenantId,s.unitId,identity.key])).digest('hex')):undefined;
   if(requestRef){
    const previous=await tx.get(requestRef);
    if(previous.exists){
     if(previous.get('tenantId')!==s.tenantId||previous.get('unitId')!==s.unitId||previous.get('fingerprint')!==identity!.fingerprint||typeof previous.get('quoteId')!=='string')return conflict('QUOTE_IDEMPOTENCY_CONFLICT');
     const prior=(await tx.get(database.collection('quotes').doc(previous.get('quoteId') as string))).data() as Quote|undefined;
     if(!prior||prior.id!==previous.get('quoteId')||prior.tenantId!==s.tenantId||prior.unitId!==s.unitId||!isCommercialBinding(prior.unitBinding))return conflict('QUOTE_IDEMPOTENCY_CONFLICT');
     return prior;
    }
   }
   if(quote.tenantId!==s.tenantId||quote.unitId!==undefined||quote.unitBinding!==undefined||quote.version!==undefined||
    quote.status!=='DRAFT'||quote.currency!=='BRL'||!items.length||items.length>100||
    !Number.isSafeInteger(quote.discountMinor)||quote.discountMinor<0||!Number.isSafeInteger(quote.subtotalMinor)||
    quote.totalMinor!==quote.subtotalMinor-quote.discountMinor||quote.totalMinor<0)
    return conflict('QUOTE_SOURCE_MISMATCH');
   const customer=await tx.get(database.collection('customers').doc(quote.customerId));
   if(!customer.exists||customer.get('id')!==quote.customerId||customer.get('tenantId')!==s.tenantId||customer.get('status')!=='ACTIVE')
    return conflict('QUOTE_CUSTOMER_CHANGED');
   if(quote.opportunityId){
    const o=await tx.get(database.collection('opportunities').doc(quote.opportunityId));
    if(!o.exists||o.get('id')!==quote.opportunityId||o.get('tenantId')!==s.tenantId||o.get('customerId')!==quote.customerId)
     return conflict('QUOTE_OPPORTUNITY_CUSTOMER_MISMATCH');
   }
   let total=0;const ids=new Set<string>();
   for(const item of items){
    const catalogId=item.itemType==='PRODUCT'?item.productId:item.serviceId;
    if(!catalogId||ids.has(item.id)||item.tenantId!==s.tenantId||item.unitId!==s.unitId||item.quoteId!==quote.id||
     !Number.isSafeInteger(item.quantity)||item.quantity<1||!Number.isSafeInteger(item.totalMinor)||item.totalMinor<0||
     item.totalMinor!==item.unitPriceMinor*item.quantity)return conflict('QUOTE_ITEM_SOURCE_MISMATCH');
    ids.add(item.id);
    const catalog=(await tx.get(database.collection('catalogItems').doc(catalogId))).data() as CatalogItem|undefined;
    if(!catalog||catalog.id!==catalogId||catalog.tenantId!==s.tenantId||!catalog.active||catalog.currency!=='BRL'||
     catalog.type!==item.itemType||catalog.name!==item.descriptionSnapshot||catalog.priceMinor!==item.unitPriceMinor)
     return conflict('QUOTE_CATALOG_CHANGED');
    total+=item.totalMinor;
    if(!Number.isSafeInteger(total))return conflict('QUOTE_AMOUNT_INVALID');
   }
   if(total!==quote.subtotalMinor)return conflict('QUOTE_AMOUNT_INVALID');
   const next:Quote=clean({...quote,...s,unitBinding:binding,version:1,createdAt:now.toISOString(),updatedAt:now.toISOString()});
   const ref=database.collection('quotes').doc(next.id);
   tx.create(ref,next);tx.create(ref.collection('versions').doc('1'),next);
   for(const item of items)tx.create(database.collection('quoteItems').doc(item.id),clean(item));
   if(requestRef)tx.create(requestRef,{...s,quoteId:next.id,fingerprint:identity!.fingerprint,createdAt:next.createdAt,createdBy:context.userId});
   tx.create(database.collection('commercialWorkspaceAudit').doc(randomUUID()),{...s,entityId:next.id,actorId:context.userId,action:'QUOTE_CREATED',version:next.version,occurredAt:next.createdAt});
   return next;
  });
 }
 async update(quote:Quote,context?:TenantContext):Promise<Quote>{
  if(!context||!quote.unitId||!isCommercialBinding(quote.unitBinding))return commercialDenied('COMMERCIAL_LEGACY_QUOTE_READ_ONLY');
  const s=commercialScope(context,quote.unitId),database=db(),ref=database.collection('quotes').doc(quote.id);
  return database.runTransaction(async tx=>{
   const old=(await tx.get(ref)).data() as Quote|undefined;
   if(!old||old.id!==quote.id||old.tenantId!==s.tenantId||old.unitId!==s.unitId||!isCommercialBinding(old.unitBinding)||
    !sameCommercialBinding(old.unitBinding,quote.unitBinding)||!Number.isSafeInteger(old.version)||old.version!==quote.version||
    !isDeepStrictEqual(clean(old),clean({...quote,status:old.status,sentAt:old.sentAt,acceptedAt:old.acceptedAt,updatedAt:old.updatedAt})))
    return conflict('QUOTE_VERSION_CONFLICT');
   const now=new Date(),binding=await readCommercialUnit(database,tx,context,s.unitId,'QUOTE',now);
   if(binding.vertical!==old.unitBinding.vertical||binding.operationMode!==old.unitBinding.operationMode)
    return conflict('QUOTE_UNIT_PROFILE_CHANGED');
   if(!(old.status==='DRAFT'&&quote.status==='SENT'||old.status==='SENT'&&quote.status==='ACCEPTED')||
    quote.status==='ACCEPTED'&&old.validUntil&&Date.parse(old.validUntil)<now.valueOf())
    return conflict('QUOTE_TRANSITION_INVALID');
   const next:Quote=clean({...old,status:quote.status,version:old.version!+1,updatedAt:now.toISOString(),
    ...(quote.status==='SENT'?{sentAt:now.toISOString()}:{acceptedAt:now.toISOString()})});
   tx.set(ref,next);tx.create(ref.collection('versions').doc(String(next.version)),next);
   tx.create(database.collection('commercialWorkspaceAudit').doc(randomUUID()),{...s,entityId:next.id,actorId:context.userId,action:'QUOTE_'+next.status,version:next.version,occurredAt:next.updatedAt});
   return next;
  });
 }
}

export class FirestoreQuoteItemRepository implements QuoteItemRepository {
 async listByQuote(tenantId:string,quoteId:string):Promise<QuoteItem[]>{
  const snapshot=await db().collection('quoteItems').where('tenantId','==',tenantId).where('quoteId','==',quoteId).get();
  return snapshot.docs.map(doc=>doc.data() as QuoteItem);
 }
 async createMany(_items:QuoteItem[]):Promise<QuoteItem[]>{return commercialDenied('COMMERCIAL_ATOMIC_QUOTE_REQUIRED');}
}
