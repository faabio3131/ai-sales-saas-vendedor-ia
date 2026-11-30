import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,renameSync,rmSync,chmodSync,symlinkSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import express from 'express';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {InMemoryTenantMembershipRepository} from '../src/tenancy/repository';
import {errorHandler} from '../src/api/middleware/errorHandler';
import {createFiscalWorkspaceRouter} from '../src/fiscal/nfcoreWorkspaceRoutes';
import {FiscalWorkspaceService,type WorkspaceJournal} from '../src/fiscal/nfcoreWorkspace';
import {FISCAL_WORKSPACE_BINDINGS_CONTRACT,fiscalWorkspaceBridge,fiscalWorkspaceScope,fiscalWorkspaceScopes} from '../src/fiscal/nfcoreWorkspaceRuntime';
import {GOVERNANCE_CONTRACT,type GovernedRecord} from '../src/fiscal/nfcoreGovernanceContract';
import {fiscalStatusView} from '../src/ui/fiscalWorkspaceApi';

const temporary:string[]=[];
const context=(tenantId='company-a')=>({tenantId,userId:'owner',role:'OWNER',requestId:'synthetic'});
const expires=()=>new Date(Date.now()+3600000).toISOString();
function registry(origin='https://nfcore.example.test'){
 const directory=mkdtempSync(join(tmpdir(),'nfcore-scopes-'));temporary.push(directory);
 const file=join(directory,'bindings.json');
 const bindings=[['company-a','unit'],['company-a','branch'],['company-b','unit']].map(([tenantId,unitId],i)=>({
  tenantId,unitId,origin,credentialId:'fixture-workload-'+i,secretFile:join(directory,'secret-'+i),enabled:true,expiresAt:expires(),
 }));
 const secrets=bindings.map(()=>randomUUID()+randomUUID());
 bindings.forEach((binding,i)=>writeFileSync(binding.secretFile,secrets[i],{mode:0o600}));
 const save=(entries:unknown=bindings)=>{
  const temp=join(directory,'next-'+randomUUID());
  writeFileSync(temp,JSON.stringify({contractVersion:FISCAL_WORKSPACE_BINDINGS_CONTRACT,bindings:entries}),{mode:0o600});renameSync(temp,file);
 };
 save();
 return {directory,file,bindings,secrets,save,env:{NFCORE_GOVERNED_UI_ENABLED:'true',NFCORE_SALES_GOVERNANCE_ENABLED:'true',NFCORE_WORKSPACE_BINDINGS_FILE:file}};
}
async function listen(app:ReturnType<typeof express>){
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 return {server,origin:'http://127.0.0.1:'+(server.address() as AddressInfo).port};
}
async function close(server:Server){await new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();});}
function record(tenant:string,unit:string,kind:GovernedRecord['kind'],id:string,state:GovernedRecord['state']='approved'):GovernedRecord{
 return {contract_version:GOVERNANCE_CONTRACT,kind,external_id:id,version:state==='draft'?1:2,state,
  recorded_at:new Date().toISOString(),expires_at:expires(),binding_id:'fixture-'+tenant+'-'+unit,previous_pin:null,
  pin:createHash('sha256').update(JSON.stringify([tenant,unit,id])).digest('hex')};
}
afterEach(()=>{for(const path of temporary.splice(0))rmSync(path,{recursive:true,force:true});});

describe('fiscal workload selection for multiple companies and units',()=>{
 it('discovers only the authenticated tenant and never guesses an ambiguous unit',()=>{
  const f=registry();
  expect(fiscalWorkspaceScopes(context(),f.env)).toEqual([{tenantId:'company-a',unitId:'branch'},{tenantId:'company-a',unitId:'unit'}]);
  expect(fiscalWorkspaceScope(context(),f.env)).toBeNull();
  expect(fiscalWorkspaceScope(context(),f.env,'unit')).toEqual({tenantId:'company-a',unitId:'unit'});
  expect(fiscalWorkspaceScopes(context('company-b'),f.env)).toEqual([{tenantId:'company-b',unitId:'unit'}]);
  expect(fiscalWorkspaceScopes(context('unbound-company'),f.env)).toEqual([]);
  expect(fiscalWorkspaceScope(context('company-b'),f.env,'branch')).toBeNull();
  expect(()=>fiscalWorkspaceBridge({...context(),role:'OPERATOR'},'unit',f.env)).toThrow();
  expect(()=>fiscalWorkspaceBridge({...context(),userId:undefined},'unit',f.env)).toThrow();
  expect(()=>fiscalWorkspaceBridge(context('company-b'),'branch',f.env)).toThrow();
  const output=JSON.stringify(fiscalWorkspaceScopes(context(),f.env));
  for(const privateValue of [...f.secrets,...f.bindings.map(b=>b.secretFile),...f.bindings.map(b=>b.credentialId),'company-b'])expect(output).not.toContain(privateValue);
 });
 it('applies disabled, expired, removed, and global-mode revocations immediately',()=>{
  const f=registry();
  f.bindings[0].enabled=false;f.bindings[1].expiresAt='2000-01-01T00:00:00.000Z';f.save();
  expect(fiscalWorkspaceScopes(context(),f.env)).toEqual([]);
  expect(()=>fiscalWorkspaceBridge(context(),'unit',f.env)).toThrow();
  expect(fiscalWorkspaceScopes(context('company-b'),{...f.env,NFCORE_GOVERNED_UI_ENABLED:'false'})).toEqual([]);
  expect(fiscalWorkspaceScopes(context('company-b'),{...f.env,NFCORE_SALES_PREPARATION_ENABLED:'true'})).toEqual([]);
  f.save([]);expect(fiscalWorkspaceScopes(context('company-b'),f.env)).toEqual([]);
 });
 it('rejects duplicate and ambiguous bindings, shared credential references, unknown fields and schema drift',()=>{
  const f=registry();
  const variants=[
   [...f.bindings,{...f.bindings[0],credentialId:'another',secretFile:join(f.directory,'other')}],
   [f.bindings[0],{...f.bindings[2],credentialId:f.bindings[0].credentialId}],
   [f.bindings[0],{...f.bindings[2],secretFile:f.bindings[0].secretFile}],
   [{...f.bindings[0],grant:'ISSUE'}],
   [{...f.bindings[0],tenantId:'company/a'}],
   [{...f.bindings[0],expiresAt:'tomorrow'}],
   [{...f.bindings[0],enabled:'true'}],
   [{...f.bindings[0],origin:'http://remote.example.test'}],
   [{...f.bindings[0],origin:'https://nfcore.example.test/untrusted'}],
  ];
  for(const entries of variants){f.save(entries);expect(()=>fiscalWorkspaceScopes(context(),f.env)).toThrow();}
  writeFileSync(f.file,JSON.stringify({contractVersion:'unknown',bindings:f.bindings}));
  expect(()=>fiscalWorkspaceScopes(context(),f.env)).toThrow();
 });
 it('never falls back to legacy binding after an invalid or absent registry',()=>{
  const f=registry(),env={...f.env,NFCORE_BRIDGE_TENANT_ID:'company-a',NFCORE_BRIDGE_UNIT_ID:'unit'};
  writeFileSync(f.file,'{broken');expect(()=>fiscalWorkspaceScope(context(),env)).toThrow();
  rmSync(f.file);expect(()=>fiscalWorkspaceScope(context(),env)).toThrow();
  expect(()=>fiscalWorkspaceScope(context(),{...env,NFCORE_WORKSPACE_BINDINGS_FILE:''})).toThrow();
  const {NFCORE_WORKSPACE_BINDINGS_FILE:_,...legacy}=env;
  expect(fiscalWorkspaceScope(context(),legacy)).toEqual({tenantId:'company-a',unitId:'unit'});
 });
 it('refuses unsafe registry and secret files without revealing paths or credentials',()=>{
  const f=registry();
  chmodSync(f.file,0o644);expect(()=>fiscalWorkspaceScopes(context(),f.env)).toThrow();f.save();
  const symlink=join(f.directory,'symlink');symlinkSync(f.file,symlink);
  expect(()=>fiscalWorkspaceScopes(context(),{...f.env,NFCORE_WORKSPACE_BINDINGS_FILE:symlink})).toThrow();
  const secret=f.bindings[0].secretFile;
  chmodSync(secret,0o644);expect(()=>fiscalWorkspaceBridge(context(),'unit',f.env)).toThrow();chmodSync(secret,0o600);
  const linked=join(f.directory,'linked-secret');linkSync(secret,linked);
  expect(()=>fiscalWorkspaceBridge(context(),'unit',f.env)).toThrow();rmSync(linked);
  const target=join(f.directory,'secret-target');renameSync(secret,target);symlinkSync(target,secret);
  expect(()=>fiscalWorkspaceBridge(context(),'unit',f.env)).toThrow();rmSync(secret);renameSync(target,secret);
  writeFileSync(secret,'short');expect(()=>fiscalWorkspaceBridge(context(),'unit',f.env)).toThrow();
  writeFileSync(secret,randomUUID()+'\n'+randomUUID());expect(()=>fiscalWorkspaceBridge(context(),'unit',f.env)).toThrow();
  try{fiscalWorkspaceBridge(context(),'unit',f.env);}catch(e){
   expect(String(e)).not.toContain(f.directory);expect(String(e)).not.toContain(f.secrets[0]);
  }
 });
 it('validates multi-unit status and fails closed on duplicated, mismatched or cross-tenant responses',()=>{
  const status={tenantId:'company-a',unitId:null,unitIds:['unit','branch'],enabled:true,environment:'homologation',automaticIssuanceAuthorized:false};
  expect(fiscalStatusView('company-a',status).unitIds).toEqual(['unit','branch']);
  expect(()=>fiscalStatusView('company-b',status)).toThrow();
  expect(()=>fiscalStatusView('company-a',{...status,unitId:'unit'})).toThrow();
  expect(()=>fiscalStatusView('company-a',{...status,unitIds:['unit','unit']})).toThrow();
  expect(()=>fiscalStatusView('company-a',{...status,enabled:false})).toThrow();
  expect(()=>fiscalStatusView('company-a',{...status,unitIds:['../foreign']})).toThrow();
  expect(fiscalStatusView('company-a',{...status,unitId:'unit',unitIds:undefined}).unitIds).toEqual(['unit']);
 });
});

describe('authenticated multi-scope fiscal HTTP transport (synthetic NFCore contract server)',()=>{
 it('uses independent credentials for two companies and two units, denies scope substitution and preserves membership revocation',async()=>{
  const remote=express();remote.use(express.json());
  const nf=await listen(remote),f=registry(nf.origin),outbound:Array<{tenant:string;unit:string;credential:string;path:string}>=[];
  const revoked=new Set<string>();
  remote.post('/v1/fiscal-registry/records/:action',(req,res)=>{
   const tenant=req.get('X-FM-Tenant-Id')!,unit=req.get('X-FM-Unit-Id')!,credential=req.get('X-FM-Workload-Credential-Id')!;
   const index=f.bindings.findIndex(b=>b.tenantId===tenant&&b.unitId===unit&&b.credentialId===credential);
   outbound.push({tenant,unit,credential,path:req.path});
   if(index<0||req.get('Authorization')!=='Bearer '+f.secrets[index]||revoked.has(credential))return void res.sendStatus(403);
   expect(req.get('X-FM-Environment')).toBe('homologation');expect(req.get('X-FM-Host-Namespace')).toBe('fm.vendedor-ia');
   res.set('X-Correlation-Id',req.get('X-Correlation-Id')!);
   res.json(record(tenant,unit,req.body.kind,req.body.external_id,req.params.action==='proposals'?'draft':'approved'));
  });
  const sessions=new SessionService(randomUUID()+randomUUID());
  const memberships=[
   {authUserId:'auth-a',userId:'owner-a',tenantId:'company-a',role:'OWNER',status:'ACTIVE' as 'ACTIVE'|'INACTIVE'},
   {authUserId:'auth-b',userId:'owner-b',tenantId:'company-b',role:'ADMIN',status:'ACTIVE' as 'ACTIVE'|'INACTIVE'},
   {authUserId:'operator',userId:'operator',tenantId:'company-a',role:'OPERATOR',status:'ACTIVE' as 'ACTIVE'|'INACTIVE'},
  ];
  const audits:Array<{tenantId:string;unitId:string;actor:string}>=[];
  const unsupported=async()=>{throw Error('UNUSED_SYNTHETIC_JOURNAL_OPERATION');};
  const journal:WorkspaceJournal={captureReviewSource:unsupported,saveReviewLink:unsupported,approvedReviewLink:unsupported,
   saveCatalogReceipt:async(scope,actor)=>{audits.push({...scope,actor});}};
  const app=express();app.use(express.json());
  app.use('/api/fiscal-governance',createAuthenticationMiddleware(sessions),createTenantAuthorizationMiddleware(new InMemoryTenantMembershipRepository(memberships)),
   createFiscalWorkspaceRouter({scopes:ctx=>fiscalWorkspaceScopes(ctx,f.env),runtime:(ctx,unit)=>{
    const bridge=fiscalWorkspaceBridge(ctx,unit,f.env);
    return new FiscalWorkspaceService({tenantId:ctx.tenantId,unitId:unit},journal,bridge,{prepare:unsupported});
   }}));
  app.use(errorHandler);
  const api=await listen(app);
  const call=async(user:string,tenant:string,path:string,body?:unknown)=>{
   const response=await fetch(api.origin+'/api/fiscal-governance'+path,{method:body?'POST':'GET',headers:{
    cookie:SESSION_COOKIE_NAME+'='+encodeURIComponent(sessions.create({authUserId:user})),
    'x-tenant-id':tenant,'content-type':'application/json','Idempotency-Key':randomUUID()},...(body?{body:JSON.stringify(body)}:{})});
   return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};
  };
  try{
   const statusA=await call('auth-a','company-a','/status'),statusB=await call('auth-b','company-b','/status');
   expect(statusA).toMatchObject({status:200,cache:'no-store',body:{data:{tenantId:'company-a',unitId:null,unitIds:['branch','unit'],enabled:true}}});
   expect(statusB.body.data).toMatchObject({tenantId:'company-b',unitId:'unit',unitIds:['unit']});
   for(const value of [...f.secrets,...f.bindings.flatMap(b=>[b.origin,b.credentialId,b.secretFile]),'company-b'])expect(JSON.stringify(statusA)).not.toContain(value);
   const a=await call('auth-a','company-a','/units/unit/query',{kind:'product',externalId:'same-sku'});
   const branch=await call('auth-a','company-a','/units/branch/query',{kind:'service',externalId:'same-service'});
   const b=await call('auth-b','company-b','/units/unit/query',{kind:'product',externalId:'same-sku'});
   expect([a.status,branch.status,b.status]).toEqual([200,200,200]);
   expect(a.body.data.result.pin).not.toBe(b.body.data.result.pin);
   expect(outbound.map(r=>[r.tenant,r.unit,r.credential])).toEqual(f.bindings.map(r=>[r.tenantId,r.unitId,r.credentialId]));
   const count=outbound.length;
   expect((await call('auth-a','company-b','/status')).status).toBe(403);
   expect((await call('auth-b','company-b','/units/branch/query',{kind:'product',externalId:'same-sku'})).status).toBe(403);
   expect((await call('operator','company-a','/status')).status).toBe(403);
   expect((await call('auth-a','company-a','/units/unit/query',{kind:'product',externalId:'same-sku',tenantId:'company-b'})).status).toBe(400);
   expect(outbound).toHaveLength(count);
   const proposal={kind:'product',externalId:'new-product',expectedVersion:0,expiresAt:expires(),data:{product_id:'p1',profile_version:1}};
   expect((await call('auth-a','company-a','/units/branch/catalog-proposal',proposal)).status).toBe(200);
   expect((await call('auth-b','company-b','/units/unit/catalog-proposal',proposal)).status).toBe(200);
   expect(audits).toEqual([{tenantId:'company-a',unitId:'branch',actor:'owner-a'},{tenantId:'company-b',unitId:'unit',actor:'owner-b'}]);
   revoked.add(f.bindings[2].credentialId);
   const denied=await call('auth-b','company-b','/units/unit/query',{kind:'product',externalId:'same-sku'});
   expect(denied.status).toBe(403);expect(denied.body.error.code).toBe('NFCORE_AUTHORITY_DENIED');
   for(const value of [...f.secrets,...f.bindings.flatMap(x=>[x.credentialId,x.secretFile])])expect(JSON.stringify(denied)).not.toContain(value);
   memberships[0].status='INACTIVE';
   expect((await call('auth-a','company-a','/status')).status).toBe(403);
  }finally{await close(api.server);await close(nf.server);}
 });
 it('blocks a revoked binding between approved-review lookup and the preparation mutation',async()=>{
  const remote=express();remote.use(express.json());
  const nf=await listen(remote),f=registry(nf.origin),paths:string[]=[];
  const scope={tenantId:'company-a',unitId:'unit'},review=record(scope.tenantId,scope.unitId,'review','a'.repeat(64));
  remote.post('/v1/fiscal-registry/records/query',(req,res)=>{
   paths.push(req.path);f.bindings[0].enabled=false;f.save();
   res.set('X-Correlation-Id',req.get('X-Correlation-Id')!).json(review);
  });
  remote.post('/v1/sales/governed-preparations',(req,res)=>{paths.push(req.path);res.sendStatus(500);});
  try{
   const bridge=fiscalWorkspaceBridge(context(),'unit',f.env);
   await expect(bridge.prepareGovernedSale(scope,{documentKind:'nfce',request:{contract_version:GOVERNANCE_CONTRACT,
    source:{tenant_id:scope.tenantId,unit_id:scope.unitId,snapshot_id:review.external_id,fingerprint:'b'.repeat(64),amount_minor:1000,currency:'BRL'},
    review:{external_id:review.external_id,version:review.version,pin:review.pin}}},randomUUID()))
    .rejects.toMatchObject({code:'NFCORE_WORKSPACE_SCOPE_DENIED'});
   expect(paths).toEqual(['/v1/fiscal-registry/records/query']);
  }finally{await close(nf.server);}
 });
 it('rejects stale credentials after rotation and allows only newly resolved credentials',async()=>{
  const remote=express();remote.use(express.json());
  const nf=await listen(remote),f=registry(nf.origin),headers:string[]=[];
  remote.post('/v1/fiscal-registry/records/query',(req,res)=>{
   headers.push(req.get('Authorization')!);res.set('X-Correlation-Id',req.get('X-Correlation-Id')!)
    .json(record('company-a','unit','product',req.body.external_id));
  });
  try{
   const scope={tenantId:'company-a',unitId:'unit'},stale=fiscalWorkspaceBridge(context(),'unit',f.env);
   const replacement=randomUUID()+randomUUID();writeFileSync(f.bindings[0].secretFile,replacement);
   await expect(stale.governedRecord(scope,'product','same-sku')).rejects.toMatchObject({code:'NFCORE_WORKSPACE_BINDING_CHANGED'});
   expect(headers).toEqual([]);
   await fiscalWorkspaceBridge(context(),'unit',f.env).governedRecord(scope,'product','same-sku');
   expect(headers).toEqual(['Bearer '+replacement]);
   f.save(f.bindings.slice(1));
   await expect(stale.governedRecord(scope,'product','same-sku')).rejects.toMatchObject({code:'NFCORE_WORKSPACE_SCOPE_DENIED'});
   expect(headers).toHaveLength(1);
  }finally{await close(nf.server);}
 });
});
