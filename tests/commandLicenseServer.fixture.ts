/** Isolated HTTPS/Firestore consumer for the native C04 cross-repository gate.
 * Administrative fixture control exists only on the parent process IPC channel. */
import express from 'express';
import {createServer} from 'node:https';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {getFirestore} from 'firebase-admin/firestore';
import {deleteApp} from 'firebase-admin/app';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {isAtendeLicenseId} from '../src/commandLicense/contract';
import {COMMAND_LICENSE_KEYS_SCHEMA,type CommandLicenseKeyConfig} from '../src/commandLicense/config';
import {FirestoreCommandLicenseStore} from '../src/commandLicense/firestoreStore';
import {COMMAND_LICENSE_COLLECTIONS,type CommandLicenseBindingInput} from '../src/commandLicense/model';
import {COMMAND_LICENSE_BASE_PATH,createCommandLicenseRouter} from '../src/commandLicense/router';

function fail():never{throw new Error('Unsafe native license cross-runtime fixture configuration.');}
if(process.env.NODE_ENV!=='test'||process.env.T10_FIRESTORE_EMULATOR!=='true'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.GOOGLE_CLOUD_KEYFILE_JSON||
 process.env.GCLOUD_KEYFILE_PATH||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||!process.send)fail();
const work=process.env.ATENDE_LICENSE_CROSS_WORKDIR;
if(!work||resolve(work)!==work||realpathSync(work)!==work||(lstatSync(work).mode&0o777)!==0o700||lstatSync(work).uid!==process.getuid?.())fail();
function privatePath(path:unknown):string {
 if(typeof path!=='string'||resolve(path)!==path||relative(work!,path).startsWith('..')||realpathSync(path)!==path)fail();
 const info=lstatSync(path);
 if(!info.isFile()||info.nlink!==1||(info.mode&0o777)!==0o600||info.uid!==process.getuid?.()||info.size>65_536)fail();
 return path;
}
const manifest=JSON.parse(readFileSync(privatePath(process.env.ATENDE_LICENSE_CROSS_MANIFEST),'utf8')) as {
 schema_version:string;keys:CommandLicenseKeyConfig[];writeBindings:CommandLicenseBindingInput[];tenants:string[];
};
if(manifest.schema_version!=='atendevendeia.command.license.cross-fixture.v1'||!Array.isArray(manifest.tenants)||manifest.tenants.length<1||manifest.tenants.length>32||
 !manifest.tenants.every(isAtendeLicenseId)||new Set(manifest.tenants).size!==manifest.tenants.length||
 !Array.isArray(manifest.keys)||manifest.keys.length<1||manifest.keys.length>16||!Array.isArray(manifest.writeBindings)||manifest.writeBindings.length>32)fail();
for(const key of manifest.keys)privatePath(key.secretFile);
const registry=join(work,'license-consumer-keys-'+randomUUID()+'.json');
writeFileSync(registry,JSON.stringify({schema_version:COMMAND_LICENSE_KEYS_SCHEMA,keys:manifest.keys}),{mode:0o600,flag:'wx'});
const env={...process.env,COMMAND_LICENSE_ENABLED:'true',COMMAND_LICENSE_KEYS_FILE:registry};
const firebase=ensureFirebaseAdminApp(),db=getFirestore(firebase),store=new FirestoreCommandLicenseStore(()=>db),knownTenants=new Set<string>();
async function seed(tenant:string,binding?:CommandLicenseBindingInput):Promise<void>{
 if(!isAtendeLicenseId(tenant)||knownTenants.has(tenant)||knownTenants.size>=64||binding&&binding.scope.local_tenant_id!==tenant)fail();
 await db.collection('tenants').doc(tenant).create({id:tenant,status:'ACTIVE',name:'Native C04 synthetic tenant'});
 if(binding)await store.provisionBinding(binding,0,'c04_fixture_operator');
 knownTenants.add(tenant);
}
for(const tenant of manifest.tenants){
 const bindings=manifest.writeBindings.filter(binding=>binding.scope.local_tenant_id===tenant);
 if(bindings.length>1)fail();
 await seed(tenant,bindings[0]);
}
if(manifest.writeBindings.some(binding=>!knownTenants.has(binding.scope.local_tenant_id)))fail();
const app=express();app.use(COMMAND_LICENSE_BASE_PATH,createCommandLicenseRouter({env,store}));
const server=createServer({key:readFileSync(privatePath(process.env.ATENDE_LICENSE_CROSS_TLS_KEY)),cert:readFileSync(privatePath(process.env.ATENDE_LICENSE_CROSS_TLS_CERT))},app);
server.listen(0,'127.0.0.1');await once(server,'listening');
let shuttingDown=false;
async function shutdown():Promise<void>{
 if(shuttingDown)return;shuttingDown=true;
 server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));
 await db.terminate();await deleteApp(firebase);process.exit(0);
}
async function handle(message:Record<string,unknown>):Promise<Record<string,unknown>>{
 if(message.type==='seed'){
  if(typeof message.tenant!=='string'||!message.binding||typeof message.binding!=='object')fail();
  await seed(message.tenant,message.binding as CommandLicenseBindingInput);return {tenantId:message.tenant};
 }
 const tenant=message.tenantId;
 if(typeof tenant!=='string'||!knownTenants.has(tenant))fail();
 if(message.type==='snapshot'){
  const [subscription,state,binding]=await db.getAll(db.collection('subscriptions').doc(tenant),db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(tenant),db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(tenant));
  const [inbox,audit,nonces,bindingAudit]=await Promise.all([COMMAND_LICENSE_COLLECTIONS.inbox,COMMAND_LICENSE_COLLECTIONS.audit,COMMAND_LICENSE_COLLECTIONS.nonces,COMMAND_LICENSE_COLLECTIONS.bindingAudit].map(name=>db.collection(name).where('tenantId','==',tenant).get()));
  return {subscription:subscription.data()??null,state:state.data()??null,binding:binding.data()??null,inboxCount:inbox.size,auditCount:audit.size,nonceCount:nonces.size,bindingAuditCount:bindingAudit.size};
 }
 if(message.type==='revokeBinding'){
  if(!Number.isSafeInteger(message.expectedGeneration))fail();
  const binding=await store.revokeBinding(tenant,Number(message.expectedGeneration),'c04_fixture_operator');
  return {binding};
 }
 return fail();
}
process.on('message',(value:unknown)=>{
 if(!value||typeof value!=='object')return;
 const message=value as Record<string,unknown>;
 if(message.type==='shutdown'){void shutdown();return;}
 if(!['seed','snapshot','revokeBinding'].includes(String(message.type))||typeof message.id!=='string')return;
 void handle(message).then(result=>process.send?.({type:String(message.type)+'_result',id:message.id,ok:true,...result}),error=>{
  const code=error&&typeof error==='object'&&'code' in error?String(error.code):'C04_FIXTURE_FAILED';
  process.send?.({type:String(message.type)+'_result',id:message.id,ok:false,error:{code}});
 });
});
process.on('disconnect',()=>void shutdown());process.on('SIGTERM',()=>void shutdown());
process.send?.({type:'ready',origin:'https://127.0.0.1:'+(server.address() as AddressInfo).port});
