import {afterEach,describe,it,expect,vi} from 'vitest';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
 COMMAND_LICENSE_APPLY_PATH,COMMAND_LICENSE_RECEIPT_PATH,COMMAND_LICENSE_BINDINGS_SCHEMA,
 commandLicenseSha256,commandLicenseRequestSignature,commandLicenseResponseSignature,
 type CommandLicenseApplyRequest,type CommandLicenseTransitionRequest,type CommandLicenseReceiptRequest,type CommandLicensePrincipal,type CommandLicenseKind,type CommandLicenseIdentity,type CommandLicenseScope,
} from '../src/command/licenseContract';
import {createCommandLicenseRouter} from '../src/command/licenseRouter';
import {evaluateLicenseApply,evaluateLicenseTransition,evaluateLicenseReceipt,type CommandLicenseRepository,type CommandLicenseNonceStore,type CommandLicenseSnapshot,type CommandLicenseWriteBinding} from '../src/command/licenseDomain';
import {commandLicenseInboxId} from '../src/command/licenseFirestore';
import {licenseNow,licenseScope,licenseRequest,licenseReceiptRequest,licenseEmptySnapshot,licenseTransition,lifecyclePolicy} from './commandLicenseSupport';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
class MemoryNonces implements CommandLicenseNonceStore {
 readonly values=new Set<string>();onClaim?:()=>Promise<void>|void;
 async claim(id:string,nonce:string){const key=id+':'+nonce;if(this.values.has(key))return false;this.values.add(key);await this.onClaim?.();return true;}
}
class MemoryRepository implements CommandLicenseRepository {
 readonly tenants=new Map<string,CommandLicenseSnapshot>();readonly receipts=new Map<string,unknown>();writes=0;
 constructor(scopes:CommandLicenseScope[]){for(const scope of scopes)this.tenants.set(scope.local_tenant_id,licenseEmptySnapshot(structuredClone(scope)));}
 private snapshot(scope:CommandLicenseScope,id:string){const source=this.tenants.get(scope.local_tenant_id)??{tenant:null,binding:null,state:null,subscription:null,receipt:null,adoption:null};return {...source,receipt:this.receipts.get(commandLicenseInboxId(scope,id))??null};}
 async apply(request:CommandLicenseApplyRequest,principal:CommandLicensePrincipal,hash:string,now:number){const snapshot=this.snapshot(request.scope,request.command_id),decision=evaluateLicenseApply(snapshot,request,principal,hash,now);if(decision.mutation){this.writes++;this.tenants.set(request.scope.local_tenant_id,{...snapshot,subscription:decision.mutation.subscription,state:decision.mutation.state,receipt:null,adoption:decision.mutation.adoption??snapshot.adoption});this.receipts.set(commandLicenseInboxId(request.scope,request.command_id),decision.mutation.receipt);}return decision.result;}
 async transition(request:CommandLicenseTransitionRequest,principal:CommandLicensePrincipal,hash:string,now:number){const snapshot=this.snapshot(request.scope,request.command_id),decision=evaluateLicenseTransition(snapshot,request,principal,hash,now);if(decision.mutation){this.writes++;this.tenants.set(request.scope.local_tenant_id,{...snapshot,subscription:decision.mutation.subscription,state:decision.mutation.state,binding:decision.mutation.binding??snapshot.binding,receipt:null});this.receipts.set(commandLicenseInboxId(request.scope,request.command_id),decision.mutation.receipt);}return decision.result;}
 async receipt(request:CommandLicenseReceiptRequest,principal:CommandLicensePrincipal,now:number){return evaluateLicenseReceipt(this.snapshot(request.scope,request.command_id),request,principal,now);}
}
async function harness(options:{enabled?:boolean;timeout?:number;repository?:CommandLicenseRepository;nonces?:MemoryNonces}={}){
 const directory=mkdtempSync(join(tmpdir(),'c04-router-')),config=join(directory,'registry.json'),keyFile=join(directory,'license.key'),secret=randomBytes(32).toString('hex'),scope=licenseScope(),other=licenseScope('license_beta');
 const registry={schema_version:COMMAND_LICENSE_BINDINGS_SCHEMA,bindings:[{keyId:'license_key_fixture',commandTenantId:scope.command_tenant_id,commandProductId:scope.command_product_id,commandSourceId:scope.command_source_id,generation:1,enabled:true,expiresAt:'2027-12-31T00:00:00.000Z',secretFile:keyFile}]};
 writeFileSync(keyFile,secret,{mode:0o600});const save=()=>writeFileSync(config,JSON.stringify(registry),{mode:0o600});save();
 const env={COMMAND_LICENSE_ENABLED:options.enabled===false?'false':'true',COMMAND_LICENSE_BINDINGS_FILE:config},memory=new MemoryRepository([scope,other]),repository:CommandLicenseRepository=options.repository??memory,nonces=options.nonces??new MemoryNonces();
 const originalApply=repository.apply.bind(repository),applySpy=vi.spyOn(repository,'apply'),receiptSpy=vi.spyOn(repository,'receipt'),nonceSpy=vi.spyOn(nonces,'claim');
 const app=express();app.use('/internal/v1/command/licenses',createCommandLicenseRouter({env,clock:()=>licenseNow,repository,nonceStore:nonces,timeoutMs:options.timeout}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));rmSync(directory,{recursive:true,force:true});});
 const request=licenseRequest(structuredClone(scope));
 function signed(body:unknown=request,options:{kind?:CommandLicenseKind;nonce?:string;timestamp?:number;raw?:Buffer;identity?:Partial<CommandLicenseIdentity>;signature?:string}={}){
  const kind=options.kind??'apply',raw=options.raw??Buffer.from(JSON.stringify(body),'utf8'),identity={tenant:scope.command_tenant_id,product:scope.command_product_id,source:scope.command_source_id,keyId:'license_key_fixture',generation:registry.bindings[0].generation,timestamp:String(options.timestamp??Math.floor(licenseNow/1000)),nonce:options.nonce??randomBytes(16).toString('hex'),...options.identity};
  const signature=options.signature??commandLicenseRequestSignature(secret,kind,identity,raw);
  return {kind,raw,identity,headers:{'content-type':'application/json','x-fm-command-tenant':identity.tenant,'x-fm-command-product':identity.product,'x-fm-command-source':identity.source,'x-fm-command-key-id':identity.keyId,'x-fm-command-generation':String(identity.generation),'x-fm-command-timestamp':identity.timestamp,'x-fm-command-nonce':identity.nonce,'x-fm-command-signature':signature}};
 }
 async function send(input=signed(),options:{path?:string;method?:string;headers?:Record<string,string>}={}){
  const method=options.method??'POST',path=options.path??(input.kind==='apply'?COMMAND_LICENSE_APPLY_PATH:COMMAND_LICENSE_RECEIPT_PATH),response=await fetch(origin+path,{method,headers:{...input.headers,...options.headers},...(method==='GET'?{}:{body:new Uint8Array(input.raw).buffer})}),raw=Buffer.from(await response.arrayBuffer());
  return {status:response.status,headers:response.headers,raw,body:JSON.parse(raw.toString('utf8'))};
 }
 return {directory,config,keyFile,secret,registry,save,env,memory,repository,nonces,scope,other,request,signed,send,applySpy,receiptSpy,nonceSpy,originalApply};
}

describe('C04 signed HTTP boundary',()=>{
 it('is disabled without touching nonce or domain storage',async()=>{const h=await harness({enabled:false});expect((await h.send()).status).toBe(404);expect(h.nonceSpy).not.toHaveBeenCalled();expect(h.applySpy).not.toHaveBeenCalled();});
 it('authenticates apply and exact receipt responses and never creates rights twice',async()=>{
  const h=await harness(),input=h.signed(),applied=await h.send(input);expect(applied.status).toBe(200);expect(applied.headers.get('cache-control')).toBe('no-store');
  expect(applied.headers.get('x-fm-command-response-signature')).toBe(commandLicenseResponseSignature(h.secret,'apply',input.identity.nonce,200,applied.raw));
  expect(applied.body).toMatchObject({kind:'apply',command_id:h.request.command_id,request_nonce:input.identity.nonce,scope:h.scope,data:{outcome:'APPLIED',receipt:{body_sha256:commandLicenseSha256(input.raw)}}});
  const duplicate=await h.send(h.signed());expect(duplicate.body.data.outcome).toBe('ALREADY_APPLIED');expect(h.memory.writes).toBe(1);
  const receiptInput=h.signed(licenseReceiptRequest(h.request),{kind:'receipt'}),receipt=await h.send(receiptInput);expect(receipt.body.data).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{command_id:h.request.command_id}});expect(receipt.headers.get('x-fm-command-response-signature')).toBe(commandLicenseResponseSignature(h.secret,'receipt',receiptInput.identity.nonce,200,receipt.raw));
  for(const value of [h.secret,h.directory])expect(applied.raw.toString()).not.toContain(value);
 });
 it('C06 signed refund revocation requires local policy and retains exact receipt idempotency',async()=>{
  const h=await harness(),initial=await h.send(),request=licenseTransition(h.request,initial.body.data,'REFUND_REVOKE',licenseNow);
  expect((await h.send(h.signed(request))).status).toBe(403);expect(h.memory.writes).toBe(1);
  const binding=h.memory.tenants.get(h.scope.local_tenant_id)!.binding as CommandLicenseWriteBinding;binding.lifecyclePolicy=lifecyclePolicy();binding.version++;
  const response=await h.send(h.signed(request));expect(response.status).toBe(200);expect(response.body.data).toMatchObject({outcome:'APPLIED',receipt:{revision:2}});
  expect((await h.send(h.signed(request))).body.data.outcome).toBe('ALREADY_APPLIED');expect(h.memory.writes).toBe(2);
  expect(h.memory.tenants.get(h.scope.local_tenant_id)!.subscription).toMatchObject({status:'CANCELLED'});
 });
 it('permits an independently bound tenant and rejects a crossed customer/tenant binding',async()=>{
  const h=await harness(),other=licenseRequest(h.other);expect((await h.send(h.signed(other))).status).toBe(200);
  const crossed={...h.request,scope:{...h.scope,local_tenant_id:h.other.local_tenant_id}};expect((await h.send(h.signed(crossed))).status).toBe(403);expect(h.memory.writes).toBe(1);
  const source={...h.request,scope:{...h.scope,command_source_id:'wrong_source'}};const before=h.applySpy.mock.calls.length;expect((await h.send(h.signed(source))).status).toBe(403);expect(h.applySpy.mock.calls).toHaveLength(before);
 });
 it('does not promote C08 signatures or unconfigured read keys to license authority',async()=>{
  const h=await harness(),raw=Buffer.from(JSON.stringify(h.request)),identity=h.signed().identity;
  const signature=createHmac('sha256',h.secret).update(['ATENDEVENDEIA-COMMAND-READ-V1','POST','/internal/v1/command/read',identity.tenant,identity.product,identity.source,identity.keyId,identity.timestamp,identity.nonce,commandLicenseSha256(raw)].join('\n')).digest('hex');
  expect((await h.send(h.signed(h.request,{identity,signature}))).status).toBe(401);expect((await h.send(h.signed(h.request,{identity:{keyId:'read_key_fixture'}}))).status).toBe(401);expect(h.nonceSpy).not.toHaveBeenCalled();
 });
 it.each([-301,31])('denies timestamp outside the window (%s) before persistence',async offset=>{const h=await harness();expect((await h.send(h.signed(h.request,{timestamp:Math.floor(licenseNow/1000)+offset}))).status).toBe(401);expect(h.nonceSpy).not.toHaveBeenCalled();});
 it.each([-300,30])('preserves the inclusive authenticated timestamp boundary (%s)',async offset=>{const h=await harness();expect((await h.send(h.signed(h.request,{timestamp:Math.floor(licenseNow/1000)+offset}))).status).toBe(200);expect(h.memory.writes).toBe(1);});
 it('reserves one nonce across concurrent requests and signs only authenticated replay failures',async()=>{
  const h=await harness(),input=h.signed(),responses=await Promise.all(Array.from({length:5},()=>h.send(input)));expect(responses.filter(r=>r.status===200)).toHaveLength(1);expect(responses.filter(r=>r.status===409)).toHaveLength(4);expect(h.applySpy).toHaveBeenCalledTimes(1);
  for(const r of responses.filter(x=>x.status===409)){expect(r.body.error.code).toBe('COMMAND_LICENSE_REPLAY_DENIED');expect(r.headers.get('x-fm-command-response-signature')).toBe(commandLicenseResponseSignature(h.secret,'apply',input.identity.nonce,409,r.raw));}
 });
 it('keeps a captured nonce consumed after a same-key generation rotation',async()=>{
  const h=await harness(),captured=h.signed();expect((await h.send(captured)).status).toBe(200);
  h.registry.bindings[0].generation=2;h.save();
  const binding=h.memory.tenants.get(h.scope.local_tenant_id)!.binding as CommandLicenseWriteBinding;binding.generation=2;binding.version++;
  const replay=await h.send(captured);expect(replay.status).toBe(401);expect(h.applySpy).toHaveBeenCalledTimes(1);
  const resigned=await h.send(h.signed(h.request,{nonce:captured.identity.nonce}));expect(resigned.status).toBe(409);expect(resigned.body.error.code).toBe('COMMAND_LICENSE_REPLAY_DENIED');
  const fresh=await h.send(h.signed());expect(fresh.status).toBe(200);expect(fresh.body.data.outcome).toBe('ALREADY_APPLIED');expect(h.memory.writes).toBe(1);
 });
 it('rejects an unconsumed envelope from a revoked generation after reactivation',async()=>{
  const h=await harness(),captured=h.signed();
  const binding=h.memory.tenants.get(h.scope.local_tenant_id)!.binding as CommandLicenseWriteBinding;
  binding.enabled=false;binding.version++;
  h.registry.bindings[0].generation=2;h.save();binding.generation=2;binding.enabled=true;binding.version++;
  expect((await h.send(captured)).status).toBe(401);expect(h.nonceSpy).not.toHaveBeenCalled();expect(h.memory.writes).toBe(0);
  expect((await h.send(h.signed())).status).toBe(200);expect(h.memory.writes).toBe(1);
 });
 it('returns an authenticated conflict for same command id with changed immutable bytes',async()=>{
  const h=await harness();await h.send();const changed={...h.request,settlement_reference:{...h.request.settlement_reference,decision_id:'changed_decision'}};
  const input=h.signed(changed),result=await h.send(input);expect(result.status).toBe(409);expect(result.body.error.code).toBe('COMMAND_LICENSE_IDEMPOTENCY_CONFLICT');expect(h.memory.writes).toBe(1);expect(result.headers.get('x-fm-command-response-signature')).toBe(commandLicenseResponseSignature(h.secret,'apply',input.identity.nonce,409,result.raw));
 });
 it.each(['duplicate-key','unknown-key','legacy-product','invalid-utf8'])('rejects signed %s payload before reserving any nonce',async kind=>{
  const h=await harness();let raw=Buffer.from(JSON.stringify(h.request));if(kind==='duplicate-key')raw=Buffer.from(raw.toString().replace('"revision":1','"revision":1,"revision":1'));if(kind==='unknown-key')raw=Buffer.from(JSON.stringify({...h.request,role:'OWNER'}));if(kind==='legacy-product')raw=Buffer.from(JSON.stringify({...h.request,product_code:'VENDEATENDEIA'}));if(kind==='invalid-utf8')raw=Buffer.from([0xff,0xff]);
  expect((await h.send(h.signed(h.request,{raw}))).status).toBe(400);expect(h.nonceSpy).not.toHaveBeenCalled();expect(h.applySpy).not.toHaveBeenCalled();
 });
 it('enforces exact path, method, media type and size',async()=>{
  const h=await harness();expect((await h.send(h.signed(),{path:COMMAND_LICENSE_APPLY_PATH+'?tenant=other'})).status).toBe(400);expect((await h.send(h.signed(),{path:COMMAND_LICENSE_APPLY_PATH+'/'})).status).toBe(400);expect((await h.send(h.signed(),{method:'GET'})).status).toBe(405);expect((await h.send(h.signed(),{headers:{'content-type':'text/plain'}})).status).toBe(400);expect((await h.send(h.signed(),{headers:{'content-encoding':'gzip'}})).status).toBe(400);expect((await h.send(h.signed(h.request,{raw:Buffer.alloc(16385,65)}))).status).toBe(413);expect(h.applySpy).not.toHaveBeenCalled();
 });
 it.each(['durable-revoked','generation'])('requires the current durable %s binding after HMAC authentication',async kind=>{
  const h=await harness(),snapshot=h.memory.tenants.get(h.scope.local_tenant_id)!;
  if(kind==='durable-revoked')(snapshot.binding as CommandLicenseWriteBinding).enabled=false;else{h.registry.bindings[0].generation=2;h.save();}
  const input=h.signed(),result=await h.send(input);expect(result.status).toBe(403);expect(result.body.error.code).toBe('COMMAND_LICENSE_SCOPE_DENIED');expect(h.memory.writes).toBe(0);
 });
 it('rechecks the issuer after nonce storage before starting a mutation',async()=>{
  const h=await harness();h.nonces.onClaim=()=>{h.env.COMMAND_LICENSE_ENABLED='false';};const result=await h.send();expect(result.status).toBe(404);expect(h.applySpy).not.toHaveBeenCalled();expect(result.headers.has('x-fm-command-response-signature')).toBe(false);
 });
 it('withholds a receipt when the private issuer authority changes during the domain operation',async()=>{
  const h=await harness();h.applySpy.mockImplementationOnce(async(...args)=>{const result=await h.originalApply(...args);h.registry.bindings[0].enabled=false;h.save();return result;});
  const result=await h.send();expect(result.status).toBe(401);expect(result.body.data).toBeUndefined();expect(result.headers.has('x-fm-command-response-signature')).toBe(false);expect(h.memory.writes).toBe(1);
 });
 it('reports a lost/delayed ACK as unavailable and recovers the exact durable result',async()=>{
  const h=await harness({timeout:10});h.applySpy.mockImplementationOnce(async(...args)=>{const result=await h.originalApply(...args);await new Promise(resolve=>setTimeout(resolve,50));return result;});
  const response=await h.send();expect(response.status).toBe(503);expect(response.body.error.code).toBe('COMMAND_LICENSE_UNAVAILABLE');expect(h.memory.writes).toBe(1);
  const receipt=await h.send(h.signed(licenseReceiptRequest(h.request),{kind:'receipt'}));expect(receipt.status).toBe(200);expect(receipt.body.data.outcome).toBe('ALREADY_APPLIED');expect(h.memory.writes).toBe(1);
 });
 it('never begins a mutation after a nonce reservation finishes beyond the total deadline',async()=>{
  const h=await harness({timeout:5});h.nonces.onClaim=()=>new Promise(resolve=>setTimeout(resolve,25));expect((await h.send()).status).toBe(503);await new Promise(resolve=>setTimeout(resolve,40));expect(h.applySpy).not.toHaveBeenCalled();expect(h.memory.writes).toBe(0);
 });
 it('passes the live deadline guard into a paused repository before any commit',async()=>{
  const h=await harness({timeout:5});let release!:()=>void,finished!:()=>void;
  const pause=new Promise<void>(resolve=>{release=resolve;}),done=new Promise<void>(resolve=>{finished=resolve;});
  h.applySpy.mockImplementationOnce(async(...args)=>{try{await pause;args[4]?.assertCurrentAuthority();return await h.originalApply(...args);}finally{finished();}});
  const response=await h.send();expect(response.status).toBe(503);expect(h.applySpy.mock.calls[0][4]).toHaveProperty('assertCurrentAuthority');release();await done;expect(h.memory.writes).toBe(0);
 });
 it('propagates private credential revocation into in-flight work before commit',async()=>{
  const h=await harness();let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;}),pause=new Promise<void>(resolve=>{release=resolve;});
  h.applySpy.mockImplementationOnce(async(...args)=>{args[4]?.assertCurrentAuthority();entered();await pause;args[4]?.assertCurrentAuthority();return h.originalApply(...args);});
  const pending=h.send();await started;h.registry.bindings[0].enabled=false;h.save();release();
  const response=await pending;expect(response.status).toBe(401);expect(response.headers.has('x-fm-command-response-signature')).toBe(false);expect(h.memory.writes).toBe(0);
 });
 it('sanitizes storage exceptions and reports absent receipts as observations only',async()=>{
  const h=await harness();h.applySpy.mockRejectedValueOnce(new Error('PRIVATE_DATABASE_URI'));const result=await h.send();expect(result.status).toBe(503);expect(result.raw.toString()).not.toContain('PRIVATE_DATABASE_URI');
  const absent=await h.send(h.signed(licenseReceiptRequest({...h.request,command_id:randomUUID()}),{kind:'receipt'}));expect(absent.body.data).toMatchObject({outcome:'NOT_FOUND',receipt:null,current:{integrity:'ABSENT'}});
 });
});
