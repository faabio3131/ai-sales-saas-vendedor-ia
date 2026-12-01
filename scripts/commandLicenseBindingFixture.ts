/** Explicit local-only administrative binding CAS. No production mode. */
import {getFirestore} from 'firebase-admin/firestore';
import {deleteApp} from 'firebase-admin/app';
import {readPrivateControlFile} from '../src/infrastructure/privateControlFile';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreCommandLicenseStore} from '../src/commandLicense/firestoreStore';
import type {CommandLicenseBindingInput} from '../src/commandLicense/model';

const fail=():never=>{throw new Error('COMMAND_LICENSE_BINDING_FIXTURE_UNSAFE');};
if(process.env.NODE_ENV!=='test'||process.env.T10_FIRESTORE_EMULATOR!=='true'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.GOOGLE_CLOUD_KEYFILE_JSON||process.env.GCLOUD_KEYFILE_PATH)fail();
const args=process.argv.slice(2);
if(args.length!==4||!['--file','--revoke'].includes(args[0])||args[2]!=='--expected-generation'||!/^(0|[1-9][0-9]*)$/.test(args[3]))fail();
const generation=Number(args[3]);if(!Number.isSafeInteger(generation))fail();
const app=ensureFirebaseAdminApp(),db=getFirestore(app);
try{
 const store=new FirestoreCommandLicenseStore(()=>db);
 const binding=args[0]==='--revoke'?await store.revokeBinding(args[1],generation,'c04_fixture_operator'):
  await store.provisionBinding(JSON.parse(readPrivateControlFile(args[1],2,16_384,fail)) as CommandLicenseBindingInput,generation,'c04_fixture_operator');
 console.log(JSON.stringify({tenantId:binding.scope.local_tenant_id,generation:binding.scope.binding_generation,enabled:binding.enabled}));
}finally{await db.terminate();await deleteApp(app);}
