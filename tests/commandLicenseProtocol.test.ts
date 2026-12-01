import {afterEach,describe,expect,it} from 'vitest';
import {chmodSync,mkdtempSync,writeFileSync,rmSync,symlinkSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import golden from './fixtures/command-license-v1/golden.json';
import supersededFirstPaid from './fixtures/command-license-v1/superseded-first-paid.json';
import {COMMAND_LICENSE_BINDINGS_SCHEMA,COMMAND_LICENSE_RESPONSE_SCHEMA,COMMAND_LICENSE_RECEIPT_RECORD_SCHEMA,commandLicenseCanonicalJson,commandLicenseRequestSignature,commandLicenseSha256,parseCommandLicenseApplyBody,parseCommandLicenseJson,parseCommandLicenseReceiptBody,parseCommandLicenseResponse,type CommandLicenseScope} from '../src/command/licenseContract';
import {CommandLicenseBindingResolver,authenticateCommandLicense,parseCommandLicenseIdentity} from '../src/command/licenseSecurity';

const folders:string[]=[];
afterEach(()=>{for(const folder of folders.splice(0))rmSync(folder,{recursive:true,force:true});});
const raw=Buffer.from(golden.raw_body),now=Number(golden.identity.timestamp)*1000;
function fixture(){
 const folder=mkdtempSync(join(tmpdir(),'c04-protocol-'));folders.push(folder);
 const key=join(folder,'write.key'),registry=join(folder,'registry.json');
 writeFileSync(key,golden.fixture_key,{mode:0o600});
 const binding={keyId:golden.identity.keyId,commandTenantId:golden.identity.tenant,commandProductId:golden.identity.product,commandSourceId:golden.identity.source,generation:1,enabled:true,expiresAt:'2040-01-01T00:00:00.000Z',secretFile:key};
 const document={schema_version:COMMAND_LICENSE_BINDINGS_SCHEMA,bindings:[binding]};
 const save=()=>writeFileSync(registry,JSON.stringify(document),{mode:0o600});save();
 const resolver=new CommandLicenseBindingResolver({COMMAND_LICENSE_ENABLED:'true',COMMAND_LICENSE_BINDINGS_FILE:registry},()=>now);
 return {folder,key,registry,binding,document,save,resolver};
}
describe('C04 strict contract and independent signing vector',()=>{
 it('rejects the superseded first-paid candidate instead of guessing a second v1 wire format',()=>{
  expect(()=>parseCommandLicenseApplyBody(Buffer.from(supersededFirstPaid.apply_wire))).toThrow('COMMAND_LICENSE_BODY_INVALID');
  expect(()=>parseCommandLicenseReceiptBody(Buffer.from(JSON.stringify(supersededFirstPaid.receipt_query)))).toThrow('COMMAND_LICENSE_BODY_INVALID');
 });
 it('matches the independently generated Python HMAC and exact body digest',()=>{
  expect(commandLicenseSha256(raw)).toBe(golden.body_sha256);
  expect(commandLicenseRequestSignature(golden.fixture_key,'apply',golden.identity,raw)).toBe(golden.request_hmac_sha256);
  expect(parseCommandLicenseApplyBody(raw)).toEqual(golden.request);
  expect(commandLicenseCanonicalJson(golden.request)).toBe(golden.raw_body);
 });
 it('rejects duplicate and escaped duplicate keys at every object depth',()=>{
  for(const prefix of ['"command_id"','"command\\u005fid"']){
   expect(()=>parseCommandLicenseApplyBody(Buffer.from('{'+prefix+':"'+golden.request.command_id+'",'+golden.raw_body.slice(1)))).toThrow('COMMAND_LICENSE_BODY_INVALID');
  }
  expect(()=>parseCommandLicenseApplyBody(Buffer.from(golden.raw_body.replace('"settlement_reference":{','"settlement_reference":{"invoice_id":"duplicate",')))).toThrow('COMMAND_LICENSE_BODY_INVALID');
  expect(parseCommandLicenseJson(Buffer.from('{"value":"{\\"value\\":1}","array":[null,true,0]}'))).toEqual({value:'{"value":1}',array:[null,true,0]});
 });
 it.each([
  {product_code:'VENDEATENDEIA'}, {status:'ACTIVE'}, {revision:2}, {expected_revision:'0'},
  {command_id:'not-a-command-uuid'}, {expected_projection_sha256:'wrong'},
  {period_end:'2030-01-01T00:00:00Z'}, {period_end:golden.request.period_start},
  {scope:{...golden.request.scope,role:'OWNER'}},
  {plan_binding:{...golden.request.plan_binding,local_plan_code:['BASIC']}},
  {plan_binding:{...golden.request.plan_binding,effectiveLimits:{aiActionsPerMonth:999999}}},
  {settlement_reference:{...golden.request.settlement_reference,paid:true}},
  {adoption_reference:{adoption_id:'a',version:0}},
 ])('rejects unsupported identity, fields and type coercion: %j',(change)=>{
  expect(()=>parseCommandLicenseApplyBody(Buffer.from(JSON.stringify({...golden.request,...change})))).toThrow('COMMAND_LICENSE_BODY_INVALID');
 });
 it('bounds bytes, depth and invalid UTF-8 without accepting partial JSON',()=>{
  for(const value of [Buffer.alloc(16385,32),Buffer.from([0x7b,0xff,0x7d]),Buffer.from('{"a":1}junk'),Buffer.from('['.repeat(14)+'0'+']'.repeat(14))]){
   expect(()=>parseCommandLicenseJson(value)).toThrow('COMMAND_LICENSE_BODY_INVALID');
  }
 });
 it('accepts canonical C01 offer codes with dots without expanding scoped IDs',()=>{
  const request={...golden.request,plan_binding:{...golden.request.plan_binding,commercial_plan_code:'BASIC.V1'}};
  expect(parseCommandLicenseApplyBody(Buffer.from(JSON.stringify(request))).plan_binding.commercial_plan_code).toBe('BASIC.V1');
  expect(()=>parseCommandLicenseApplyBody(Buffer.from(JSON.stringify({...request,scope:{...request.scope,local_tenant_id:'tenant.with.dot'}})))).toThrow();
  expect(()=>parseCommandLicenseApplyBody(Buffer.from(JSON.stringify({...request,plan_binding:{...request.plan_binding,commercial_plan_code:'basic.v1'}})))).toThrow();
 });
 it('keeps receipt lookup scoped to the original command body',()=>{
  const request={schema_version:'atendevendeia.command.license.receipt.v1',product_code:'ATENDEVENDEIA',command_id:golden.request.command_id,scope:golden.request.scope,license_id:golden.request.license_id,body_sha256:golden.body_sha256};
  expect(parseCommandLicenseReceiptBody(Buffer.from(JSON.stringify(request)))).toEqual(request);
  expect(()=>parseCommandLicenseReceiptBody(Buffer.from(JSON.stringify({...request,body_sha256:42})))).toThrow();
 });
 it('verifies receipt identity separately from the current revision',()=>{
  const response={schema_version:COMMAND_LICENSE_RESPONSE_SCHEMA,kind:'apply',scope:golden.request.scope,command_id:golden.request.command_id,request_nonce:golden.identity.nonce,data:{outcome:'ALREADY_APPLIED',receipt:{schema_version:COMMAND_LICENSE_RECEIPT_RECORD_SCHEMA,command_id:golden.request.command_id,scope:golden.request.scope,body_sha256:golden.body_sha256,license_id:golden.request.license_id,revision:1,applied_at:golden.request.period_start,projection_sha256:'a'.repeat(64),binding_version:1},current:{revision:2,projection_sha256:'b'.repeat(64),integrity:'CONSISTENT'}}};
  const expected={kind:'apply' as const,scope:golden.request.scope as CommandLicenseScope,commandId:golden.request.command_id,nonce:golden.identity.nonce,licenseId:golden.request.license_id,bodySha256:golden.body_sha256,revision:1};
  expect(parseCommandLicenseResponse(Buffer.from(JSON.stringify(response)),expected).data.receipt?.revision).toBe(1);
  expect(()=>parseCommandLicenseResponse(Buffer.from(JSON.stringify(response)),{...expected,scope:{...expected.scope,local_tenant_id:'another-tenant'}})).toThrow();
  expect(()=>parseCommandLicenseResponse(Buffer.from(JSON.stringify({...response,data:{...response.data,outcome:['ALREADY_APPLIED']}})),expected)).toThrow();
  expect(()=>parseCommandLicenseResponse(Buffer.from(JSON.stringify({...response,data:{...response.data,receipt:null}})),expected)).toThrow();
  // A historical receipt can precede the current revision, but a response may
  // not call the same revision consistent while naming a different snapshot.
  expect(()=>parseCommandLicenseResponse(Buffer.from(JSON.stringify({...response,data:{...response.data,current:{revision:1,projection_sha256:'b'.repeat(64),integrity:'CONSISTENT'}}})),expected)).toThrow();
  expect(()=>parseCommandLicenseResponse(Buffer.from(JSON.stringify({...response,data:{...response.data,receipt:{...response.data.receipt,revision:3}}})),{...expected,revision:3})).toThrow();
 });
});

describe('C04 private key registry and request authentication',()=>{
 it('defaults off and refuses C08 registry schemas',()=>{
  expect(()=>new CommandLicenseBindingResolver({}).resolve(golden.identity)).toThrow('COMMAND_LICENSE_DISABLED');
  const f=fixture();writeFileSync(f.registry,JSON.stringify({...f.document,schema_version:'atendevendeia.command.read-bindings.v1'}));
  expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
 });
 it('admits only the configured source/key generation and authenticates the exact route/body',()=>{
  const f=fixture(),authority=f.resolver.resolve(golden.identity),identity={...golden.identity,signature:golden.request_hmac_sha256};
  expect(authority.binding.generation).toBe(1);
  expect(()=>authenticateCommandLicense(authority,'apply',identity,raw,now)).not.toThrow();
  expect(()=>authenticateCommandLicense(authority,'receipt',identity,raw,now)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  expect(()=>authenticateCommandLicense(authority,'apply',identity,Buffer.from(golden.raw_body+' '),now)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  expect(()=>f.resolver.resolve({...golden.identity,keyId:'read-c08-key'})).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  expect(()=>f.resolver.resolve({...golden.identity,tenant:'another-org'})).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  expect(()=>authenticateCommandLicense(authority,'apply',identity,raw,now+301000)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  expect(()=>authenticateCommandLicense(authority,'apply',identity,raw,now-31000)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
 });
 it('detects revocation and changed key material when re-resolved',()=>{
  const f=fixture(),before=f.resolver.resolve(golden.identity);
  writeFileSync(f.key,golden.fixture_key+'-rotated');
  expect(f.resolver.resolve(golden.identity).fingerprint).not.toBe(before.fingerprint);
  f.binding.enabled=false;f.save();expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
 });
 it('retains replay protection when generation changes with the same signing key',()=>{
  const f=fixture(),before=f.resolver.resolve(golden.identity);
  f.binding.generation=2;f.save();const after=f.resolver.resolve(golden.identity);
  expect(after.fingerprint).not.toBe(before.fingerprint);
  expect(after.bindingId).toBe(before.bindingId);
  expect(()=>authenticateCommandLicense(after,'apply',{...golden.identity,signature:golden.request_hmac_sha256},raw,now)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  const rotated={...golden.identity,generation:2};
  expect(()=>authenticateCommandLicense(after,'apply',{...rotated,signature:golden.request_hmac_sha256},raw,now)).toThrow('COMMAND_LICENSE_AUTH_DENIED');
  expect(()=>authenticateCommandLicense(after,'apply',{...rotated,signature:commandLicenseRequestSignature(golden.fixture_key,'apply',rotated,raw)},raw,now)).not.toThrow();
 });
 it('refuses a private file through a symlinked ancestor',()=>{
  const f=fixture(),alias=join(f.folder,'ancestor');symlinkSync(f.folder,alias);
  f.binding.secretFile=join(alias,'write.key');f.save();
  expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
 });
 it('refuses nonprivate, symlinked and multiply-linked key files',()=>{
  const f=fixture();chmodSync(f.key,0o644);expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');chmodSync(f.key,0o600);
  const alias=join(f.folder,'alias.key');symlinkSync(f.key,alias);f.binding.secretFile=alias;f.save();expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
  f.binding.secretFile=f.key;f.save();linkSync(f.key,join(f.folder,'hard.key'));expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
 });
 it('rejects duplicated registry keys and copied key material',()=>{
  const f=fixture();writeFileSync(f.registry,'{"schema_version":"x",'+JSON.stringify(f.document).slice(1));expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
  const otherKey=join(f.folder,'other.key');writeFileSync(otherKey,golden.fixture_key,{mode:0o600});f.document.bindings.push({...f.binding,keyId:'another-key',secretFile:otherKey});f.save();expect(()=>f.resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
 });
 it('keeps copied C08 key material, key IDs and paths out of write authority',()=>{
  const f=fixture(),readKey=join(f.folder,'read.key'),readRegistry=join(f.folder,'read-registry.json');
  writeFileSync(readKey,golden.fixture_key,{mode:0o600});
  const read={keyId:'c08-read-only',commandTenantId:golden.identity.tenant,commandProductId:golden.identity.product,
   commandSourceId:'read-source',localTenantIds:['tenant-a'],secretFile:readKey,enabled:false,
   expiresAt:'2040-01-01T00:00:00.000Z',kinds:['health','commercial']};
  const save=()=>writeFileSync(readRegistry,JSON.stringify({schema_version:'atendevendeia.command.read-bindings.v1',bindings:[read]}),{mode:0o600});save();
  const resolver=new CommandLicenseBindingResolver({COMMAND_LICENSE_ENABLED:'true',COMMAND_LICENSE_BINDINGS_FILE:f.registry,COMMAND_READ_BINDINGS_FILE:readRegistry},()=>now);
  expect(()=>resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
  writeFileSync(readKey,'SYNTHETIC_DISTINCT_C08_KEY_NEVER_PRODUCTION');
  expect(()=>resolver.resolve(golden.identity)).not.toThrow();
  read.keyId=f.binding.keyId;save();expect(()=>resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
  read.keyId='c08-read-only';read.secretFile=f.binding.secretFile;save();expect(()=>resolver.resolve(golden.identity)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
 });
 it('denies ambiguous or malformed authentication headers',()=>{
  const headers={'x-fm-command-tenant':golden.identity.tenant,'x-fm-command-product':golden.identity.product,'x-fm-command-source':golden.identity.source,'x-fm-command-key-id':golden.identity.keyId,'x-fm-command-generation':String(golden.identity.generation),'x-fm-command-timestamp':golden.identity.timestamp,'x-fm-command-nonce':golden.identity.nonce,'x-fm-command-signature':golden.request_hmac_sha256};
  expect(parseCommandLicenseIdentity(headers).nonce).toBe(golden.identity.nonce);
  for(const generation of ['','0','01','1.0','9007199254740992'])expect(()=>parseCommandLicenseIdentity({...headers,'x-fm-command-generation':generation})).toThrow();
  expect(()=>parseCommandLicenseIdentity({...headers,'x-fm-command-tenant':[golden.identity.tenant,golden.identity.tenant]})).toThrow();
  expect(()=>parseCommandLicenseIdentity({...headers,'x-fm-command-timestamp':'0'+golden.identity.timestamp})).toThrow();
 });
});
