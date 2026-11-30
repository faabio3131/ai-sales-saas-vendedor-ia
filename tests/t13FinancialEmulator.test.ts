import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreOrderPaymentOutboxRepository,FirestoreOrderFinancialEventConsumer} from '../src/orderPayments/outbox';
import {FirestoreOrderPaymentReconciliationRepository} from '../src/orderPayments/reconciliation';
import {FirestoreReconciliationRepository} from '../src/payments/reconciliation';
import type {OutboxRecord} from '../src/orderPayments/model';
import {FirestoreOrderPaymentRepository} from '../src/orderPayments/firestoreRepository';
import {FirestoreFinanceSourceRepository} from '../src/finance/firestoreRepository';
import {food,reserved,pending,confirmed,eventId,retailPsp,booking,at} from './t13FinanceIntegritySupport';
import {createHash} from 'node:crypto';
import {FirestorePaymentRepository} from '../src/payments/firestoreRepository';
import type {Payment} from '../src/payments/model';
import {FirestoreProviderIdentityLookup,providerIdentityKey} from '../src/payments/providerIdentity';
import {readTenantFinanceReconciliation} from '../src/finance/reconciliationInventory';
import {readBoundedPages,HorizontalReadBudget} from '../src/finance/horizontalReadBudget';
const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||
 process.env.NODE_ENV!=='test'))throw Error('UNSAFE_FINANCIAL_EMULATOR');
const db=()=>getFirestore(ensureFirebaseAdminApp());

describe.skipIf(!enabled)('T13 finance leases and outbox real Firestore CAS',()=>{
 it('stale delivery cannot mark new claim as DELIVERED; retry and idempotent ledger',async()=>{
  const id='outbox_'+randomUUID().replace(/-/g,'');
  const now=1763800000000;
  const row:OutboxRecord={id,tenantId:'tenant-a',unitId:'main',orderId:'o1',
   paymentId:id,paymentVersion:2,kind:'PAYMENT_CONFIRMED',status:'CONFIRMED',
   amountMinor:5000,method:'PIX',provider:'ASAAS',occurredAt:new Date(now).toISOString(),
   deliveryStatus:'PENDING',attemptCount:0,nextAttemptAt:now-1,leaseUntil:0,
   updatedAt:new Date(now).toISOString(),verificationSource:'PSP_GET'};
  const ref=db().collection('orderPaymentOutbox').doc(id);
  await ref.create(row);
  const outbox=new FirestoreOrderPaymentOutboxRepository();
  const first=(await outbox.claim(now,100)).find(x=>x.id===id);
  expect(first?.claimToken).toMatch(/^[a-f0-9-]{36}$/);
  // Another claimed read during first lease cannot duplicate the event.
  expect((await outbox.claim(now+1,100)).find(x=>x.id===id)).toBeUndefined();
  await outbox.retry(id,first!.claimToken!,now+2,'TEMPORARY_FAILURE',8);
  expect((await ref.get()).get('deliveryStatus')).toBe('PENDING');
  const retryAt=(await ref.get()).get('nextAttemptAt') as number;
  const second=(await outbox.claim(retryAt+1,100)).find(x=>x.id===id);
  expect(second).toBeDefined();
  await outbox.delivered(id,first!.claimToken!,retryAt+2);
  expect((await ref.get()).get('deliveryStatus')).toBe('PROCESSING');
  const sink=new FirestoreOrderFinancialEventConsumer();
  await sink.publish(second!);
  await sink.publish(second!);
  const saved=(await db().collection('commercialFinancialEvents').doc(id).get()).data();
  expect(saved).toMatchObject({tenantId:'tenant-a',paymentId:id,
   collectedMinor:5000,refundedMinor:0,settlementEvidenceKind:'PSP_GET'});
  await outbox.delivered(id,second!.claimToken!,retryAt+3);
  expect((await ref.get()).get('deliveryStatus')).toBe('DELIVERED');
 },60000);
 it('legacy and order payment reconciler prevent stale lease finalization',async()=>{
  const id='lease_'+randomUUID().replace(/-/g,'');
  const a=new FirestoreReconciliationRepository();
  const first=await a.claim(id,1);
  expect(typeof first).toBe('string');
  expect(await a.claim(id,119999)).toBe(false);
  const second=await a.claim(id,120002);
  expect(second).not.toBe(first);
  expect(await a.finish(id,120003,true,String(first))).toBe(false);
  expect(await a.finish(id,120004,true,String(second))).toBe(true);
  const b=new FirestoreOrderPaymentReconciliationRepository();
  const ofirst=await b.claim(id,1);
  expect(typeof ofirst).toBe('string');
  expect(await b.claim(id,119999)).toBe(false);
  const osecond=await b.claim(id,120002);
  expect(osecond).not.toBe(ofirst);
  expect(await b.finish(id,120003,true,'PSP_OK',String(ofirst))).toBe(false);
  expect(await b.finish(id,120004,true,'PSP_OK',String(osecond))).toBe(true);
 },60000);
});

describe.skipIf(!enabled)('T13.7 consistent finance source read',()=>{
 it('reads the actual reservation/settlement chain and fails closed if its tail is removed',async()=>{
  const tenantId='finance_'+randomUUID().replace(/-/g,''),unitId='main',o=food({tenantId,unitId});
  await db().collection('orders').doc(o.id).create(o);
  const repo=new FirestoreOrderPaymentRepository(),source=new FirestoreFinanceSourceRepository();
  const p1=reserved(o),p2=pending(p1),p3=confirmed(p2);
  await repo.reserve(p1);await repo.transition(p2,1,'PAYMENT_AWAITING_VERIFICATION');await repo.transition(p3,2,'PAYMENT_CONFIRMED');
  const data=await source.read(tenantId,unitId);
  expect(data.orders).toEqual([expect.objectContaining({id:o.id,paymentState:'CONFIRMED'})]);
  expect(data.events).toHaveLength(3);
  expect(await source.read(tenantId,'other')).toEqual({orders:[],events:[]});
  await db().collection('orderPaymentOutbox').doc(eventId(p3.id,3)).delete();
  await expect(source.read(tenantId,unitId)).rejects.toMatchObject({code:'FINANCE_PAYMENT_OUTBOX_INCOMPLETE'});
 },60000);
});

describe.skipIf(!enabled)('FH-02 global identity fencing on actual Firestore',()=>{
 const tenant=()=> 'fh02_'+randomUUID().replace(/-/g,'');
 const scopeKey=(t:string,u:string)=>createHash('sha256').update(JSON.stringify([t,u])).digest('hex');
 function legacy(t:string,pid:string,id='legacy'):Payment{return {id:id+'_'+t,tenantId:t,customerId:'customer',quoteId:'historical',
  provider:'ASAAS',providerPaymentId:pid,method:'PIX',status:'PENDING',amountMinor:5000,currency:'BRL',
  idempotencyKey:id,createdAt:at(1),updatedAt:at(1)};}
 it('serializes distinct canonical repositories and does not emit a second financial event',async()=>{
  const t=tenant(),o=food({tenantId:t,unitId:'branch'}),p=reserved(o),pid='shared-'+t;
  await db().collection('orders').doc(o.id).create(o);
  const orders=new FirestoreOrderPaymentRepository(),payments=new FirestorePaymentRepository(),lookup=new FirestoreProviderIdentityLookup();
  await orders.reserve(p);
  const next={...pending(p),providerPaymentId:pid},q=legacy(t,pid);
  const first=await Promise.allSettled([orders.transition(next,1,'PAYMENT_AWAITING_VERIFICATION'),payments.create(q)]);
  expect(first.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const failed=first.find(x=>x.status==='rejected');
  if(!failed||failed.status!=='rejected')throw Error('missing identity collision');
  expect(failed.reason).toMatchObject({code:'PAYMENT_GLOBAL_IDENTITY_CONFLICT'});
  const winner=await lookup.locate(t,'ASAAS',pid);
  expect(winner?.tenantId).toBe(t);
  const claim=(await db().collection('financialProviderIdentities').doc(providerIdentityKey(t,'ASAAS',pid)).get()).data();
  expect(claim?.owner).toEqual(winner);
  expect(JSON.stringify(claim)).not.toContain(pid);
  if(winner?.domain==='ORDER_PAYMENT'){
   expect((await orders.get(t,'branch',p.id))?.version).toBe(2);
   expect(await payments.findById(t,q.id)).toBeNull();
   await expect(payments.create(q)).rejects.toMatchObject({code:'PAYMENT_GLOBAL_IDENTITY_CONFLICT'});
  }else{
   expect(winner?.unitId).toBeNull();
   expect((await orders.get(t,'branch',p.id))?.version).toBe(1);
   await expect(orders.transition(next,1,'PAYMENT_AWAITING_VERIFICATION')).rejects.toMatchObject({code:'PAYMENT_GLOBAL_IDENTITY_CONFLICT'});
  }
  const foreign=legacy(tenant(),pid);
  await payments.create(foreign);
  expect(await lookup.locate(foreign.tenantId,'ASAAS',pid)).toMatchObject({sourceId:foreign.id,unitId:null});
 },60000);
 it('finds pre-index cross-unit retail/deposit/legacy collisions without rewriting any historical source',async()=>{
  const t=tenant(),pid='duplicate-'+t,userId='member_'+t,ctx={tenantId:t,userId,role:'OWNER',requestId:'fixture'};
  await db().collection('users').doc(userId).create({tenantId:t,authUserId:'principal-'+t,status:'ACTIVE',role:'OWNER'});
  const retail={...retailPsp()[3],tenantId:t,unitId:'main',payment:{...retailPsp()[3].payment,providerPaymentId:pid}},
    booked={...booking()[2],tenantId:t,unitId:'branch',deposit:{...booking()[2].deposit,providerPaymentId:pid}},
    p=legacy(t,pid);
  const r=db().collection('retailUnits').doc(scopeKey(t,'main')).collection('orders').doc(retail.id),
    b=db().collection('schedulingUnits').doc(scopeKey(t,'branch')).collection('bookings').doc(booked.id);
  await r.create(retail);await b.create(booked);await db().collection('payments').doc(p.id).create(p);
  const lookup=new FirestoreProviderIdentityLookup();
  await expect(lookup.locate(t,'ASAAS',pid)).rejects.toMatchObject({code:'PAYMENT_GLOBAL_IDENTITY_CONFLICT'});
  const report=await readTenantFinanceReconciliation(ctx);
  expect(report.counts).toMatchObject({sources:3,unattributed:1,collisions:1});
  expect(report.issues.filter(i=>i.code==='PROVIDER_IDENTITY_COLLISION')).toHaveLength(3);
  expect(report.sources.find(s=>s.owner.sourceId===p.id)?.owner.unitId).toBeNull();
  expect(JSON.stringify(report)).not.toContain(pid);
  expect((await readTenantFinanceReconciliation(ctx)).fingerprint).toBe(report.fingerprint);
  await expect(readTenantFinanceReconciliation({...ctx,role:'STAFF'})).rejects.toMatchObject({code:'FINANCE_ADMIN_ACCESS_DENIED'});
  await expect(readTenantFinanceReconciliation({...ctx,tenantId:tenant()})).rejects.toMatchObject({code:'FINANCE_ADMIN_ACCESS_DENIED'});
  expect((await r.get()).data()).toEqual(retail);expect((await b.get()).data()).toEqual(booked);
  expect((await db().collection('payments').doc(p.id).get()).data()).toEqual(p);
 },60000);
});

describe.skipIf(!enabled)('FH-04 real Firestore pagination and budget',()=>{
 it('walks collection-group cursors across units with repeated document IDs, detects overflow without writing',async()=>{
  const t='fh04_'+randomUUID().replace(/-/g,''),database=db(),batch=database.batch();
  for(let i=0;i<501;i++){
   const unit=i<250?'main':'branch',id='row_'+String(i%250).padStart(3,'0')+(i===500?'_end':'');
   const ref=database.collection('fh04PaginationUnits').doc(t+'_'+unit).collection('fh04PaginationRows').doc(id);
   // split the final write below to avoid the 500-mutation batch ceiling.
   if(i===500)await ref.create({tenantId:t,unitId:unit,id});else batch.create(ref,{tenantId:t,unitId:unit,id});
  }
  await batch.commit();
  const q=database.collectionGroup('fh04PaginationRows').where('tenantId','==',t);
  const read=async(max:number,documents=1000)=>database.runTransaction(async tx=>{
   const budget=new HorizontalReadBudget(documents,20,30000);
   const page=await readBoundedPages(tx,q,max,budget);
   return {paths:page.docs.map(d=>d.ref.path),usage:budget.usage()};
  },{readOnly:true});
  const result=await read(501);
  expect(result.paths).toHaveLength(501);expect(new Set(result.paths).size).toBe(501);
  expect(result.usage).toEqual({documents:501,requests:3});
  await expect(read(500)).rejects.toMatchObject({code:'FINANCE_SOURCE_LIMIT_EXCEEDED'});
  await expect(read(501,500)).rejects.toMatchObject({code:'FINANCE_SOURCE_LIMIT_EXCEEDED'});
  expect(await read(501)).toEqual(result);
 },60000);
});
