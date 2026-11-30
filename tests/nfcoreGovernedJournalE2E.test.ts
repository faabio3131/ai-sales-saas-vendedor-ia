import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {initializeApp,deleteApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {describe,it,expect} from 'vitest';
import {NFCoreBridge} from '../src/fiscal/nfcoreBridge';
import {GOVERNANCE_CONTRACT,governedRef,governedSource} from '../src/fiscal/nfcoreGovernanceContract';
import {FirestoreNFCoreJournal,NFCoreGovernedSalePreparationService,type FiscalSourceSelector} from '../src/fiscal/nfcoreJournal';
import {governedFoodFixture} from './nfcoreGovernedJournalSupport';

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
});
