/** Real HTTPS/Firestore side of the Command C08 synthetic cross-repository gate.
 * This executable has no public mutation route. Control and read-only evidence
 * travel only through the parent process IPC channel. Never start in production. */
import express from 'express';
import {createServer} from 'node:https';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {getFirestore,type CollectionReference} from 'firebase-admin/firestore';
import {deleteApp} from 'firebase-admin/app';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {reserveUsageInTransaction} from '../src/plans/quotaFirestore';
import {createCommandReadRouter} from '../src/command/router';
import {COMMAND_BINDINGS_SCHEMA,COMMAND_READ_PATH,type CommandReadBinding} from '../src/command/contracts';

function fail():never{throw new Error('Unsafe Command cross-runtime fixture configuration');}
if(process.env.NODE_ENV!=='test'||process.env.T10_FIRESTORE_EMULATOR!=='true'||
 process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||
 process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||!process.send)fail();
const work=process.env.ATENDEVENDEIA_CROSS_RUNTIME_WORKDIR;
if(!work||resolve(work)!==work||realpathSync(work)!==work||(lstatSync(work).mode&0o777)!==0o700)fail();
function privatePath(path:unknown):string{
 if(typeof path!=='string'||resolve(path)!==path||relative(work!,path).startsWith('..')||realpathSync(path)!==path)fail();
 const info=lstatSync(path);if(!info.isFile()||info.nlink!==1||(info.mode&0o777)!==0o600||info.uid!==process.getuid?.())fail();
 return path;
}
const manifestPath=privatePath(process.env.ATENDEVENDEIA_CROSS_RUNTIME_MANIFEST);
if(lstatSync(manifestPath).size>65536)fail();
const manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as {
 schema_version:string;local_tenants:{alpha:string;beta:string;forbidden:string};bindings:CommandReadBinding[];
};
if(manifest.schema_version!=='atendevendeia.command.cross-runtime.fixture.v1'||!manifest.local_tenants||!Array.isArray(manifest.bindings)||manifest.bindings.length!==4)fail();
const tenants=Object.values(manifest.local_tenants);
if(tenants.length!==3||new Set(tenants).size!==3||tenants.some(id=>!/^c08_[abx]_[a-f0-9]{32}$/.test(id)))fail();
for(const binding of manifest.bindings){
 privatePath(binding.secretFile);
 if(binding.localTenantIds.length!==1||![manifest.local_tenants.alpha,manifest.local_tenants.beta].includes(binding.localTenantIds[0]))fail();
}
const consumerRegistry=join(work,'consumer-bindings.json');
writeFileSync(consumerRegistry,JSON.stringify({schema_version:COMMAND_BINDINGS_SCHEMA,bindings:manifest.bindings}),{mode:0o600,flag:'wx'});
process.env.COMMAND_READ_ENABLED='true';process.env.COMMAND_READ_BINDINGS_FILE=consumerRegistry;

const firebase=ensureFirebaseAdminApp(),db=getFirestore(firebase),now=Date.now(),iso=(offset:number)=>new Date(now+offset).toISOString();
const day=86400000;
async function seed(collection:string,id:string,value:Record<string,unknown>){
 await db.collection(collection).doc(id).create(value);
}
for(const [name,tenantId] of Object.entries(manifest.local_tenants)){
 await seed('tenants',tenantId,{id:tenantId,status:'ACTIVE',name:'C08_PRIVATE_COMPANY_'+name,email:'c08-private-'+name+'@example.invalid'});
 await seed('subscriptions',tenantId,{id:'sub_'+tenantId,tenantId,planCode:name==='beta'?'BASIC':'PRO',status:name==='beta'?'EXPIRED':'ACTIVE',
  periodStart:iso(-20*day),periodEnd:iso(name==='beta'?-day:20*day),createdAt:iso(-20*day),updatedAt:iso(-2*day),privateNote:'C08_PRIVATE_SUBSCRIPTION'});
 await seed('customers','customer_'+tenantId,{id:'customer_'+tenantId,tenantId,name:'C08_PRIVATE_CUSTOMER',email:'c08-private-customer@example.invalid'});
 await seed('orders','order_'+tenantId,{id:'order_'+tenantId,tenantId,status:'DRAFT',totalMinor:456789,privateNote:'C08_PRIVATE_ORDER'});
 await seed('payments','payment_'+tenantId,{id:'payment_'+tenantId,tenantId,status:'CONFIRMED',amountMinor:456789,privateNote:'C08_PRIVATE_PAYMENT'});
}
await db.runTransaction(tx=>reserveUsageInTransaction(db,tx,{tenantId:manifest.local_tenants.alpha,metric:'aiActions',operationId:'c05-cross-runtime-fixture',amount:7000,state:'CONSUMED'},now));
async function usage(id:string,tenantId:string,extra:Record<string,unknown>){
 await seed('cognitiveUsageEvents',id,{tenantId,requestId:'C08_PRIVATE_REQUEST',capability:'FAST_CHAT',provider:'gemini',model:'c08-gemini',
  outcome:'SUCCESS',occurredAt:iso(-60000),inputTokens:100,outputTokens:40,cost:{status:'UNKNOWN'},privatePrompt:'C08_PRIVATE_PROMPT',...extra});
}
await usage('c08_usage_a_known',manifest.local_tenants.alpha,{cost:{status:'ESTIMATED_CATALOG',modelCostMicroUsd:123,priceSnapshotId:'synthetic-price-v1'}});
await usage('c08_usage_a_unknown',manifest.local_tenants.alpha,{inputTokens:20,outputTokens:null,cost:{status:'UNKNOWN'}});
await usage('c08_usage_a_null',manifest.local_tenants.alpha,{provider:'openai',model:'c08-openai',inputTokens:null,outputTokens:null,cost:null});
await usage('c08_usage_a_no_paid',manifest.local_tenants.alpha,{provider:'fm-cognitive',model:'commercial-baseline-v1',inputTokens:null,outputTokens:0,cost:{status:'NO_PAID_MODEL',modelCostMicroUsd:0}});
await usage('c08_usage_a_outside',manifest.local_tenants.alpha,{occurredAt:iso(-8*day),inputTokens:999999,outputTokens:999999,cost:{status:'ESTIMATED_CATALOG',modelCostMicroUsd:999999,priceSnapshotId:'synthetic-price-v1'}});
await usage('c08_usage_b',manifest.local_tenants.beta,{inputTokens:777,outputTokens:7});
await usage('c08_usage_forbidden',manifest.local_tenants.forbidden,{inputTokens:888888,outputTokens:888888,privatePrompt:'C08_FORBIDDEN_PROMPT'});

function canonical(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,v])=>[key,canonical(v)]));
 return value;
}
async function digest():Promise<string>{
 // The emulator is fresh and dedicated to this gate. Enumerate the complete
 // business database, including new documents/collections/subcollections, so
 // an accidental create cannot evade a hash of only the original seed refs.
 const rows:Array<{path:string;kind:'collection'|'document';exists?:boolean;data?:unknown}>=[];
 async function visit(collection:CollectionReference,depth:number):Promise<void>{
  if(depth>5||rows.length>1000)throw new Error('Synthetic read-only snapshot capacity exceeded');
  rows.push({path:collection.path,kind:'collection'});
  const refs=await collection.listDocuments();
  if(refs.length>1000||rows.length+refs.length>1000)throw new Error('Synthetic read-only snapshot capacity exceeded');
  for(const ref of refs){
   const row=await ref.get();rows.push({path:ref.path,kind:'document',exists:row.exists,data:canonical(row.data())});
   for(const nested of await ref.listCollections())await visit(nested,depth+1);
  }
 }
 for(const collection of await db.listCollections())if(collection.id!=='commandReadNonces')await visit(collection,0);
 return createHash('sha256').update(JSON.stringify(rows.sort((a,b)=>a.path.localeCompare(b.path)))).digest('hex');
}
const before=await digest(),app=express();
app.use(COMMAND_READ_PATH,createCommandReadRouter());
const server=createServer({key:readFileSync(privatePath(process.env.ATENDEVENDEIA_CROSS_RUNTIME_TLS_KEY)),cert:readFileSync(privatePath(process.env.ATENDEVENDEIA_CROSS_RUNTIME_TLS_CERT))},app);
server.listen(0,'127.0.0.1');await once(server,'listening');
let shuttingDown=false;
async function shutdown(){
 if(shuttingDown)return;shuttingDown=true;
 server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));
 await db.terminate();await deleteApp(firebase);process.exit(0);
}
process.on('message',(value:unknown)=>{
 if(!value||typeof value!=='object')return;
 const message=value as Record<string,unknown>;
 if(message.type==='verify_read_only'&&typeof message.id==='string'){
  void digest().then(after=>process.send?.({type:'read_only_result',id:message.id,unchanged:after===before}),()=>process.send?.({type:'read_only_result',id:message.id,unchanged:false}));
 }else if(message.type==='shutdown')void shutdown();
});
process.on('disconnect',()=>void shutdown());process.on('SIGTERM',()=>void shutdown());
process.send?.({type:'ready',origin:'https://127.0.0.1:'+(server.address() as AddressInfo).port});
