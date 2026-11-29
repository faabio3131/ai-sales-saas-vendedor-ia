import {randomBytes} from 'node:crypto';
import {applicationDefault} from 'firebase-admin/app';
import {readFile,lstat} from 'node:fs/promises';
import {channelError} from './whatsappConnections';
import {evolutionInstance,evolutionSecretId,validateEvolutionCredential,EVOLUTION_PRIVATE_PAIRING_SETTINGS,verifyPrivatePairingSettings,type EvolutionCredential} from './evolutionClient';
import type {ProvisionRequest,ProvisioningBackend} from './evolutionProvisioning';

const fail=()=>channelError('EVOLUTION_PROVISION_RECONCILIATION_REQUIRED','PROVIDER');
type Obj=Record<string,unknown>;
function obj(value:unknown):Obj{if(!value||typeof value!=='object'||Array.isArray(value))throw fail();return value as Obj;}
function exact(a:EvolutionCredential,b:EvolutionCredential){return a.tenantId===b.tenantId&&a.unitId===b.unitId&&a.instanceName===b.instanceName&&a.apiKey===b.apiKey&&a.webhookToken===b.webhookToken&&a.expectedOwnerPhone===b.expectedOwnerPhone;}
async function json(response:Response):Promise<unknown>{
 if(!response.body)throw fail();
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>256000){await reader.cancel();throw fail();}chunks.push(part.value);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }catch{throw fail();}finally{reader.releaseLock();}
}
export interface ProvisioningVaultWriter{
 ensureCredential(job:ProvisionRequest):Promise<EvolutionCredential>;
 grantRuntime(c:EvolutionCredential):Promise<void>;
 readVerifiedCredential?(job:ProvisionRequest):Promise<EvolutionCredential>;
}
export interface ProvisioningProvider{
 ensureUnpaired(c:EvolutionCredential):Promise<void>;
 verifyUnpaired?(c:EvolutionCredential):Promise<void>;
}
export class EvolutionProvisioningBackend implements ProvisioningBackend{
 constructor(private readonly vault:ProvisioningVaultWriter,private readonly provider:ProvisioningProvider){}
 async ensure(job:ProvisionRequest){
  const c=validateEvolutionCredential(job.tenantId,job.unitId,await this.vault.ensureCredential(job));
  if(c.expectedOwnerPhone!==job.expectedOwnerPhone)throw fail();
  await this.provider.ensureUnpaired(c);
  await this.vault.grantRuntime(c);
 }
 async verify(job:ProvisionRequest){
  if(!this.vault.readVerifiedCredential||!this.provider.verifyUnpaired)throw fail();
  const c=validateEvolutionCredential(job.tenantId,job.unitId,await this.vault.readVerifiedCredential(job));
  if(c.expectedOwnerPhone!==job.expectedOwnerPhone)throw fail();
  await this.provider.verifyUnpaired(c);
 }
}
/** Only the isolated provisioner uses this writer. No credential leaves its process. */
export class GoogleEvolutionProvisioningWriter implements ProvisioningVaultWriter{
 constructor(private readonly project:string,private readonly runtimeEmail:string,private readonly fetchImpl:typeof fetch=fetch,
  private readonly accessToken:()=>Promise<string>=async()=>(await applicationDefault().getAccessToken()).access_token){
  if(!/^[a-z][a-z0-9-]{4,62}$/.test(project)||!runtimeEmail.endsWith('@'+project+'.iam.gserviceaccount.com')||!/^[a-z0-9-]+@/.test(runtimeEmail))throw fail();
 }
 private base(){return 'https://secretmanager.googleapis.com/v1/projects/'+this.project;}
 private ref(s:{tenantId:string;unitId:string}){return this.base()+'/secrets/'+evolutionSecretId(s.tenantId,s.unitId);}
 private async call(method:string,url:string,body?:unknown,allow404=false):Promise<unknown>{
  try{const response=await this.fetchImpl(url,{method,headers:{Authorization:'Bearer '+await this.accessToken(),'Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(10000)});
   if(response.status===404&&allow404){await response.body?.cancel();return null;}
   if(!response.ok){await response.body?.cancel();throw fail();}
   return await json(response);
  }catch{throw fail();}
 }
 private decode(s:{tenantId:string;unitId:string},raw:unknown):EvolutionCredential{
  const data=obj(obj(raw).payload).data;
  if(typeof data!=='string'||data.length>20000)throw fail();
  const bytes=Buffer.from(data,'base64');if(bytes.toString('base64')!==data)throw fail();
  return validateEvolutionCredential(s.tenantId,s.unitId,JSON.parse(bytes.toString('utf8')));
 }
 async ensureCredential(job:ProvisionRequest):Promise<EvolutionCredential>{
  const ref=this.ref(job),id=evolutionSecretId(job.tenantId,job.unitId),labels={managed_by:'atendevende-evolution',scope:id.slice(6)};
  const existing=await this.call('GET',ref,undefined,true);
  if(existing!==null){
   const metadata=obj(existing),found=obj(metadata.labels);
   // Never adopt a manually provisioned or foreign secret.
   if(found.managed_by!==labels.managed_by||found.scope!==labels.scope)throw fail();
   const current=this.decode(job,await this.call('GET',ref+'/versions/latest:access'));
   if(current.expectedOwnerPhone!==job.expectedOwnerPhone)throw fail();return current;
  }
  const c=validateEvolutionCredential(job.tenantId,job.unitId,{tenantId:job.tenantId,unitId:job.unitId,instanceName:evolutionInstance(job.tenantId,job.unitId),
   apiKey:randomBytes(48).toString('hex'),webhookToken:randomBytes(48).toString('hex'),expectedOwnerPhone:job.expectedOwnerPhone});
  await this.call('POST',this.base()+'/secrets?secretId='+id,{replication:{automatic:{}},labels});
  // No retry on ambiguous create/addVersion: preserve the resource and block.
  const version=obj(await this.call('POST',ref+':addVersion',{payload:{data:Buffer.from(JSON.stringify(c)).toString('base64')}}));
  if(typeof version.name!=='string'||!version.name.endsWith('/secrets/'+id+'/versions/1'))throw fail();
  const readback=this.decode(job,await this.call('GET',ref+'/versions/latest:access'));
  if(!exact(c,readback))throw fail();return c;
 }
 private runtimePolicyCorrect(value:unknown):boolean{
  if(!Array.isArray(value)||value.length!==1)return false;
  const b=obj(value[0]);return b.role==='roles/secretmanager.secretAccessor'&&Array.isArray(b.members)&&b.members.length===1&&b.members[0]==='serviceAccount:'+this.runtimeEmail&&!b.condition;
 }
 async readVerifiedCredential(job:ProvisionRequest):Promise<EvolutionCredential>{
  const ref=this.ref(job),id=evolutionSecretId(job.tenantId,job.unitId);
  const metadata=obj(await this.call('GET',ref)),labels=obj(metadata.labels);
  if(labels.managed_by!=='atendevende-evolution'||labels.scope!==id.slice(6))throw fail();
  const version=obj(await this.call('GET',ref+'/versions/latest:access'));
  if(typeof version.name!=='string'||!version.name.endsWith('/secrets/'+id+'/versions/1'))throw fail();
  const credential=this.decode(job,version);
  if(credential.expectedOwnerPhone!==job.expectedOwnerPhone)throw fail();
  const policy=obj(await this.call('GET',ref+':getIamPolicy?options.requestedPolicyVersion=3'));
  if(!this.runtimePolicyCorrect(policy.bindings))throw fail();
  return credential;
 }
 async grantRuntime(c:EvolutionCredential){
  const ref=this.ref(c),binding={role:'roles/secretmanager.secretAccessor',members:['serviceAccount:'+this.runtimeEmail]};
  const policy=obj(await this.call('GET',ref+':getIamPolicy?options.requestedPolicyVersion=3'));
  const correct=(x:unknown)=>this.runtimePolicyCorrect(x);
  const existing=policy.bindings??[];
  if(!Array.isArray(existing)||(!correct(existing)&&existing.length!==0)||typeof policy.etag!=='string'||!policy.etag)throw fail();
  if(existing.length===0)await this.call('POST',ref+':setIamPolicy',{policy:{version:3,etag:policy.etag,bindings:[binding]}});
  const readback=obj(await this.call('GET',ref+':getIamPolicy?options.requestedPolicyVersion=3'));
  if(!correct(readback.bindings))throw fail();
 }
}
/** Private provider-backend network only. Administrative routes remain absent from the commercial gateway. */
export class PrivateEvolutionProvisioningProvider implements ProvisioningProvider{
 constructor(private readonly adminKey:string,private readonly fetchImpl:typeof fetch=fetch){
  if(!/^[A-Za-z0-9_=-]{32,256}$/.test(adminKey))throw fail();
 }
 private async call(method:string,route:string,key:string,body?:unknown):Promise<unknown>{
  try{const response=await this.fetchImpl('http://evolution-provider:8080'+route,{method,headers:{apikey:key,'Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(12000)});
   if(!response.ok){await response.body?.cancel();throw fail();}return await json(response);
  }catch{throw fail();}
 }
 async ensureUnpaired(c:EvolutionCredential){
  validateEvolutionCredential(c.tenantId,c.unitId,c);
  const query='/instance/fetchInstances?instanceName='+encodeURIComponent(c.instanceName);
  const existing=await this.call('GET',query,this.adminKey);
  if(!Array.isArray(existing)||existing.length>1||existing.length===1&&obj(existing[0]).name!==c.instanceName)throw fail();
  if(existing.length===0)await this.call('POST','/instance/create',this.adminKey,{instanceName:c.instanceName,token:c.apiKey,integration:'WHATSAPP-BAILEYS',qrcode:false});
  const state=obj(obj(await this.call('GET','/instance/connectionState/'+c.instanceName,c.apiKey)).instance);
  const rows=await this.call('GET',query,c.apiKey);
  if(state.instanceName!==c.instanceName||state.state!=='close'||!Array.isArray(rows)||rows.length!==1||
   obj(rows[0]).name!==c.instanceName||obj(rows[0]).ownerJid)throw fail();
  await this.call('POST','/settings/set/'+c.instanceName,c.apiKey,EVOLUTION_PRIVATE_PAIRING_SETTINGS);
  verifyPrivatePairingSettings(await this.call('GET','/settings/find/'+c.instanceName,c.apiKey));
 }
 async verifyUnpaired(c:EvolutionCredential){
  validateEvolutionCredential(c.tenantId,c.unitId,c);
  const state=obj(obj(await this.call('GET','/instance/connectionState/'+c.instanceName,c.apiKey)).instance);
  const rows=await this.call('GET','/instance/fetchInstances?instanceName='+encodeURIComponent(c.instanceName),c.apiKey);
  if(state.instanceName!==c.instanceName||state.state!=='close'||!Array.isArray(rows)||rows.length!==1||
   obj(rows[0]).name!==c.instanceName||obj(rows[0]).ownerJid)throw fail();
  verifyPrivatePairingSettings(await this.call('GET','/settings/find/'+c.instanceName,c.apiKey));
 }
}
async function privateFile(file:string):Promise<string>{
 if(!file.startsWith('/run/secrets/'))throw fail();
 const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0||stat.size<1||stat.size>32768)throw fail();
 return (await readFile(file,'utf8')).trim();
}
export async function createProvisioningBackend(env:NodeJS.ProcessEnv=process.env){
 const project=env.FIREBASE_PROJECT_ID??'',worker=env.EVOLUTION_PROVISIONER_IDENTITY??'',runtime=env.EVOLUTION_RUNTIME_IDENTITY??'';
 if(env.EVOLUTION_PROVISIONING_WORKER_ENABLED!=='true'||env.EVOLUTION_PROVISIONER_PROJECT!==project||!worker||worker===runtime||
  !worker.endsWith('@'+project+'.iam.gserviceaccount.com')||!runtime.endsWith('@'+project+'.iam.gserviceaccount.com')||
  env.FIRESTORE_EMULATOR_HOST)throw fail();
 const adc=obj(JSON.parse(await privateFile(env.GOOGLE_APPLICATION_CREDENTIALS??'')));
 if(adc.type!=='service_account'||adc.project_id!==project||adc.client_email!==worker)throw fail();
 const key=await privateFile(env.EVOLUTION_PROVISIONER_ADMIN_KEY_FILE??'');
 return new EvolutionProvisioningBackend(new GoogleEvolutionProvisioningWriter(project,runtime),new PrivateEvolutionProvisioningProvider(key));
}
