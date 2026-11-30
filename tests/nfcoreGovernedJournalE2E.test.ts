import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import express from 'express';
import {initializeApp,deleteApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {describe,it,expect} from 'vitest';
import {NFCoreBridge} from '../src/fiscal/nfcoreBridge';
import {GOVERNANCE_CONTRACT,governedRef,governedSource} from '../src/fiscal/nfcoreGovernanceContract';
import {FirestoreNFCoreJournal,NFCoreGovernedSalePreparationService,type FiscalSourceSelector} from '../src/fiscal/nfcoreJournal';
import {governedFoodFixture} from './nfcoreGovernedJournalSupport';
import {createFiscalWorkspaceRouter} from '../src/fiscal/nfcoreWorkspaceRoutes';
import {FiscalWorkspaceService} from '../src/fiscal/nfcoreWorkspace';
import {fiscalWorkspaceScope} from '../src/fiscal/nfcoreWorkspaceRuntime';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {FirestoreTenantMembershipRepository} from '../src/tenancy/firebaseMembershipRepository';
import {errorHandler} from '../src/api/middleware/errorHandler';

const path=process.env.NFCORE_GOVERNED_JOURNAL_FIXTURE_FILE;
describe.skipIf(!path)('actual commercial Firestore journal to real NFCore runtime',()=>{
 it('binds persisted commercial source, consumes human-approved review, and persists an exact prepared ACK',async()=>{
  if(process.env.NODE_ENV!=='test'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
   process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.GOOGLE_APPLICATION_CREDENTIALS)
   throw Error('SYNTHETIC_FIRESTORE_ONLY');
  const f=JSON.parse(readFileSync(path!,'utf8'));
  expect(f.synthetic).toBe(true);
  const target=new URL(f.base_url);
  expect(target.hostname).toBe('127.0.0.1');expect(target.protocol).toBe('http:');
  const {order,payment,snapshot,source}=governedFoodFixture();
  expect(governedSource(f.request.source)).toEqual(source);
  const ref=governedRef(f.request.review);
  const scope={tenantId:source.tenant_id,unitId:source.unit_id};
  const app=initializeApp({projectId:'demo-atendevende-t10'},'governed-e2e-'+randomUUID());
  const db=getFirestore(app);
  try{
   await db.collection('orders').doc(order.id).create(order);
   await db.collection('orderPayments').doc(payment.id).create(payment);
   const selector:FiscalSourceSelector={...scope,domain:'FOOD_ORDER',recordId:payment.id};
   const journal=new FirestoreNFCoreJournal(db);
   expect(await journal.capture(selector)).toEqual(snapshot);
   const bridge=new NFCoreBridge({origin:f.base_url,scope,credentialId:f.headers['X-FM-Workload-Credential-Id'],
    secret:f.headers.Authorization.slice(7),governedSalesEnabled:true});
   const service=new NFCoreGovernedSalePreparationService(journal,bridge);
   const selection={sourceSnapshotId:snapshot.id,sourceFingerprint:snapshot.sourceFingerprint,documentKind:'nfce',approvedReview:ref};
   const result=await service.prepare(selector,selection);
   expect(result).toMatchObject({phase:'PREPARED',automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,
    sourceSnapshotId:snapshot.id,sourceFingerprint:snapshot.sourceFingerprint,
    receipt:{review:ref,source,status:'ready_to_transmit',transmitted:false,replay:false}});
   expect((await db.collection('nfcoreSalePreparations').doc(result.id).get()).data()).toEqual(result);
   expect(await service.prepare(selector,selection)).toEqual(result);
   await expect(service.prepare(selector,{...selection,sourceFingerprint:'c'.repeat(64)})).rejects.toMatchObject({code:'NFCORE_SALE_REVIEW_BINDING_INVALID'});
   expect((await db.collection('orders').doc(order.id).get()).data()).toEqual(order);
   expect((await db.collection('orderPayments').doc(payment.id).get()).data()).toEqual(payment);

   // A second actual commercial snapshot can propose a review, but a draft
   // cannot be used as a human-approved pin. No issuance capability is granted.
   const draftSource=governedFoodFixture('governed-journal-draft');
   const draft=await bridge.proposeGovernedRecord(scope,{
    contract_version:GOVERNANCE_CONTRACT,kind:'review',external_id:draftSource.source.snapshot_id,
    expected_version:0,action:'propose',evidence:null,expires_at:new Date(Date.now()+3600000).toISOString(),
    data:{source:draftSource.source,document_kind:'nfce',issued_at:new Date(Date.now()-1000).toISOString(),
     jurisdiction:{state_code:'MG',municipality_ibge_code:'3106200'},policy_sha256:f.policy_sha256,
     recipient_ref:governedRef(f.recipient),lines:[{ref:governedRef(f.product),quantity:'2',unit_price:'5.00',discount:'0.00',freight:'0.00',other:'0.00'}],
     payments:[{method:'pix',amount:'10.00'}],change_amount:'0.00'}
   },randomUUID());
   expect(draft.state).toBe('draft');
   await expect(bridge.prepareGovernedSale(scope,{documentKind:'nfce',request:{contract_version:GOVERNANCE_CONTRACT,
    source:draftSource.source,review:{external_id:draft.external_id,version:draft.version,pin:draft.pin}}},randomUUID())).rejects.toMatchObject({code:'NFCORE_GOVERNED_REVIEW_UNAVAILABLE'});
  }finally{await db.terminate();await deleteApp(app);}
 },60000);

 it('HTTP admin workspace proposes source-bound review; only separate NFCore human approval unlocks preparation',async()=>{
  if(process.env.NODE_ENV!=='test'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
   process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.GOOGLE_APPLICATION_CREDENTIALS)
   throw Error('SYNTHETIC_FIRESTORE_ONLY');
  const f=JSON.parse(readFileSync(path!,'utf8'));
  expect(f.synthetic).toBe(true);
  const target=new URL(f.base_url);expect(target.hostname).toBe('127.0.0.1');expect(target.protocol).toBe('http:');
  const scope={tenantId:'commercial-tenant',unitId:'commercial-unit'};
  const {order,payment}=governedFoodFixture('governed-ui-journal');
  const date=new Date(f.issued_at).toISOString();
  order.createdAt=date;order.updatedAt=date;
  if(order.customerConfirmation)order.customerConfirmation.at=date;
  payment.createdAt=date;payment.updatedAt=date;payment.confirmedAt=date;
  const app=initializeApp({projectId:'demo-atendevende-t10'},'governed-ui-'+randomUUID());
  const db=getFirestore(app);
  const authId='governed-ui-owner-'+randomUUID(),operatorId='governed-ui-operator-'+randomUUID(),member='governed-ui-member-'+randomUUID();
  const sessions=new SessionService(randomUUID()+randomUUID());
  const session=(id:string)=>SESSION_COOKIE_NAME+'='+encodeURIComponent(sessions.create({authUserId:id}));
  const bridge=new NFCoreBridge({origin:f.base_url,scope,credentialId:f.headers['X-FM-Workload-Credential-Id'],
   secret:f.headers.Authorization.slice(7),governedSalesEnabled:true});
  const journal=new FirestoreNFCoreJournal(db),service=new FiscalWorkspaceService(scope,journal,bridge,new NFCoreGovernedSalePreparationService(journal,bridge));
  const env={NFCORE_GOVERNED_UI_ENABLED:'true',NFCORE_SALES_GOVERNANCE_ENABLED:'true',
   NFCORE_BRIDGE_TENANT_ID:scope.tenantId,NFCORE_BRIDGE_UNIT_ID:scope.unitId};
  const api=express();api.use(express.json({limit:'256kb'}));
  api.use('/api/fiscal-governance',createAuthenticationMiddleware(sessions),
   createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository()),
   createFiscalWorkspaceRouter({scope:ctx=>fiscalWorkspaceScope(ctx,env),runtime:()=>service}));
  api.use(errorHandler);
  const server=api.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/fiscal-governance';
  async function call(action:string,body?:unknown,user=authId,tenant=scope.tenantId,unit=scope.unitId){
   const response=await fetch(origin+(action==='status'?'/status':'/units/'+unit+'/'+action),{
    method:body===undefined?'GET':'POST',headers:{cookie:session(user),'x-tenant-id':tenant,'content-type':'application/json','Idempotency-Key':randomUUID()},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:response.status,payload:await response.json()};
  }
  async function ok(action:string,body?:unknown){
   const res=await call(action,body);expect(res.status).toBe(200);
   expect(res.payload.ok).toBe(true);
   return action==='status'?res.payload.data:res.payload.data.result;
  }
  async function humanDecision(draft:any,action:'approve'|'revoke',expiry:string){
   // Independent synthetic NFCore accountant. These credentials are NOT used
   // by the commercial API and never supplied to its service or browser.
   const response=await fetch(f.base_url+'/v1/portal/fiscal-registry/change',{method:'POST',
    headers:{...f.reviewer_test,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
    body:JSON.stringify({unit_id:'unit',binding_id:'sales-bridge-binding',request:{
     contract_version:GOVERNANCE_CONTRACT,kind:draft.kind,external_id:draft.external_id,expected_version:draft.version,
     action,data:null,evidence:'synthetic-ui-review',expires_at:expiry}})});
   expect(response.status).toBe(200);return await response.json();
  }
  const ref=(v:any)=>governedRef({external_id:v.external_id,version:v.version,pin:v.pin});
  try{
   await db.collection('users').doc(member).create({authUserId:authId,tenantId:scope.tenantId,role:'OWNER',status:'ACTIVE'});
   await db.collection('users').doc('operator-'+randomUUID()).create({authUserId:operatorId,tenantId:scope.tenantId,role:'OPERATOR',status:'ACTIVE'});
   await db.collection('orders').doc(order.id).create(order);
   await db.collection('orderPayments').doc(payment.id).create(payment);
   expect(await ok('status')).toMatchObject({...scope,enabled:true,automaticIssuanceAuthorized:false});
   expect((await call('status',undefined,operatorId)).status).toBe(403);
   expect((await call('status',undefined,authId,'foreign')).status).toBe(403);
   expect((await call('query',{kind:'product',externalId:'fixture-product'},authId,scope.tenantId,'foreign')).status).toBe(403);
   const expiry=new Date(Date.now()+3600000).toISOString();
   const catalog=await ok('catalog-proposal',{kind:'product',externalId:'ui-catalog-'+randomUUID(),
    expectedVersion:0,expiresAt:expiry,data:{product_id:'p1',profile_version:1}});
   expect(catalog.state).toBe('draft');
   const audits=await db.collection('nfcoreGovernedCatalogReceipts').where('tenantId','==',scope.tenantId).get();
   const audit=audits.docs.map(d=>d.data()).find(d=>d.externalId===catalog.external_id);
   expect(audit).toMatchObject({actorId:member,kind:'product',pin:catalog.pin,version:1,automaticIssuanceAuthorized:false});
   expect(audit).not.toHaveProperty('data');
   expect((await call('catalog-proposal',{kind:'product',externalId:catalog.external_id,expectedVersion:1,expiresAt:expiry,
    data:{product_id:'p1',profile_version:1},action:'approve'})).status).toBe(400);
   const product=await humanDecision(catalog,'approve',expiry);
   expect(product.state).toBe('approved');
   const queried=await ok('query',{kind:'product',externalId:catalog.external_id});expect(queried.state).toBe('approved');
   const selector={domain:'FOOD_ORDER',recordId:payment.id};
   const captured=await ok('source',selector);
   expect(captured.snapshot).toMatchObject({...scope,amountMinor:1000,settlement:'PSP_VERIFIED'});
   expect(captured.facts.lines).toMatchObject([{sourceItemId:'item-fixture',quantity:2,unitPriceMinor:500,totalMinor:1000}]);
   const policy=await ok('query',{kind:'policy',externalId:'nfce'});expect(policy.policy_sha256).toBe(f.policy_sha256);
   const review={sourceSnapshotId:captured.snapshot.id,sourceFingerprint:captured.snapshot.sourceFingerprint,documentKind:'nfce',
    stateCode:'MG',municipalityIbgeCode:'3106200',policySha256:policy.policy_sha256,recipientRef:governedRef(f.recipient),
    lineMappings:[{sourceItemId:'item-fixture',ref:ref(product),discountMinor:0,freightMinor:0}],expectedVersion:0,issuedAt:date,expiresAt:expiry};
   expect((await call('review-proposal',{selector,review:{...review,sourceFingerprint:'c'.repeat(64)}})).status).toBe(409);
   expect((await call('review-proposal',{selector,review:{...review,lineMappings:[{...review.lineMappings[0],discountMinor:1}]}})).status).toBe(409);
   const draft=await ok('review-proposal',{selector,review});expect(draft.state).toBe('draft');
   expect(await ok('review-proposal',{selector,review})).toEqual(draft);
   const prepare={selector,sourceSnapshotId:captured.snapshot.id,sourceFingerprint:captured.snapshot.sourceFingerprint,approvedReview:ref(draft)};
   expect((await call('prepare',prepare)).status).toBe(409);
   const approved=await humanDecision(draft,'approve',expiry);expect(approved.state).toBe('approved');
   expect((await ok('query',{kind:'review',externalId:captured.snapshot.id})).state).toBe('approved');
   expect((await call('prepare',{...prepare,approvedReview:{...ref(approved),pin:'0'.repeat(64)}})).status).toBe(409);
   const material={...prepare,approvedReview:ref(approved)};
   const result=await ok('prepare',material);
   expect(result).toMatchObject({phase:'PREPARED',status:'ready_to_transmit',transmitted:false,automaticIssuanceAuthorized:false,documentKind:'nfce'});
   expect(await ok('prepare',material)).toEqual(result);
   expect((await db.collection('orders').doc(order.id).get()).data()).toEqual(order);
   expect((await db.collection('orderPayments').doc(payment.id).get()).data()).toEqual(payment);
   await humanDecision(approved,'revoke',expiry);
   expect((await call('prepare',material)).status).toBe(409);
   await db.collection('users').doc(member).update({status:'INACTIVE'});
   expect((await call('status')).status).toBe(403);
  }finally{
   await new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();});
   await db.terminate();await deleteApp(app);
  }
 },60000);
});
