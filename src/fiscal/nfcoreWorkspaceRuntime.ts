import {openSync,closeSync,fstatSync,readFileSync,constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {requireBusinessAdmin,requireBusinessScope} from '../business/service';
import type {TenantContext} from '../types/contracts';
import {assertBridgeScope,NFCoreBridge,fiscalError,type BridgeScope} from './nfcoreBridge';
import {FirestoreNFCoreJournal,NFCoreGovernedSalePreparationService} from './nfcoreJournal';
import {FiscalWorkspaceService} from './nfcoreWorkspace';

export const FISCAL_WORKSPACE_BINDINGS_CONTRACT='atendevende.nfcore-workspace-bindings/v1';
type WorkloadBinding=BridgeScope&{origin:string;credentialId:string;secretFile:string;enabled:boolean;expiresAt:string|null};
const MAX_BINDINGS=1000;
const MAX_REGISTRY_BYTES=512*1024;
function configured(env:NodeJS.ProcessEnv,name:string):string{
 const value=env[name];if(!value||value.trim()!==value)return fiscalError('NFCORE_CONFIGURATION_REQUIRED');return value;
}
function privateFile(path:string,min:number,max:number):string{
 if(typeof path!=='string'||!isAbsolute(path)||path.length>4096||process.platform==='win32'||!constants.O_NOFOLLOW||!constants.O_NONBLOCK)
  return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');
 let fd:number;
 try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');}
 try{
  const st=fstatSync(fd);
  if(!st.isFile()||st.size<min||st.size>max||(st.mode&0o077)!==0||st.nlink!==1||
   typeof process.getuid!=='function'||st.uid!==process.getuid())return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');
  const value=readFileSync(fd);
  if(value.length<min||value.length>max)return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');
  return new TextDecoder('utf-8',{fatal:true}).decode(value);
 }catch{return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');}
 finally{closeSync(fd);}
}
function loadSecret(path:string):string{
 const value=privateFile(path,32,4097).trim();
 if(value.length<32||value.length>4096||!/^[\x21-\x7e]+$/.test(value))
  return fiscalError('NFCORE_CREDENTIAL_INVALID','FORBIDDEN');
 return value;
}
function enabled(env:NodeJS.ProcessEnv):boolean{
 return env.NFCORE_GOVERNED_UI_ENABLED==='true'&&env.NFCORE_SALES_GOVERNANCE_ENABLED==='true'&&
  env.NFCORE_SALES_PREPARATION_ENABLED!=='true';
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function bindingRegistry(env:NodeJS.ProcessEnv):WorkloadBinding[]{
 const path=configured(env,'NFCORE_WORKSPACE_BINDINGS_FILE');
 let raw:unknown;
 try{raw=JSON.parse(privateFile(path,2,MAX_REGISTRY_BYTES));}catch{return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');}
 if(!record(raw)||Object.keys(raw).some(k=>!['contractVersion','bindings'].includes(k))||
  raw.contractVersion!==FISCAL_WORKSPACE_BINDINGS_CONTRACT||!Array.isArray(raw.bindings)||raw.bindings.length>MAX_BINDINGS)
  return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');
 const scopes=new Set<string>(),credentials=new Set<string>(),secretFiles=new Set<string>();
 return raw.bindings.map(value=>{
  const keys=['tenantId','unitId','origin','credentialId','secretFile','enabled','expiresAt'];
  if(!record(value)||Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k))||
   keys.filter(k=>k!=='enabled').some(k=>typeof value[k]!=='string'||!value[k]||String(value[k]).trim()!==value[k])||
   typeof value.enabled!=='boolean')return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');
  const b=value as WorkloadBinding;
  try{assertBridgeScope(b);requireBusinessScope({tenantId:b.tenantId,requestId:'configuration'},b.unitId);}
  catch{return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');}
  let origin:URL;
  try{origin=new URL(b.origin);}catch{return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');}
  const loopback=origin.protocol==='http:'&&origin.hostname==='127.0.0.1'&&!!origin.port&&process.env.NODE_ENV==='test';
  if((origin.protocol!=='https:'&&!loopback)||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||
   origin.hostname.endsWith('.invalid')||!b.expiresAt||!Number.isFinite(Date.parse(b.expiresAt))||
   new Date(b.expiresAt).toISOString()!==b.expiresAt||!isAbsolute(b.secretFile)||b.secretFile.length>4096||
   b.credentialId.length>128||/[\x00-\x1f\x7f]/.test(b.credentialId))return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');
  const scope=JSON.stringify([b.tenantId,b.unitId]),credential=JSON.stringify([origin.origin,b.credentialId]);
  // One local binding and one dedicated workload credential per scope. Never
  // select the first match or share a private credential across companies.
  if(scopes.has(scope)||credentials.has(credential)||secretFiles.has(b.secretFile))return fiscalError('NFCORE_BINDINGS_INVALID','FORBIDDEN');
  scopes.add(scope);credentials.add(credential);secretFiles.add(b.secretFile);
  return {...b,origin:origin.origin};
 });
}
function scopes(ctx:TenantContext,env:NodeJS.ProcessEnv):BridgeScope[]{
 requireBusinessAdmin(ctx);
 if(!enabled(env))return [];
 if(env.NFCORE_WORKSPACE_BINDINGS_FILE!==undefined){
  return bindingRegistry(env).filter(b=>b.tenantId===ctx.tenantId&&b.enabled&&Date.parse(b.expiresAt!)>Date.now())
   .map(({tenantId,unitId})=>({tenantId,unitId})).sort((a,b)=>a.unitId.localeCompare(b.unitId));
 }
 const scope={tenantId:configured(env,'NFCORE_BRIDGE_TENANT_ID'),unitId:configured(env,'NFCORE_BRIDGE_UNIT_ID')};
 assertBridgeScope(scope);requireBusinessScope(ctx,scope.unitId);
 return ctx.tenantId===scope.tenantId?[scope]:[];
}
/** Server-owned workload bindings are transport configuration, never NFCore grants.
 * Re-read each time: disabling, expiration, removal and rotation require no restart. */
export function fiscalWorkspaceScopes(ctx:TenantContext,env=process.env):BridgeScope[]{return scopes(ctx,env);}
/** Backward-compatible single-scope discovery. Ambiguous unit selection is denied. */
export function fiscalWorkspaceScope(ctx:TenantContext,env=process.env,unitId?:string):BridgeScope|null{
 const available=scopes(ctx,env);
 if(unitId!==undefined){requireBusinessScope(ctx,unitId);return available.find(s=>s.unitId===unitId)??null;}
 return available.length===1?available[0]:null;
}
function resolveBinding(ctx:TenantContext,unitId:string,env:NodeJS.ProcessEnv):WorkloadBinding{
 requireBusinessAdmin(ctx);requireBusinessScope(ctx,unitId);
 if(!enabled(env))return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
 if(env.NFCORE_WORKSPACE_BINDINGS_FILE!==undefined){
  const binding=bindingRegistry(env).find(b=>b.tenantId===ctx.tenantId&&b.unitId===unitId);
  if(!binding||!binding.enabled||Date.parse(binding.expiresAt!)<=Date.now())return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
  return binding;
 }
 const scope=fiscalWorkspaceScope(ctx,env,unitId);
 if(!scope)return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
 return {...scope,origin:configured(env,'NFCORE_BRIDGE_ORIGIN'),credentialId:configured(env,'NFCORE_BRIDGE_CREDENTIAL_ID'),
  secretFile:configured(env,'NFCORE_BRIDGE_SECRET_FILE'),enabled:true,expiresAt:null};
}
function identity(binding:WorkloadBinding,secret:string):string{
 return createHash('sha256').update(JSON.stringify(binding)).update('\0').update(secret).digest('hex');
}
/** Each HTTP dispatch rechecks the binding and secret. A service created before
 * revocation/rotation cannot finish a later mutation using its old credential. */
export function fiscalWorkspaceBridge(ctx:TenantContext,unitId:string,env=process.env):NFCoreBridge{
 const context={...ctx},binding=resolveBinding(context,unitId,env),secret=loadSecret(binding.secretFile);
 const initial=identity(binding,secret);
 return new NFCoreBridge({origin:binding.origin,scope:{tenantId:binding.tenantId,unitId:binding.unitId},
  credentialId:binding.credentialId,secret,governedSalesEnabled:true,
  assertWorkloadAuthority:()=>{
   const current=resolveBinding(context,unitId,env);
   if(identity(current,loadSecret(current.secretFile))!==initial)return fiscalError('NFCORE_WORKSPACE_BINDING_CHANGED','FORBIDDEN');
  }});
}
export function fiscalWorkspaceRuntime(ctx:TenantContext,unitId:string,env=process.env):FiscalWorkspaceService{
 const bridge=fiscalWorkspaceBridge(ctx,unitId,env),scope={tenantId:ctx.tenantId,unitId};
 const journal=new FirestoreNFCoreJournal(getFirestore(ensureFirebaseAdminApp()));
 return new FiscalWorkspaceService(scope,journal,bridge,new NFCoreGovernedSalePreparationService(journal,bridge));
}
