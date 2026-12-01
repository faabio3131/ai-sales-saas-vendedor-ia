import {afterAll,beforeAll,describe,it,expect} from 'vitest';
import {initializeApp,deleteApp,type FirebaseApp} from 'firebase/app';
import {connectFirestoreEmulator,getFirestore,doc,getDoc,setDoc,updateDoc,deleteDoc,type Firestore} from 'firebase/firestore/lite';
const enabled=process.env.T13_FIRESTORE_RULES_EMULATOR==='true';
if(enabled&&(
 process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8090'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t13'||
 process.env.NODE_ENV!=='test'))throw Error('T13_RULES_EMULATOR_WRONG_TARGET');
const base='http://127.0.0.1:8090/v1/projects/demo-atendevende-t13/databases/(default)/documents';
describe.skipIf(!enabled)('T13 deployed-candidate Firestore client rules security',()=>{
 for(const collection of ['payments','merchantPaymentConnections','paymentWebhookEvents',
  'governanceToolReceipts','governanceApprovals','salesFiscalHandoffs',
  'fiscalPaymentEvents','multisectorFiscalIntents','orderPaymentOutbox',
  'verifiedWebhookDeliveries','governanceRecoveryCursors','merchantEvolutionConnections',
  'evolutionPhoneReservations','evolutionInboundInbox','evolutionContactPreferences','evolutionAttendanceOutbox',
  'conversationOperatorOutbox','conversationSendFences','conversationMediaAssets','activityAudit',
  'revenueExpansionPaymentClaims','revenueExpansionAudit','quoteCreationRequests','commercialWorkspaceAudit','commandReadNonces',
  'subscriptions','commandLicenseBindings','commandLicenseBindingAudit','commandLicenseAdoptions','commandLicenseInbox','commandLicenseState','commandLicenseAudit','commandLicenseNonces']){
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
});

describe.skipIf(!enabled)('C04 candidate rules deny authenticated ordinary Firebase clients',()=>{
 let app:FirebaseApp,database:Firestore;
 beforeAll(()=>{
  app=initializeApp({projectId:'demo-atendevende-t13',apiKey:'synthetic-emulator-only'},'c04-rules-ordinary-client');
  database=getFirestore(app);
  // Public client SDK emulator authentication, never Admin SDK/owner bypass.
  // Even a SaaS "owner" custom claim does not grant access to server-only data.
  connectFirestoreEmulator(database,'127.0.0.1',8090,{mockUserToken:{
   sub:'c04-ordinary-client',user_id:'c04-ordinary-client',role:'owner',tenantId:'own-tenant',
  }});
 });
 afterAll(async()=>{if(app)await deleteApp(app);});
 for(const collection of ['subscriptions','commandLicenseBindings','commandLicenseBindingAudit','commandLicenseAdoptions','commandLicenseInbox',
  'commandLicenseState','commandLicenseAudit','commandLicenseNonces']){
  it('denies authenticated read, create, update and delete: '+collection,async()=>{
   const reference=doc(database,collection,'crossTenantRestricted');
   await expect(getDoc(reference)).rejects.toMatchObject({code:'permission-denied'});
   await expect(setDoc(reference,{tenantId:'other-tenant',status:'ACTIVE'})).rejects.toMatchObject({code:'permission-denied'});
   await expect(updateDoc(reference,{status:'ACTIVE'})).rejects.toMatchObject({code:'permission-denied'});
   await expect(deleteDoc(reference)).rejects.toMatchObject({code:'permission-denied'});
  },20000);
 }
});
