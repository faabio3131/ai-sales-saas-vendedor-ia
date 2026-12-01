import {afterEach,describe,it,expect,vi} from 'vitest';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,chmodSync,symlinkSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {COMMAND_BINDINGS_SCHEMA,COMMAND_READ_PATH,COMMAND_READ_SCHEMA,type CommandReadBindings,type CommandReadNonceStore,type CommandReadRepository} from '../src/command/contracts';
import {createCommandReadRouter} from '../src/command/router';

const now=Date.parse('2026-11-30T12:00:00.000Z');
const subscription=(tenantId:string)=>({id:'sub_'+tenantId,tenantId,planCode:'PRO',status:'ACTIVE',periodStart:'2026-11-01T00:00:00.000Z',periodEnd:'2026-12-01T00:00:00.000Z',updatedAt:'2026-11-20T00:00:00.000Z',email:'private@example.invalid'});
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
class MemoryNonces implements CommandReadNonceStore {
 readonly claims=new Set<string>();
 readonly records:Array<{accepted:number;expires:number}>=[];
 async claim(binding:string,nonce:string,accepted:number,expires:number){const key=binding+nonce;if(this.claims.has(key))return false;this.claims.add(key);this.records.push({accepted,expires});return true;}
}
async function harness(options:{enabled?:string;repository?:CommandReadRepository;nonceStore?:CommandReadNonceStore;timeout?:number}={}){
 const dir=mkdtempSync(join(tmpdir(),'command-read-')),config=join(dir,'bindings.json'),secretA=randomBytes(32).toString('hex'),secretB=randomBytes(32).toString('hex'),secretUsage=randomBytes(32).toString('hex'),fileA=join(dir,'alpha.key'),fileB=join(dir,'beta.key'),fileUsage=join(dir,'alpha-usage.key');
 writeFileSync(fileA,secretA+'\n',{mode:0o600});writeFileSync(fileB,secretB,{mode:0o600});writeFileSync(fileUsage,secretUsage,{mode:0o600});
 const registry:CommandReadBindings={schema_version:COMMAND_BINDINGS_SCHEMA,bindings:[
  {keyId:'key_alpha',commandTenantId:'fm_alpha',commandProductId:'product_alpha',commandSourceId:'source_alpha',localTenantIds:['local_alpha'],secretFile:fileA,enabled:true,expiresAt:'2026-12-31T00:00:00.000Z',kinds:['health','commercial']},
  {keyId:'key_beta',commandTenantId:'fm_beta',commandProductId:'product_beta',commandSourceId:'source_beta',localTenantIds:['local_beta'],secretFile:fileB,enabled:true,expiresAt:'2026-12-31T00:00:00.000Z',kinds:['health','commercial']},
  {keyId:'key_alpha_usage',commandTenantId:'fm_alpha',commandProductId:'product_alpha',commandSourceId:'source_alpha_usage',localTenantIds:['local_alpha'],secretFile:fileUsage,enabled:true,expiresAt:'2026-12-31T00:00:00.000Z',kinds:['health','usage']},
 ]};
 const save=(value:unknown=registry)=>writeFileSync(config,JSON.stringify(value),{mode:0o600});save();
 const env={COMMAND_READ_ENABLED:options.enabled??'true',COMMAND_READ_BINDINGS_FILE:config},nonces=options.nonceStore??new MemoryNonces();
 const repo=options.repository??{subscriptions:vi.fn(async(ids:readonly string[])=>ids.map(tenantId=>({tenantId,subscription:subscription(tenantId)}))),usage:vi.fn(async()=>[])};
 let clock=now;
 const app=express();app.use(COMMAND_READ_PATH,createCommandReadRouter({env,clock:()=>clock,repository:repo,nonceStore:nonces,readTimeoutMs:options.timeout}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+COMMAND_READ_PATH;
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));rmSync(dir,{recursive:true,force:true});});
 function signed(body:unknown={schema_version:COMMAND_READ_SCHEMA,kind:'commercial'},opts:{binding?:number;timestamp?:number;nonce?:string;secret?:string;raw?:Buffer;headers?:Record<string,string>}={}){
  const b=registry.bindings[opts.binding??0],raw=opts.raw??Buffer.from(JSON.stringify(body)),nonce=opts.nonce??randomBytes(16).toString('hex'),timestamp=String(opts.timestamp??Math.floor(clock/1000)),secret=opts.secret??[secretA,secretB,secretUsage][opts.binding??0];
  const values=[b.commandTenantId,b.commandProductId,b.commandSourceId,b.keyId,timestamp,nonce],digest=createHash('sha256').update(raw).digest('hex');
  const signature=createHmac('sha256',Buffer.from(secret,'utf8')).update(['ATENDEVENDEIA-COMMAND-READ-V1','POST',COMMAND_READ_PATH,...values,digest].join('\n'),'utf8').digest('hex');
  return {raw,nonce,headers:{'content-type':'application/json','x-fm-command-tenant':values[0],'x-fm-command-product':values[1],'x-fm-command-source':values[2],'x-fm-command-key-id':values[3],'x-fm-command-timestamp':timestamp,'x-fm-command-nonce':nonce,'x-fm-command-signature':signature,...opts.headers}};
 }
 async function send(input= signed(),path=url,method='POST'){
  const response=await fetch(path,{method,headers:input.headers,...(method==='GET'?{}:{body:new Uint8Array(input.raw).buffer})}),raw=Buffer.from(await response.arrayBuffer());
  return {status:response.status,headers:response.headers,raw,body:JSON.parse(raw.toString('utf8')) as any};
 }
 return {dir,config,fileA,fileB,fileUsage,secretA,secretB,secretUsage,registry,save,env,repo,nonces,url,signed,send,setTime:(value:number)=>{clock=value;}};
}

describe('Command C08 exact-scope authenticated read endpoint',()=>{
 it('is disabled by default and does not touch either storage boundary',async()=>{
  const repo={subscriptions:vi.fn(),usage:vi.fn()},nonces={claim:vi.fn()},h=await harness({enabled:'false',repository:repo,nonceStore:nonces});
  expect((await h.send()).status).toBe(404);expect(nonces.claim).not.toHaveBeenCalled();expect(repo.subscriptions).not.toHaveBeenCalled();
 });
 it('signs exact successful response bytes and exports only the bound local account',async()=>{
  const h=await harness(),request=h.signed(),r=await h.send(request);
  expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');
  expect(r.body).toMatchObject({schema_version:'atendevendeia.command.read-response.v1',kind:'commercial',scope:{command_tenant_id:'fm_alpha',command_product_id:'product_alpha',command_source_id:'source_alpha'},request_nonce:request.nonce,as_of:new Date(now).toISOString()});
  expect(r.body.data.customers).toEqual([{external_id:'local_alpha',kind:'LOCAL_TENANT'}]);
  expect(r.headers.get('x-fm-command-response-signature')).toBe(createHmac('sha256',h.secretA).update(['ATENDEVENDEIA-COMMAND-READ-RESPONSE-V1',request.nonce,'200',createHash('sha256').update(r.raw).digest('hex')].join('\n')).digest('hex'));
  for(const value of [h.secretA,h.secretB,h.secretUsage,h.dir,'private@example.invalid','local_beta'])expect(r.raw.toString()).not.toContain(value);
  const other=await h.send(h.signed(undefined,{binding:1}));expect(other.status).toBe(200);expect(other.body.data.customers).toEqual([{external_id:'local_beta',kind:'LOCAL_TENANT'}]);expect(other.raw.toString()).not.toContain('local_alpha');
 });
 it('authenticates health through the durable nonce port without asserting external providers are ready',async()=>{
  const h=await harness(),r=await h.send(h.signed({schema_version:COMMAND_READ_SCHEMA,kind:'health'}));
  expect(r.status).toBe(200);expect(r.body.data).toEqual({status:'ok',product_code:'ATENDEVENDEIA',read_only:true,capabilities:['commercial','health']});
  expect((h.nonces as MemoryNonces).claims.size).toBe(1);expect(h.repo.subscriptions).not.toHaveBeenCalled();
 });
 it('accepts signed usage windows and reports recorded events independently of commercial quota',async()=>{
  const h=await harness(),r=await h.send(h.signed({schema_version:COMMAND_READ_SCHEMA,kind:'usage',window_days:31},{binding:2}));
  expect(r.status).toBe(200);expect(r.body.data).toMatchObject({window_days:31,metering:'RECORDED_EVENTS_ONLY',quota_enforcement:'NOT_INTEGRATED'});
  const standard=await h.send(h.signed({schema_version:COMMAND_READ_SCHEMA,kind:'usage'},{binding:2}));expect(standard.body.data.window_days).toBe(7);
  const health=await h.send(h.signed({schema_version:COMMAND_READ_SCHEMA,kind:'health'},{binding:2}));expect(health.body.data.capabilities).toEqual(['health','usage']);
 });
 it.each([{binding:0,kind:'usage'},{binding:1,kind:'usage'},{binding:2,kind:'commercial'}])('denies correctly signed kind outside its binding: %j',async({binding,kind})=>{
  const h=await harness(),r=await h.send(h.signed({schema_version:COMMAND_READ_SCHEMA,kind},{binding}));
  expect(r.status).toBe(403);expect(r.body.error.code).toBe('COMMAND_READ_SCOPE_DENIED');expect((h.nonces as MemoryNonces).claims.size).toBe(0);
 });
 it.each(['tenant','product','source','key-id','signature','nonce','timestamp'])('denies a changed %s header before any source read',async field=>{
  const h=await harness(),r=await h.send(h.signed(undefined,{headers:{['x-fm-command-'+field]:'wrong'}}));
  expect(r.status).toBe(401);expect(h.repo.subscriptions).not.toHaveBeenCalled();expect((h.nonces as MemoryNonces).claims.size).toBe(0);
 });
 it('denies a different binding, raw-body tampering and a second key used on the first scope',async()=>{
  const h=await harness(),good=h.signed();
  expect((await h.send({...good,raw:Buffer.from(JSON.stringify({schema_version:COMMAND_READ_SCHEMA,kind:'health'}))})).status).toBe(401);
  expect((await h.send(h.signed(undefined,{secret:h.secretB}))).status).toBe(401);
  const other=h.signed(undefined,{binding:1});expect((await h.send({...other,headers:{...other.headers,'x-fm-command-source':'source_alpha'}})).status).toBe(401);
 });
 it.each([-301,31])('denies timestamp outside the exact window (%s seconds)',async offset=>{
  const h=await harness();expect((await h.send(h.signed(undefined,{timestamp:Math.floor(now/1000)+offset}))).status).toBe(401);
 });
 it.each([-300,30])('accepts timestamp boundary (%s seconds) and retains nonce past its validity',async offset=>{
  const h=await harness();expect((await h.send(h.signed(undefined,{timestamp:Math.floor(now/1000)+offset}))).status).toBe(200);
  expect((h.nonces as MemoryNonces).records[0].expires).toBeGreaterThanOrEqual(now+330000);
 });
 it('allows one concurrent request and denies replay independently of nonce TTL cleanup',async()=>{
  const h=await harness(),request=h.signed(),responses=await Promise.all(Array.from({length:6},()=>h.send(request)));
  expect(responses.filter(r=>r.status===200)).toHaveLength(1);expect(responses.filter(r=>r.status===409)).toHaveLength(5);expect(h.repo.subscriptions).toHaveBeenCalledTimes(1);
  h.setTime(now+600000);const replay=await h.send(h.signed(undefined,{nonce:request.nonce}));expect(replay.status).toBe(409);
 });
 it.each([
  {},{schema_version:'other',kind:'commercial'},{schema_version:COMMAND_READ_SCHEMA,kind:'billing'},
  {schema_version:COMMAND_READ_SCHEMA,kind:'commercial',tenantId:'local_beta'},
  {schema_version:COMMAND_READ_SCHEMA,kind:'commercial',window_days:7},
  {schema_version:COMMAND_READ_SCHEMA,kind:'usage',window_days:32},
  {schema_version:COMMAND_READ_SCHEMA,kind:'usage',window_days:1.5},
  {schema_version:COMMAND_READ_SCHEMA,kind:'usage',window_days:null},
 ])('rejects strict contract violation %j',async body=>{
  const h=await harness(),r=await h.send(h.signed(body));expect(r.status).toBe(400);expect(r.body.error.code).toBe('COMMAND_READ_BODY_INVALID');
 });
 it('rejects malformed UTF-8, oversized bodies, query paths, GET and unsupported content types',async()=>{
  const h=await harness();expect((await h.send(h.signed(undefined,{raw:Buffer.from([0xff,0xff])}))).status).toBe(400);
  expect((await h.send(h.signed(undefined,{raw:Buffer.alloc(2050,65)}))).status).toBe(413);
  expect((await h.send(h.signed(),h.url+'?tenantId=local_beta')).status).toBe(400);
  expect((await h.send(h.signed(),h.url,'GET')).status).toBe(405);
  expect((await h.send(h.signed(undefined,{headers:{'content-type':'text/plain'}}))).status).toBe(400);
 });
 it.each(['disabled','expired','rotated','scope'])('rechecks %s binding before returning any authenticated result',async mutation=>{
  let change=()=>{};const repo={subscriptions:async(ids:readonly string[])=>{change();return ids.map(tenantId=>({tenantId,subscription:subscription(tenantId)}));},usage:async()=>[]};
  const h=await harness({repository:repo});change=()=>{
   if(mutation==='rotated')writeFileSync(h.fileA,randomBytes(32).toString('hex'));
   else{const x=JSON.parse(readFileSync(h.config,'utf8'));if(mutation==='disabled')x.bindings[0].enabled=false;if(mutation==='expired')x.bindings[0].expiresAt='2026-11-30T11:59:00.000Z';if(mutation==='scope')x.bindings[0].localTenantIds=['local_beta'];h.save(x);}
  };
  const r=await h.send();expect(r.status).toBe(401);expect(r.headers.has('x-fm-command-response-signature')).toBe(false);expect(r.body.data).toBeUndefined();expect(r.raw.toString()).not.toContain('local_alpha');
 });
 it.each(['disabled','expired'])('denies an initially %s binding',async mutation=>{
  const h=await harness(),x=JSON.parse(readFileSync(h.config,'utf8'));if(mutation==='disabled')x.bindings[0].enabled=false;else x.bindings[0].expiresAt='2026-11-30T11:59:00.000Z';h.save(x);expect((await h.send()).status).toBe(401);
 });
 it.each(['duplicate-key','duplicate-scope','duplicate-file','duplicate-secret','duplicate-domain-secret','duplicate-tenant','unknown-kind','both-domains','no-health','health-only','unknown-key','schema'])('rejects unsafe registry %s',async mutation=>{
  const h=await harness(),x=JSON.parse(readFileSync(h.config,'utf8'));
  if(mutation==='duplicate-key')x.bindings[1].keyId=x.bindings[0].keyId;
  if(mutation==='duplicate-scope')for(const key of ['commandTenantId','commandProductId','commandSourceId'])x.bindings[1][key]=x.bindings[0][key];
  if(mutation==='duplicate-file')x.bindings[1].secretFile=x.bindings[0].secretFile;
  if(mutation==='duplicate-secret')writeFileSync(h.fileB,h.secretA);
  if(mutation==='duplicate-domain-secret')writeFileSync(h.fileUsage,h.secretA);
  if(mutation==='duplicate-tenant')x.bindings[0].localTenantIds=['local_alpha','local_alpha'];
  if(mutation==='unknown-kind')x.bindings[0].kinds=['mutate'];
  if(mutation==='both-domains')x.bindings[0].kinds=['health','commercial','usage'];
  if(mutation==='no-health')x.bindings[0].kinds=['commercial','usage'];
  if(mutation==='health-only')x.bindings[0].kinds=['health'];
  if(mutation==='unknown-key')x.bindings[0].extra='private';
  if(mutation==='schema')x.schema_version='other';h.save(x);
  const r=await h.send();expect(r.status).toBe(503);expect(r.body).toEqual({ok:false,error:{code:'COMMAND_READ_CONFIGURATION_INVALID'}});expect(r.raw.toString()).not.toContain(h.dir);
 });
 it.each(['registry-mode','secret-mode','secret-symlink','registry-symlink','hardlink','secret-size','registry-size','malformed-json'])('denies unsafe private file: %s',async kind=>{
  const h=await harness();
  if(kind==='registry-mode')chmodSync(h.config,0o644);
  if(kind==='secret-mode')chmodSync(h.fileA,0o644);
  if(kind==='secret-symlink'){const alias=join(h.dir,'alias.key');symlinkSync(h.fileA,alias);const x=JSON.parse(readFileSync(h.config,'utf8'));x.bindings[0].secretFile=alias;h.save(x);}
  if(kind==='registry-symlink'){const alias=join(h.dir,'alias.json');symlinkSync(h.config,alias);h.env.COMMAND_READ_BINDINGS_FILE=alias;}
  if(kind==='hardlink')linkSync(h.fileA,join(h.dir,'other.key'));
  if(kind==='secret-size')writeFileSync(h.fileA,Buffer.alloc(4098,65));
  if(kind==='registry-size')writeFileSync(h.config,Buffer.alloc(256*1024+1,65));
  if(kind==='malformed-json')writeFileSync(h.config,'{secret');
  const r=await h.send();expect(r.status).toBe(503);expect(r.body.error.code).toBe('COMMAND_READ_CONFIGURATION_INVALID');expect(r.raw.toString()).not.toContain(h.dir);
 });
 it('sanitizes storage failure and source exceptions without returning signed partial or zero data',async()=>{
  const h=await harness({repository:{subscriptions:async()=>{throw Error('SECRET_DATABASE_URI');},usage:async()=>{throw Error('SECRET_DATABASE_URI');}}});
  for(const kind of ['commercial','usage']){const r=await h.send(h.signed({schema_version:COMMAND_READ_SCHEMA,kind},{binding:kind==='usage'?2:0}));expect(r.status).toBe(503);expect(r.body).toEqual({ok:false,error:{code:'COMMAND_READ_UNAVAILABLE'}});expect(r.headers.has('x-fm-command-response-signature')).toBe(false);}
  const failed=await harness({nonceStore:{claim:async()=>{throw Error('SECRET_STORAGE_URI');}}});expect((await failed.send()).body).toEqual({ok:false,error:{code:'COMMAND_READ_UNAVAILABLE'}});
 });
 it('bounds source reads and nonce claims, and never starts a source read after a late claim',async()=>{
  const stalled=await harness({timeout:15,repository:{subscriptions:()=>new Promise(()=>{}),usage:async()=>[]}});expect((await stalled.send()).status).toBe(503);
  let release!:(value:boolean)=>void;const nonceStore={claim:()=>new Promise<boolean>(resolve=>{release=resolve;})},repo={subscriptions:vi.fn(async()=>[]),usage:vi.fn(async()=>[])};
  const h=await harness({timeout:15,repository:repo,nonceStore});expect((await h.send()).status).toBe(503);release(true);await new Promise(resolve=>setTimeout(resolve,5));expect(repo.subscriptions).not.toHaveBeenCalled();
 });
});
