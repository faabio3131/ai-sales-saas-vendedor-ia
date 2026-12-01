import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {randomBytes} from 'node:crypto';
import {chmodSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {
 ATENDE_LICENSE_APPLY_PATH,ATENDE_LICENSE_RECEIPT_PATH,ATENDE_LICENSE_MAX_BYTES,canonicalLicenseJson,
 licenseRequestSignature,parseAtendeLicenseResult,verifyLicenseResponseSignature,
 type AtendeLicenseApplyCommand,type AtendeLicensePath,type AtendeLicenseReceiptQuery,
} from '../src/commandLicense/contract';
import {COMMAND_LICENSE_BASE_PATH,createCommandLicenseRouter} from '../src/commandLicense/router';
import {COMMAND_LICENSE_KEYS_SCHEMA,type CommandLicenseKeyConfig} from '../src/commandLicense/config';
import type {CommandLicenseStore} from '../src/commandLicense/firestoreStore';
import {commandRequestSignature} from '../src/command/security';
import {LICENSE_FIXTURE_NOW,licenseFixtureApplied,licenseFixtureCommand,licenseFixtureReceipt} from './helpers/commandLicenseFixtures';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{await Promise.all(cleanup.splice(0).map(fn=>fn()));vi.restoreAllMocks();});
async function harness(options:{enabled?:'true'|'false'|'unset';store?:CommandLicenseStore;timeout?:number}={}){
 const dir=mkdtempSync(join(tmpdir(),'atende-license-')),secretFile=join(dir,'license.key'),registryFile=join(dir,'license-keys.json'),secret=randomBytes(32).toString('hex');
 writeFileSync(secretFile,secret+'\n',{mode:0o600});
 const command=licenseFixtureCommand(),registry:{schema_version:string;keys:CommandLicenseKeyConfig[]}={schema_version:COMMAND_LICENSE_KEYS_SCHEMA,
  keys:[{keyId:'license_fixture_key',commandTenantId:command.scope.command_tenant_id,commandProductId:command.scope.command_product_id,
   commandSourceId:command.scope.command_source_id,secretFile,enabled:true,expiresAt:'2027-12-01T00:00:00.000Z'}]};
 const save=(value:unknown=registry)=>writeFileSync(registryFile,JSON.stringify(value),{mode:0o600});save();
 const env={COMMAND_LICENSE_KEYS_FILE:registryFile,...(options.enabled==='unset'?{}:{COMMAND_LICENSE_ENABLED:options.enabled??'true'})};
 const store=options.store??{apply:vi.fn(async(input,attempt)=>{attempt.assertCurrentAuthority();return licenseFixtureApplied(input);}),
  receipt:vi.fn(async(query,attempt)=>{attempt.assertCurrentAuthority();return {...licenseFixtureApplied(command),result:'ALREADY_APPLIED' as const,scope:query.scope};})};
 const app=express();app.use(COMMAND_LICENSE_BASE_PATH,createCommandLicenseRouter({env,clock:()=>LICENSE_FIXTURE_NOW,store,requestTimeoutMs:options.timeout}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));rmSync(dir,{recursive:true,force:true});});
 function signed(request:AtendeLicenseApplyCommand|AtendeLicenseReceiptQuery=command,path:AtendeLicensePath=ATENDE_LICENSE_APPLY_PATH,
  options:{raw?:Buffer;headers?:Record<string,string>;timestamp?:number;secret?:string}={}){
  const raw=options.raw??Buffer.from(canonicalLicenseJson(request));
  const identity={tenant:command.scope.command_tenant_id,product:command.scope.command_product_id,source:command.scope.command_source_id,
   keyId:'license_fixture_key',timestamp:String(options.timestamp??Math.floor(LICENSE_FIXTURE_NOW/1000)),nonce:randomBytes(16).toString('hex')};
  const signature=licenseRequestSignature(path,options.secret??secret,identity,raw);
  return {path,raw,identity,headers:{'content-type':'application/json','x-fm-command-tenant':identity.tenant,'x-fm-command-product':identity.product,
   'x-fm-command-source':identity.source,'x-fm-command-key-id':identity.keyId,'x-fm-command-timestamp':identity.timestamp,
   'x-fm-command-nonce':identity.nonce,'x-fm-command-signature':signature,...options.headers}};
 }
 async function send(input=signed(),suffix='',method='POST'){
  const response=await fetch(origin+input.path+suffix,{method,headers:input.headers,...(method==='GET'?{}:{body:new Uint8Array(input.raw).buffer})});
  const raw=Buffer.from(await response.arrayBuffer());return {status:response.status,headers:response.headers,raw,body:JSON.parse(raw.toString())};
 }
 return {dir,secretFile,registryFile,secret,command,registry,save,env,store,signed,send};
}

describe('native Command C04 raw authenticated HTTP boundary',()=>{
 it.each(['false','unset'] as const)('stays disabled for %s and performs no domain lookup',async enabled=>{
  const h=await harness({enabled});expect((await h.send()).status).toBe(404);expect(h.store.apply).not.toHaveBeenCalled();
 });
 it('signs exact apply response bytes and separates ACK receipt lookup from a new application',async()=>{
  const h=await harness(),request=h.signed(),r=await h.send(request);
  expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');
  verifyLicenseResponseSignature(request.path,h.secret,request.identity.nonce,200,r.raw,r.headers.get('x-fm-command-response-signature'));
  const result=parseAtendeLicenseResult(r.raw);expect(result.result).toBe('APPLIED');expect(result.receipt?.command_id).toBe(h.command.command_id);
  const query=h.signed(licenseFixtureReceipt(h.command),ATENDE_LICENSE_RECEIPT_PATH),receipt=await h.send(query);
  verifyLicenseResponseSignature(query.path,h.secret,query.identity.nonce,200,receipt.raw,receipt.headers.get('x-fm-command-response-signature'));
  expect(parseAtendeLicenseResult(receipt.raw).result).toBe('ALREADY_APPLIED');expect(h.store.apply).toHaveBeenCalledTimes(1);expect(h.store.receipt).toHaveBeenCalledTimes(1);
  for(const value of [h.secret,h.secretFile,h.registryFile])expect(r.raw.toString()).not.toContain(value);
 });
 it.each(['tenant','product','source','key-id','signature','nonce','timestamp'])('rejects tampered %s before entering the store',async field=>{
  const h=await harness(),r=await h.send(h.signed(undefined,undefined,{headers:{['x-fm-command-'+field]:'invalid'}}));
  expect(r.status).toBe(401);expect(h.store.apply).not.toHaveBeenCalled();
 });
 it('rejects C08 authority and signing-domain replay even with otherwise identical identity/secret bytes',async()=>{
  const h=await harness(),request=h.signed();
  const signature=commandRequestSignature(h.secret,request.identity,request.raw);
  expect((await h.send({...request,headers:{...request.headers,'x-fm-command-signature':signature}})).status).toBe(401);
  const wrongPath=licenseRequestSignature(ATENDE_LICENSE_RECEIPT_PATH,h.secret,request.identity,request.raw);
  expect((await h.send({...request,headers:{...request.headers,'x-fm-command-signature':wrongPath}})).status).toBe(401);
  h.save({schema_version:'atendevendeia.command.read-bindings.v1',bindings:[]});
  expect((await h.send()).status).toBe(503);expect(h.store.apply).not.toHaveBeenCalled();
 });
 it.each([-301,31])('rejects a timestamp %s seconds outside the admissible window',async offset=>{
  const h=await harness();expect((await h.send(h.signed(undefined,undefined,{timestamp:Math.floor(LICENSE_FIXTURE_NOW/1000)+offset}))).status).toBe(401);expect(h.store.apply).not.toHaveBeenCalled();
 });
 it.each([-300,30])('accepts the inclusive timestamp boundary %s',async offset=>{
  const h=await harness();expect((await h.send(h.signed(undefined,undefined,{timestamp:Math.floor(LICENSE_FIXTURE_NOW/1000)+offset}))).status).toBe(200);
 });
 it('denies a body scope mismatch before any license-domain read',async()=>{
  const h=await harness(),request={...h.command,scope:{...h.command.scope,command_tenant_id:'different'}};
  expect((await h.send(h.signed(request))).status).toBe(401);expect(h.store.apply).not.toHaveBeenCalled();
 });
 it.each(['json_whitespace','invalid_utf8','noncanonical','oversize','content_encoding','wrong_type','query','slash','get'] as const)('bounds the raw request and rejects %s',async reason=>{
  const h=await harness();let request=h.signed(),suffix='',method='POST',expected=400;
  if(reason==='json_whitespace')request=h.signed(undefined,undefined,{raw:Buffer.from(' '+canonicalLicenseJson(h.command))});
  if(reason==='invalid_utf8')request=h.signed(undefined,undefined,{raw:Buffer.from([0xff,0xff])});
  if(reason==='noncanonical')request=h.signed(undefined,undefined,{raw:Buffer.from(JSON.stringify(h.command))});
  if(reason==='oversize'){request=h.signed(undefined,undefined,{raw:Buffer.alloc(ATENDE_LICENSE_MAX_BYTES+1,32)});expected=413;}
  if(reason==='content_encoding')request=h.signed(undefined,undefined,{headers:{'content-encoding':'gzip'}});
  if(reason==='wrong_type')request=h.signed(undefined,undefined,{headers:{'content-type':'text/plain'}});
  if(reason==='query')suffix='?tenant=other';
  if(reason==='slash')suffix='/';
  if(reason==='get'){method='GET';expected=405;}
  const response=await h.send(request,suffix,method);expect(response.status).toBe(expected);expect(h.store.apply).not.toHaveBeenCalled();
 });
 it.each(['public_secret','symlink_secret','public_registry','disabled_key','expired_key','duplicate_key','duplicate_secret'] as const)('fails closed for invalid private credential configuration: %s',async reason=>{
  const h=await harness();
  if(reason==='public_secret')chmodSync(h.secretFile,0o644);
  if(reason==='symlink_secret'){const link=join(h.dir,'linked.key');symlinkSync(h.secretFile,link);h.registry.keys[0].secretFile=link;h.save();}
  if(reason==='public_registry')chmodSync(h.registryFile,0o644);
  if(reason==='disabled_key'){h.registry.keys[0].enabled=false;h.save();}
  if(reason==='expired_key'){h.registry.keys[0].expiresAt=new Date(LICENSE_FIXTURE_NOW).toISOString();h.save();}
  if(reason==='duplicate_key'){h.registry.keys.push({...h.registry.keys[0]});h.save();}
  if(reason==='duplicate_secret'){const other=join(h.dir,'other.key');writeFileSync(other,h.secret,{mode:0o600});h.registry.keys.push({...h.registry.keys[0],keyId:'rotated_key',secretFile:other});h.save();}
  const r=await h.send();expect([401,503]).toContain(r.status);expect(h.store.apply).not.toHaveBeenCalled();
  for(const value of [h.secret,h.dir])expect(r.raw.toString()).not.toContain(value);
 });
 it('signs authenticated schema rejections without inventing a successful ACK',async()=>{
  const h=await harness(),request=h.signed(undefined,undefined,{raw:Buffer.from(canonicalLicenseJson({...h.command,revision:2}))}),response=await h.send(request);
  expect(response.status).toBe(400);expect(response.body.error.code).toBe('ATENDE_LICENSE_SCHEMA_INVALID');
  verifyLicenseResponseSignature(request.path,h.secret,request.identity.nonce,400,response.raw,response.headers.get('x-fm-command-response-signature'));
  expect(h.store.apply).not.toHaveBeenCalled();
 });
 it('enforces an overall deadline and prevents a late store transaction from committing',async()=>{
  let release!:()=>void,committed=false;
  const pause=new Promise<void>(resolve=>{release=resolve;});
  const store:CommandLicenseStore={apply:async(command,attempt)=>{await pause;attempt.assertCurrentAuthority();committed=true;return licenseFixtureApplied(command);},receipt:vi.fn()};
  const h=await harness({store,timeout:5}),response=await h.send();expect(response.status).toBe(503);release();
  await new Promise<void>(resolve=>setImmediate(resolve));expect(committed).toBe(false);
 });
 it('re-reads credential authority inside in-flight work and refuses revoked keys before commit',async()=>{
  let entered!:()=>void,release!:()=>void,committed=false;
  const started=new Promise<void>(resolve=>{entered=resolve;}),pause=new Promise<void>(resolve=>{release=resolve;});
  const store:CommandLicenseStore={apply:async(command,attempt)=>{attempt.assertCurrentAuthority();entered();await pause;attempt.assertCurrentAuthority();committed=true;return licenseFixtureApplied(command);},receipt:vi.fn()};
  const h=await harness({store}),pending=h.send();await started;h.registry.keys[0].enabled=false;h.save();release();
  const response=await pending;expect(response.status).toBe(401);expect(response.headers.get('x-fm-command-response-signature')).toBeNull();expect(committed).toBe(false);
 });
});
