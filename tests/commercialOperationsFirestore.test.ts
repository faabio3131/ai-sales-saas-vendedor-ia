import {describe,it,expect} from 'vitest';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {FirestoreTenantMembershipRepository} from '../src/tenancy/firebaseMembershipRepository';
import {createCatalogRouter} from '../src/catalog/routes';
import {createQuotesRouter} from '../src/quotes/routes';
import {errorHandler} from '../src/api/middleware/errorHandler';
import {MultiSectorOnboarding} from '../src/onboarding/service';
import {FirestoreMultiSectorOnboarding} from '../src/onboarding/firestoreRepository';
import type {Quote,QuoteItem} from '../src/quotes/model';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('Unsafe emulator configuration');
async function harness(){
 const db=getFirestore(ensureFirebaseAdminApp()),tenant='commerce_'+randomUUID().slice(0,20),other='commerce_'+randomUUID().slice(0,20);
 const owner='auth_'+randomUUID(),foreign='auth_'+randomUUID(),staff='auth_'+randomUUID(),delivery='auth_'+randomUUID();
 const member=db.collection('users').doc('member_'+randomUUID()),foreignMember=db.collection('users').doc('member_'+randomUUID());
 await member.create({tenantId:tenant,authUserId:owner,role:'OWNER',status:'ACTIVE'});
 await foreignMember.create({tenantId:other,authUserId:foreign,role:'OWNER',status:'ACTIVE'});
 await db.collection('users').doc('member_'+randomUUID()).create({tenantId:tenant,authUserId:staff,role:'STAFF',status:'ACTIVE'});
 await db.collection('users').doc('member_'+randomUUID()).create({tenantId:tenant,authUserId:delivery,role:'DELIVERY',status:'ACTIVE'});
 const now=new Date().toISOString(),customer='customer_'+randomUUID(),otherCustomer='customer_'+randomUUID();
 for(const [t,id] of [[tenant,customer],[other,otherCustomer]]){
  await db.collection('customers').doc(id).create({id,tenantId:t,name:'Cliente sintético',status:'ACTIVE',externalIdentities:[],createdAt:now,updatedAt:now});
  await db.collection('subscriptions').doc(t).create({id:'subscription_'+t,tenantId:t,planCode:'PREMIUM',status:'ACTIVE',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:now,updatedAt:now});
 }
 const onboarding=new MultiSectorOnboarding(new FirestoreMultiSectorOnboarding());
 for(const [t,userId] of [[tenant,member.id],[other,foreignMember.id]])for(const unitId of ['main','branch']){
  await onboarding.create({tenantId:t,userId,role:'OWNER',requestId:'commerce-fixture'},unitId,{templateId:'general',mode:'NATIVE_OPERATIONS',businessName:'Empresa sintética',assistantName:'Assistente',timezone:'America/Sao_Paulo',memoryRetentionDays:30,contact:'Contato sintético',address:'Endereço sintético',hours:'Horário sintético',reason:'Aceite interno isolado'});
 }
 const sessions=new SessionService(randomUUID()+randomUUID()),auth=createAuthenticationMiddleware(sessions),membership=createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository()),app=express();
 app.use(express.json());app.use('/api/catalog',auth,membership,createCatalogRouter());app.use('/api/quotes',auth,membership,createQuotesRouter());app.use(errorHandler);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 async function req(path:string,method='GET',body?:unknown,principal=owner,t=tenant){
  const result=await fetch(origin+'/api'+path,{method,headers:{'x-tenant-id':t,...(principal?{cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:principal})}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:result.status,body:await result.json() as {ok:boolean;data:any;error?:{code:string}},cache:result.headers.get('cache-control')};
 }
 return {db,tenant,other,owner,foreign,staff,delivery,member,customer,otherCustomer,now,req,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}

describe.skipIf(!enabled)('Commercial workspace authenticated catalog and quote journeys',()=>{
 it('administers the tenant catalog with idempotency, atomic revision checks, explicit clearing and role revocation',async()=>{
  const h=await harness();try{
   const input={type:'PRODUCT',name:'Produto sintético',description:'Descrição',active:true,priceMinor:1999,externalRef:'ref-fixture',idempotencyKey:'catalog-create-01'};
   expect((await h.req('/catalog','POST',input,'')).status).toBe(401);
   expect((await h.req('/catalog','POST',input,h.staff)).status).toBe(403);
   const creates=await Promise.all(Array.from({length:4},()=>h.req('/catalog','POST',input)));
   expect(creates.map(x=>x.status)).toEqual([201,201,201,201]);const item=creates[0].body.data;
   expect(new Set(creates.map(x=>x.body.data.id)).size).toBe(1);
   expect(item).toMatchObject({tenantId:h.tenant,priceMinor:1999,createdBy:h.member.id});
   expect((await h.req('/catalog','POST',{...input,priceMinor:2000})).status).toBe(409);
   const updates=await Promise.all([h.req('/catalog/'+item.id,'PATCH',{expectedUpdatedAt:item.updatedAt,priceMinor:2100}),h.req('/catalog/'+item.id,'PATCH',{expectedUpdatedAt:item.updatedAt,name:'Outro nome'})]);
   expect(updates.map(x=>x.status).sort()).toEqual([200,409]);
   const current=(await h.req('/catalog/'+item.id)).body.data;
   expect((await h.req('/catalog/'+item.id,'PATCH',{name:'Revisão ausente'})).status).toBe(400);
   const cleared=await h.req('/catalog/'+item.id,'PATCH',{expectedUpdatedAt:current.updatedAt,description:null,externalRef:null,priceMinor:null});
   expect(cleared.status).toBe(200);expect(cleared.body.data.description).toBeUndefined();expect(cleared.body.data.externalRef).toBeUndefined();expect(cleared.body.data.priceMinor).toBeUndefined();
   expect((await h.req('/catalog/'+item.id,'PATCH',{expectedUpdatedAt:cleared.body.data.updatedAt,type:'SERVICE'})).status).toBe(400);
   expect((await h.req('/catalog/'+item.id,'GET',undefined,h.foreign,h.other)).status).toBe(404);
   expect((await h.req('/catalog','GET',undefined,h.staff)).status).toBe(200);
   await h.member.update({status:'INACTIVE'});expect((await h.req('/catalog')).status).toBe(403);
  }finally{await h.close();}
 },60000);
 it('creates one quote and immutable item snapshot under concurrent retries, records presentation and acceptance without sending or charging',async()=>{
  const h=await harness();try{
   const p=(await h.req('/catalog','POST',{type:'PRODUCT',name:'Produto',active:true,priceMinor:1250,idempotencyKey:'quote-product-01'})).body.data;
   const s=(await h.req('/catalog','POST',{type:'SERVICE',name:'Serviço',active:true,priceMinor:2300,idempotencyKey:'quote-service-01'})).body.data;
   const input={unitId:'main',customerId:h.customer,items:[{catalogItemId:p.id,quantity:2},{catalogItemId:s.id,quantity:1}],discountMinor:300,idempotencyKey:'quote-create-01'};
   const created=await Promise.all(Array.from({length:6},()=>h.req('/quotes','POST',input)));
   expect(created.map(x=>x.status)).toEqual(Array(6).fill(201));
   const {quote,items}=created[0].body.data as {quote:Quote;items:QuoteItem[]};
   expect(new Set(created.map(x=>x.body.data.quote.id)).size).toBe(1);
   expect(new Set(created.map(x=>x.body.data.items.map((i:QuoteItem)=>i.id).sort().join(','))).size).toBe(1);
   expect(quote).toMatchObject({tenantId:h.tenant,unitId:'main',status:'DRAFT',version:1,subtotalMinor:4800,totalMinor:4500,discountMinor:300});
   expect(items).toHaveLength(2);expect(items.map(i=>i.totalMinor).sort((a,b)=>a-b)).toEqual([2300,2500]);
   expect((await h.db.collection('quoteItems').where('quoteId','==',quote.id).get()).size).toBe(2);
   expect((await h.req('/quotes','POST',{...input,discountMinor:400})).status).toBe(409);
   expect((await h.req('/quotes/'+quote.id+'/send','POST',{})).status).toBe(400);
   const sent=await h.req('/quotes/'+quote.id+'/send','POST',{expectedVersion:1});expect(sent.status).toBe(200);expect(sent.body.data).toMatchObject({status:'SENT',version:2});
   expect((await h.req('/quotes/'+quote.id+'/accept','POST',{expectedVersion:1})).status).toBe(409);
   const accepted=await h.req('/quotes/'+quote.id+'/accept','POST',{expectedVersion:2});expect(accepted.status).toBe(200);expect(accepted.body.data).toMatchObject({status:'ACCEPTED',version:3});
   const replay=await h.req('/quotes','POST',input);expect(replay.body.data.quote).toMatchObject({id:quote.id,status:'ACCEPTED',version:3});
   expect((await h.db.collection('quotes').doc(quote.id).collection('versions').get()).size).toBe(3);
   expect((await h.db.collection('payments').where('tenantId','==',h.tenant).get()).size).toBe(0);
   expect((await h.db.collection('messages').where('tenantId','==',h.tenant).get()).size).toBe(0);
   expect((await h.db.collection('commercialWorkspaceAudit').where('entityId','==',quote.id).get()).size).toBe(3);
  }finally{await h.close();}
 },60000);
 it('keeps two companies and units independent, enforces current plan and role, and paginates without crossing a cursor scope',async()=>{
  const h=await harness();try{
   const product={type:'PRODUCT',name:'Produto',active:true,priceMinor:1000,idempotencyKey:'same-catalog-request'};
   const a=(await h.req('/catalog','POST',product)).body.data,b=(await h.req('/catalog','POST',product,h.foreign,h.other)).body.data;expect(a.id).not.toBe(b.id);
   const input={unitId:'main',customerId:h.customer,items:[{catalogItemId:a.id,quantity:1}],idempotencyKey:'same-quote-request'};
   const first=await h.req('/quotes','POST',input);expect(first.status).toBe(201);const quote=first.body.data.quote as Quote;
   const other=await h.req('/quotes','POST',{...input,customerId:h.otherCustomer,items:[{catalogItemId:b.id,quantity:1}]},h.foreign,h.other);expect(other.status).toBe(201);expect(other.body.data.quote.id).not.toBe(quote.id);
   const branch=await h.req('/quotes','POST',{...input,unitId:'branch'});expect(branch.status).toBe(201);expect(branch.body.data.quote.id).not.toBe(quote.id);
   expect((await h.req('/quotes/'+quote.id,'GET',undefined,h.foreign,h.other)).status).toBe(404);
   expect((await h.req('/quotes','POST',{...input,items:[{catalogItemId:b.id,quantity:1}],idempotencyKey:'wrong-company-01'})).status).toBe(404);
   expect((await h.req('/quotes','POST',{...input,idempotencyKey:'forbidden-role-01'},h.delivery)).status).toBe(403);
   const batch=h.db.batch();for(let i=0;i<26;i++){const id='page_'+h.tenant+'_'+String(i).padStart(2,'0');batch.create(h.db.collection('quotes').doc(id),{...quote,id});}await batch.commit();
   const page1=await h.req('/quotes?unitId=main&limit=25'),page2=await h.req('/quotes?unitId=main&limit=25&cursor='+encodeURIComponent(page1.body.data.nextCursor));
   expect(page1.body.data.items).toHaveLength(25);expect(page2.body.data.items).toHaveLength(2);expect(new Set([...page1.body.data.items,...page2.body.data.items].map(x=>x.id)).size).toBe(27);
   expect((await h.req('/quotes?unitId=branch&limit=25&cursor='+encodeURIComponent(page1.body.data.nextCursor))).status).toBe(400);
   expect((await h.req('/quotes?unitId=main&limit=25&cursor='+encodeURIComponent(page1.body.data.nextCursor),'GET',undefined,h.foreign,h.other)).status).toBe(400);
   expect((await h.req('/quotes?unitId=branch&limit=25')).body.data.items).toHaveLength(1);
   // BASIC includes QUOTE; suspension, rather than a plan downgrade, removes this authority.
   await h.db.collection('subscriptions').doc(h.tenant).update({status:'CANCELLED'});
   expect((await h.req('/quotes','POST',{...input,idempotencyKey:'blocked-by-plan-01'})).body.error?.code).toBe('COMMERCIAL_PLAN_FEATURE_REQUIRED');
   expect((await h.req('/quotes/'+quote.id+'/send','POST',{expectedVersion:1})).body.error?.code).toBe('COMMERCIAL_PLAN_FEATURE_REQUIRED');
   expect((await h.req('/quotes?unitId=main&limit=25')).status).toBe(200);
  }finally{await h.close();}
 },60000);
});
