/** Synthetic C04 counterpart. The real HTTPS router and Firestore repository
 * execute unchanged. Fixture setup/faults use parent IPC only; never deploy. */
import express from 'express';
import {createServer} from 'node:https';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {existsSync,lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {getFirestore} from 'firebase-admin/firestore';
import {deleteApp} from 'firebase-admin/app';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {createCommandLicenseRouter} from '../src/command/licenseRouter';
import {COMMAND_LICENSE_BINDINGS_SCHEMA,parseCommandLicenseApplyBody,isCommandLicensePlanBinding} from '../src/command/licenseContract';
import {licenseProjectionFingerprint,type CommandLicenseRepository} from '../src/command/licenseDomain';
import {COMMAND_LICENSE_COLLECTIONS,FirestoreCommandLicenseRepository} from '../src/command/licenseFirestore';
import type {CommandLicenseKeyBinding} from '../src/command/licenseSecurity';

function fail():never{throw new Error('Unsafe C04 synthetic fixture configuration');}
if(process.env.NODE_ENV!=='test'||process.env.T10_FIRESTORE_EMULATOR!=='true'||
 process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||
 process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||!process.send)fail();
const work=process.env.ATENDEVENDEIA_C04_WORKDIR;
if(!work||resolve(work)!==work||realpathSync(work)!==work||(lstatSync(work).mode&0o777)!==0o700)fail();
function privatePath(value:unknown):string{
 if(typeof value!=='string'||resolve(value)!==value||relative(work!,value).startsWith('..')||realpathSync(value)!==value)fail();
 const stat=lstatSync(value);
 if(!stat.isFile()||stat.nlink!==1||(stat.mode&0o777)!==0o600||stat.uid!==process.getuid?.()||stat.size>65536)fail();
 return value;
}
const manifest=JSON.parse(readFileSync(privatePath(process.env.ATENDEVENDEIA_C04_MANIFEST),'utf8')) as {
 schema_version:string;bindings:CommandLicenseKeyBinding[];
};
if(manifest.schema_version!=='atendevendeia.command.license.cross-runtime.fixture.v1'||!Array.isArray(manifest.bindings)||manifest.bindings.length!==1)fail();
for(const binding of manifest.bindings)privatePath(binding.secretFile);
const registry=join(work,'consumer-bindings.json');
if(existsSync(registry))privatePath(registry);
else writeFileSync(registry,JSON.stringify({schema_version:COMMAND_LICENSE_BINDINGS_SCHEMA,bindings:manifest.bindings}),{mode:0o600,flag:'wx'});
process.env.COMMAND_LICENSE_ENABLED='true';process.env.COMMAND_LICENSE_BINDINGS_FILE=registry;
let domainClock: number|null=null;
const firebase=ensureFirebaseAdminApp(),db=getFirestore(firebase),repository=new FirestoreCommandLicenseRepository(()=>db,()=>domainClock??Date.now());
const tenants=new Set((await db.collection('tenants').get()).docs.map(d=>d.id).filter(id=>/^c04_local_[a-f0-9-]{36}$/.test(id)));
const actor={id:'synthetic-fm-operator',approvalReference:'fixture:ADR-018-C04'};
let failBeforeCommit=false;
const wrapped:CommandLicenseRepository={
 apply:async(...args)=>{
  if(failBeforeCommit){failBeforeCommit=false;throw new Error('synthetic-before-transaction-fault');}
  return repository.apply(...args);
 },
 transition:(...args)=>repository.transition(...args),
 fence:(...args)=>repository.fence(...args),
 receipt:(...args)=>repository.receipt(...args),
};
const app=express();app.use('/internal/v1/command/licenses',createCommandLicenseRouter({repository:wrapped}));
const server=createServer({key:readFileSync(privatePath(join(work,'server.key'))),cert:readFileSync(privatePath(join(work,'server.pem')))},app);
const listenPort=Number(process.env.ATENDEVENDEIA_C04_PORT??'0');
if(!Number.isSafeInteger(listenPort)||listenPort<0||listenPort>65535||listenPort>0&&listenPort<1024)fail();
server.listen(listenPort,'127.0.0.1');await once(server,'listening');
let closing=false;
async function shutdown(){
 if(closing)return;closing=true;server.closeAllConnections();
 await new Promise<void>(done=>server.close(()=>done()));await db.terminate();await deleteApp(firebase);process.exit(0);
}
async function control(message:Record<string,unknown>):Promise<unknown>{
 if(message.action==='fail_before_commit'){failBeforeCommit=true;return {armed:true};}
 if(message.action==='set_domain_clock'){
  const value=message.now;
  if(value!==null&&(typeof value!=='number'||!Number.isSafeInteger(value)||value<Date.now()-60000||value>Date.now()+31*86400000))fail();
  domainClock=value as number|null;return {configured:true};
 }
 if(message.action==='seed'){
  const id=message.tenantId;if(typeof id!=='string'||!/^c04_local_[a-f0-9-]{36}$/.test(id)||tenants.has(id))fail();
  await db.collection('tenants').doc(id).create({id,status:'ACTIVE',name:'Synthetic C04 tenant'});tenants.add(id);
  if(message.subscription!==undefined){
   licenseProjectionFingerprint(message.subscription);
   if((message.subscription as {tenantId:string}).tenantId!==id)fail();
   await db.collection('subscriptions').doc(id).create(message.subscription as Record<string,unknown>);
  }
  return {created:true};
 }
 if(message.action==='authorize'||message.action==='adopt'){
  const request=parseCommandLicenseApplyBody(Buffer.from(JSON.stringify(message.request)));
  if(!tenants.has(request.scope.local_tenant_id))fail();
  const key=manifest.bindings.find(b=>b.commandTenantId===request.scope.command_tenant_id&&
   b.commandProductId===request.scope.command_product_id&&b.commandSourceId===request.scope.command_source_id);
  if(!key)fail();
  if(message.action==='authorize')return repository.configureBinding({scope:request.scope,generation:key.generation,keyIds:[key.keyId],
   enabled:true,expiresAt:key.expiresAt,planBinding:request.plan_binding},0,actor);
  if(!request.adoption_reference||!request.expected_projection_sha256)fail();
  return repository.configureAdoption({id:request.adoption_reference.adoption_id,scope:request.scope,licenseId:request.license_id,
   planBinding:request.plan_binding,expectedProjectionSha256:request.expected_projection_sha256,
   expiresAt:key.expiresAt},0,actor);
 }
 const tenantId=message.tenantId;
 if(typeof tenantId!=='string'||!tenants.has(tenantId))fail();
 if(message.action==='inspect'){
  const [subscription,state,binding,receipts,adoptions,audit]=await Promise.all([
   db.collection('subscriptions').doc(tenantId).get(),db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(tenantId).get(),
   db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(tenantId).get(),
   db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).where('scope.local_tenant_id','==',tenantId).get(),
   db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).where('scope.local_tenant_id','==',tenantId).get(),
   db.collection(COMMAND_LICENSE_COLLECTIONS.audit).where('scope.local_tenant_id','==',tenantId).get(),
  ]);
  return {subscription:subscription.data()??null,state:state.data()??null,binding:binding.data()??null,
   receipts:receipts.docs.map(d=>d.data()),adoptions:adoptions.docs.map(d=>d.data()),audit:audit.docs.map(d=>d.data())};
 }
 if(message.action==='authorize_cancellation'||message.action==='authorize_suspension'||message.action==='authorize_migration'||message.action==='authorize_reactivation'||message.action==='authorize_refund_revocation'){
  const current=(await db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(tenantId).get()).data();if(!current)fail();
  const {scope,generation,keyIds,expiresAt,planBinding,enabled}=current;
  if(typeof message.policyId!=='string'||!Number.isSafeInteger(message.policyVersion))fail();
  const targets=message.action==='authorize_migration'&&isCommandLicensePlanBinding(message.targetPlanBinding)?[message.targetPlanBinding]:[];
  if(message.action==='authorize_migration'&&!targets.length)fail();
  return repository.configureBinding({scope,generation,keyIds,expiresAt,planBinding,enabled,
   lifecyclePolicy:{policyId:message.policyId,policyVersion:message.policyVersion as number,actions:[message.action==='authorize_cancellation'?'CANCEL':message.action==='authorize_migration'?'MIGRATE_PLAN':message.action==='authorize_reactivation'?'REACTIVATE':message.action==='authorize_refund_revocation'?'REFUND_REVOKE':'SUSPEND'],targetPlanBindings:targets}},current.version,actor);
 }
 if(message.action==='revoke_binding'){
  const current=(await db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(tenantId).get()).data();if(!current)fail();
  const {scope,generation,keyIds,expiresAt,planBinding}=current;
  return repository.configureBinding({scope,generation,keyIds,expiresAt,planBinding,enabled:false},current.version,actor);
 }
 if(message.action==='tamper_projection'){
  await db.collection('subscriptions').doc(tenantId).update({status:'CANCELLED'});return {changed:true};
 }
 return fail();
}
process.on('message',(value:unknown)=>{
 if(!value||typeof value!=='object')return;const message=value as Record<string,unknown>;
 if(message.type==='shutdown'){void shutdown();return;}
 if(message.type!=='control'||typeof message.id!=='string')return;
 void control(message).then(result=>process.send?.({type:'result',id:message.id,result}),
  error=>process.send?.({type:'result',id:message.id,error:error instanceof Error?error.message:'fixture-error'}));
});
process.on('disconnect',()=>void shutdown());process.on('SIGTERM',()=>void shutdown());
process.send?.({type:'ready',origin:'https://127.0.0.1:'+(server.address() as AddressInfo).port});
