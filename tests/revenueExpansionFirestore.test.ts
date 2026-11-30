import {describe,it,expect} from 'vitest';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {createRevenueExpansionRouter} from '../src/revenueExpansion/routes';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {FirestoreTenantMembershipRepository} from '../src/tenancy/firebaseMembershipRepository';
import {errorHandler} from '../src/api/middleware/errorHandler';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('Unsafe emulator configuration');
async function setup(){
 const db=getFirestore(ensureFirebaseAdminApp()),t='exp_'+randomUUID(),other='exp_'+randomUUID(),owner='owner_'+randomUUID(),staff='staff_'+randomUUID(),foreign='foreign_'+randomUUID(),member=db.collection('users').doc('member_'+randomUUID());
 await member.create({tenantId:t,authUserId:owner,status:'ACTIVE',role:'OWNER'});
 await db.collection('users').doc('member_'+randomUUID()).create({tenantId:t,authUserId:staff,status:'ACTIVE',role:'STAFF'});
 await db.collection('users').doc('member_'+randomUUID()).create({tenantId:other,authUserId:foreign,status:'ACTIVE',role:'OWNER'});
 const at=new Date().toISOString(),customerId='customer_'+randomUUID(),catalogItemId='catalog_'+randomUUID(),opportunityId='opportunity_'+randomUUID();
 await db.collection('customers').doc(customerId).create({id:customerId,tenantId:t,name:'Cliente expansão',status:'ACTIVE',externalIdentities:[],createdAt:at,updatedAt:at});
 await db.collection('catalogItems').doc(catalogItemId).create({id:catalogItemId,tenantId:t,type:'PRODUCT',name:'Produto complementar',priceMinor:2500,currency:'BRL',active:true,createdAt:at,updatedAt:at});
 await db.collection('opportunities').doc(opportunityId).create({id:opportunityId,tenantId:t,customerId,stage:'QUALIFICADO',currency:'BRL',createdAt:at,updatedAt:at});
 const subscription=db.collection('subscriptions').doc(t);await subscription.set({id:'sub_'+t,tenantId:t,planCode:'PRO',status:'ACTIVE',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:at,updatedAt:at});
 const sessions=new SessionService(randomUUID()+randomUUID()),app=express();app.use(express.json());app.use('/api/revenue-expansion',createAuthenticationMiddleware(sessions),createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository()),createRevenueExpansionRouter());app.use(errorHandler);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const req=async(path='',method='GET',body?:unknown,user=owner,tenant=t)=>{const response=await fetch(origin+'/api/revenue-expansion'+path,{method,headers:{'x-tenant-id':tenant,...(user?{cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:user})}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,body:await response.json() as {data:any;error?:{code:string}}};};
 const suggest=(idempotencyKey:string)=>({customerId,catalogItemId,opportunityId,type:'CROSS_SELL',reason:'Cliente pediu complemento',idempotencyKey});
 return {db,t,other,owner,staff,foreign,member,subscription,at,customerId,catalogItemId,opportunityId,req,suggest,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
describe.skipIf(!enabled)('Revenue expansion authenticated atomic Firestore journeys',()=>{
 it('checks role, entitlement, references, idempotence and the exact catalog snapshot before approval',async()=>{
  const h=await setup();try{
   expect((await h.req('','GET',undefined,'')).status).toBe(401);expect((await h.req('','GET',undefined,h.staff)).status).toBe(403);
   expect((await h.req('','POST',{...h.suggest('suggest-0001'),role:'OWNER'})).status).toBe(400);
   await h.subscription.update({planCode:'BASIC'});expect((await h.req('','POST',h.suggest('suggest-0001'))).body.error?.code).toBe('EXPANSION_ENTITLEMENT_DENIED');await h.subscription.update({planCode:'PRO'});
   expect((await h.req('','POST',{...h.suggest('suggest-0001'),customerId:'foreign'})).status).toBe(404);
   expect((await h.req('','POST',{...h.suggest('suggest-0001'),opportunityId:'foreign'})).status).toBe(404);
   const rows=await Promise.all(Array.from({length:6},()=>h.req('','POST',h.suggest('suggest-0001'))));expect(rows.every(x=>x.status===201)).toBe(true);expect(new Set(rows.map(x=>x.body.data.id)).size).toBe(1);const x=rows[0].body.data;
   expect(x).toMatchObject({status:'APPROVAL_REQUIRED',requiresHumanApproval:true,suggestedAmountMinor:2500});
   expect((await h.req('','POST',{...h.suggest('suggest-0001'),reason:'Outra sugestão'})).status).toBe(409);
   expect((await h.req('/'+x.id+'/approve','POST',{})).status).toBe(400);
   expect((await h.req('/'+x.id+'/approve','POST',{expectedUpdatedAt:x.updatedAt},h.foreign,h.other)).status).toBe(404);
   await h.db.collection('catalogItems').doc(h.catalogItemId).update({priceMinor:3000});
   expect((await h.req('/'+x.id+'/approve','POST',{expectedUpdatedAt:x.updatedAt})).body.error?.code).toBe('EXPANSION_CATALOG_STALE');
   await h.db.collection('catalogItems').doc(h.catalogItemId).update({priceMinor:2500});
   const approved=await h.req('/'+x.id+'/approve','POST',{expectedUpdatedAt:x.updatedAt});expect(approved.status).toBe(200);expect(approved.body.data.status).toBe('APPROVED');
   expect((await h.req('/'+x.id+'/approve','POST',{expectedUpdatedAt:x.updatedAt})).status).toBe(409);
   await h.member.update({status:'INACTIVE'});expect((await h.req('')).status).toBe(403);
  }finally{await h.close();}
 },60000);
 it('attributes one confirmed payment to at most one expansion under contention and never creates payment evidence',async()=>{
  const h=await setup();try{
   const suggestions=await Promise.all([h.req('','POST',h.suggest('suggest-alpha')),h.req('','POST',{...h.suggest('suggest-bravo'),type:'UPSELL'})]);
   const approved=await Promise.all(suggestions.map(x=>h.req('/'+x.body.data.id+'/approve','POST',{expectedUpdatedAt:x.body.data.updatedAt})));expect(approved.every(x=>x.status===200)).toBe(true);
   const paymentId='payment_'+randomUUID(),payment=h.db.collection('payments').doc(paymentId);
   await payment.create({id:paymentId,tenantId:h.t,customerId:h.customerId,quoteId:'fixture-quote',provider:'SYNTHETIC',method:'PIX',status:'PENDING',amountMinor:2500,currency:'BRL',idempotencyKey:'fixture-payment',createdAt:h.at,updatedAt:h.at});
   const a=approved[0].body.data,b=approved[1].body.data;
   expect((await h.req('/'+a.id+'/attribute','POST',{paymentId,expectedUpdatedAt:a.updatedAt})).body.error?.code).toBe('PAYMENT_NOT_CONFIRMED');
   await payment.update({status:'CONFIRMED',confirmedAt:h.at,customerId:'foreign'});expect((await h.req('/'+a.id+'/attribute','POST',{paymentId,expectedUpdatedAt:a.updatedAt})).status).toBe(404);await payment.update({customerId:h.customerId});
   const results=await Promise.all([h.req('/'+a.id+'/attribute','POST',{paymentId,expectedUpdatedAt:a.updatedAt}),h.req('/'+b.id+'/attribute','POST',{paymentId,expectedUpdatedAt:b.updatedAt})]);expect(results.map(x=>x.status).sort()).toEqual([200,409]);
   const winner=results.find(x=>x.status===200)!.body.data;expect(winner).toMatchObject({status:'ATTRIBUTED',attributedPaymentId:paymentId,attributedRevenueMinor:2500});
   const repeated=await h.req('/'+winner.id+'/attribute','POST',{paymentId,expectedUpdatedAt:a.updatedAt});expect(repeated.status).toBe(200);expect(repeated.body.data).toEqual(winner);
   const loser=winner.id===a.id?b:a,secondPaymentId='payment_'+randomUUID();
   await h.db.collection('payments').doc(secondPaymentId).create({...((await payment.get()).data()!),id:secondPaymentId,idempotencyKey:'fixture-payment-second'});
   const auditBefore=(await h.db.collection('revenueExpansionAudit').where('tenantId','==',h.t).get()).size;
   await h.subscription.update({status:'CANCELLED'});
   const historicalAttribution=await h.req('/'+winner.id+'/attribute','POST',{paymentId,expectedUpdatedAt:winner.updatedAt});expect(historicalAttribution.status).toBe(200);expect(historicalAttribution.body.data).toEqual(winner);
   const historicalApproval=await h.req('/'+loser.id+'/approve','POST',{expectedUpdatedAt:loser.updatedAt});expect(historicalApproval.status).toBe(200);expect(historicalApproval.body.data).toEqual(loser);
   const newAttribution=await h.req('/'+loser.id+'/attribute','POST',{paymentId:secondPaymentId,expectedUpdatedAt:loser.updatedAt});expect(newAttribution.status).toBe(403);expect(newAttribution.body.error?.code).toBe('SUBSCRIPTION_INACTIVE');
   expect((await h.db.collection('revenueExpansionAudit').where('tenantId','==',h.t).get()).size).toBe(auditBefore);
   expect((await h.db.collection('revenueExpansions').doc(loser.id).get()).data()).toEqual(loser);
   expect((await h.db.collection('revenueExpansionPaymentClaims').where('tenantId','==',h.t).get()).size).toBe(1);
   expect((await h.db.collection('revenueExpansions').where('tenantId','==',h.t).where('attributedPaymentId','==',paymentId).get()).size).toBe(1);
   expect((await h.db.collection('fiscalPaymentEvents').where('tenantId','==',h.t).get()).size).toBe(0);
   expect((await payment.get()).get('status')).toBe('CONFIRMED');
  }finally{await h.close();}
 },60000);
});
