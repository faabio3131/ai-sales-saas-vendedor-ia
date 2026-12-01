import {afterAll,beforeAll,describe,it,expect} from 'vitest';
import {deleteApp,initializeApp,type FirebaseApp} from 'firebase/app';
import {connectFirestoreEmulator,doc,getDoc,getFirestore,setDoc,terminate,type Firestore} from 'firebase/firestore/lite';
import {COMMAND_LICENSE_COLLECTIONS} from '../src/commandLicense/model';
const enabled=process.env.T13_FIRESTORE_RULES_EMULATOR==='true';
if(enabled&&(
 process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8090'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t13'||
 process.env.NODE_ENV!=='test'))throw Error('T13_RULES_EMULATOR_WRONG_TARGET');
const base='http://127.0.0.1:8090/v1/projects/demo-atendevende-t13/databases/(default)/documents';
const licenseCollections=['subscriptions',...Object.values(COMMAND_LICENSE_COLLECTIONS)];
describe.skipIf(!enabled)('T13 deployed-candidate Firestore client rules security',()=>{
 for(const collection of ['payments','merchantPaymentConnections','paymentWebhookEvents',
  'governanceToolReceipts','governanceApprovals','salesFiscalHandoffs',
  'fiscalPaymentEvents','multisectorFiscalIntents','orderPaymentOutbox',
  'verifiedWebhookDeliveries','governanceRecoveryCursors','merchantEvolutionConnections',
  'evolutionPhoneReservations','evolutionInboundInbox','evolutionContactPreferences','evolutionAttendanceOutbox',
  'conversationOperatorOutbox','conversationSendFences','conversationMediaAssets','activityAudit',
  'revenueExpansionPaymentClaims','revenueExpansionAudit','quoteCreationRequests','commercialWorkspaceAudit','commandReadNonces',...licenseCollections]){
  it('denies anonymous direct read/write: '+collection,async()=>{
   const url=base+'/'+collection+'/crossTenantRestricted';
   const read=await fetch(url);
   expect(read.status).toBe(403);
   const write=await fetch(base+'/'+collection+'?documentId=crossTenantRestricted',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({fields:{tenantId:{stringValue:'other-tenant'}}}),
   });
   expect(write.status).toBe(403);
  },20000);
 }
 let client:Firestore,app:FirebaseApp;
 beforeAll(()=>{
  app=initializeApp({projectId:'demo-atendevende-t13'},'c04-unprivileged-client');
  client=getFirestore(app);
  connectFirestoreEmulator(client,'127.0.0.1',8090,{mockUserToken:{sub:'c04-unprivileged'}});
 });
 afterAll(async()=>{if(client)await terminate(client);if(app)await deleteApp(app);});
 for(const collection of licenseCollections){
  it('denies authenticated Firebase client read/write without administrative authority: '+collection,async()=>{
   const ref=doc(client,collection,'crossTenantRestricted');
   await expect(getDoc(ref)).rejects.toMatchObject({code:'permission-denied'});
   await expect(setDoc(ref,{tenantId:'other-tenant'})).rejects.toMatchObject({code:'permission-denied'});
  },20000);
 }
});
