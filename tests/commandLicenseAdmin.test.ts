import {afterEach,describe,expect,it,vi} from 'vitest';
import {chmodSync,linkSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
 COMMAND_LICENSE_ADMIN_SCHEMA,commandLicenseAdminErrorCode,parseCommandLicenseAdminManifest,runCommandLicenseAdmin,
 type CommandLicenseAdminDependencies,type CommandLicenseAdminManifest,
} from '../src/command/licenseAdmin';
import {CommandLicenseDomainError} from '../src/command/licenseDomain';
import type {CommandLicenseAdminActor,CommandLicenseBindingInput,CommandLicenseAdoptionInput} from '../src/command/licenseFirestore';
import type {CommandLicenseScope} from '../src/command/licenseContract';
import {licenseAdoption,licenseBinding,licenseLegacySubscription,licenseRequest,licenseScope,licensePlan} from './commandLicenseSupport';

const directories:string[]=[];
afterEach(()=>{for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});});
const actor={id:'operator_fixture',approvalReference:'fixture:ADR-018-explicit-approval'};
const env:NodeJS.ProcessEnv={NODE_ENV:'test',FIREBASE_PROJECT_ID:'demo-atendevende-t10',FIRESTORE_EMULATOR_HOST:'127.0.0.1:8089'};
function manifest():CommandLicenseAdminManifest{
 return {schema_version:COMMAND_LICENSE_ADMIN_SCHEMA,operation:'configure_binding',target:{project_id:'demo-atendevende-t10',emulator_host:'127.0.0.1:8089'},actor,expected_version:0,
  input:{scope:licenseScope(),generation:1,keyIds:['license_key_fixture'],enabled:true,expiresAt:'2027-12-31T00:00:00.000Z',planBinding:licensePlan()}};
}
function fixture(value:unknown=manifest()){
 const directory=mkdtempSync(join(tmpdir(),'command-license-admin-'));directories.push(directory);
 const path=join(directory,'manifest.json');writeFileSync(path,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
 const repository={
  configureBinding:vi.fn(async(input:CommandLicenseBindingInput,expected:number,_operator:CommandLicenseAdminActor,dryRun:boolean)=>({changed:!dryRun,binding:{...licenseBinding(input.scope),...input,version:expected+1}})),
  configureAdoption:vi.fn(async(input:CommandLicenseAdoptionInput,expected:number,_operator:CommandLicenseAdminActor,dryRun:boolean)=>({changed:!dryRun,adoption:{...licenseAdoption(licenseRequest(input.scope),licenseLegacySubscription(input.scope)),...input,version:expected+1}})),
  revokeAdoption:vi.fn(async(scope:CommandLicenseScope,id:string,expected:number,_operator:CommandLicenseAdminActor,dryRun:boolean)=>({changed:!dryRun,adoption:{...licenseAdoption(licenseRequest(scope),licenseLegacySubscription(scope)),id,version:expected+1,state:'REVOKED' as const}})),
 };
 const create=vi.fn(()=>repository),dependencies:CommandLicenseAdminDependencies={repository:create};
 return {directory,path,repository,create,dependencies};
}

describe('C04 private operator CLI',()=>{
 it('defaults to a validated dry-run even when the write flag is enabled',async()=>{
  const h=fixture(),result=await runCommandLicenseAdmin(['--manifest',h.path],{...env,COMMAND_LICENSE_ADMIN_ENABLED:'true'},h.dependencies);
  expect(result).toMatchObject({event:'command_license_admin',mode:'DRY_RUN',committed:false,expected_version:0,candidate_version:1});
  expect(h.repository.configureBinding).toHaveBeenCalledWith(manifest().input,0,actor,true);
  const text=JSON.stringify(result);expect(text).not.toContain(actor.approvalReference);expect(text).not.toContain('customer_license_alpha');expect(text).not.toContain(h.path);
 });
 it('requires both explicit apply and the administrative flag before any repository access',async()=>{
  const h=fixture();
  await expect(runCommandLicenseAdmin(['--manifest',h.path,'--apply'],env,h.dependencies)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_DISABLED'});expect(h.create).not.toHaveBeenCalled();
  const result=await runCommandLicenseAdmin(['--manifest',h.path,'--apply'],{...env,COMMAND_LICENSE_ADMIN_ENABLED:'true'},h.dependencies);
  expect(result).toMatchObject({mode:'APPLY',committed:true,candidate_version:1});expect(h.repository.configureBinding).toHaveBeenCalledWith(manifest().input,0,actor,false);
 });
 it.each(['configure_adoption','revoke_adoption'] as const)('dispatches %s with explicit actor, expected version and dry-run',async operation=>{
  const adoption=licenseAdoption(licenseRequest(),licenseLegacySubscription()),base=manifest();
  const input=operation==='configure_adoption'?{id:adoption.id,scope:adoption.scope,licenseId:adoption.licenseId,planBinding:adoption.planBinding,expectedProjectionSha256:adoption.expectedProjectionSha256,expiresAt:adoption.expiresAt}:{id:adoption.id,scope:adoption.scope};
  const h=fixture({...base,operation,expected_version:operation==='revoke_adoption'?1:0,input});
  expect(await runCommandLicenseAdmin(['--dry-run','--manifest',h.path],env,h.dependencies)).toMatchObject({operation,committed:false,adoption_state:operation==='revoke_adoption'?'REVOKED':'APPROVED'});
  if(operation==='configure_adoption')expect(h.repository.configureAdoption).toHaveBeenCalledWith(input,0,actor,true);
  else expect(h.repository.revokeAdoption).toHaveBeenCalledWith(adoption.scope,adoption.id,1,actor,true);
 });
 it('returns repository conflicts without changing expected version or trying a fallback operation',async()=>{
  const h=fixture();h.repository.configureBinding.mockRejectedValueOnce(new CommandLicenseDomainError('COMMAND_LICENSE_BINDING_CONFLICT'));
  await expect(runCommandLicenseAdmin(['--manifest',h.path],env,h.dependencies)).rejects.toMatchObject({code:'COMMAND_LICENSE_BINDING_CONFLICT'});
  expect(h.repository.configureBinding).toHaveBeenCalledTimes(1);expect(h.repository.configureAdoption).not.toHaveBeenCalled();
 });
 it.each(['wrong-project','missing-host','unsafe-node-env','credential-file','live-target-with-emulator'])('rejects %s before opening the repository',async kind=>{
  const m=manifest(),e={...env};if(kind==='wrong-project')e.FIREBASE_PROJECT_ID='wrong-project';if(kind==='missing-host')delete e.FIRESTORE_EMULATOR_HOST;if(kind==='unsafe-node-env')e.NODE_ENV='production';if(kind==='credential-file')e.GOOGLE_APPLICATION_CREDENTIALS='/private/never-printed.json';if(kind==='live-target-with-emulator')m.target.emulator_host=null;
  const h=fixture(m);await expect(runCommandLicenseAdmin(['--manifest',h.path],e,h.dependencies)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_TARGET_INVALID'});expect(h.create).not.toHaveBeenCalled();
 });
 it('admits an explicitly selected non-emulator target for a read-only dry-run',async()=>{
  const m=manifest();m.target={project_id:'approved-fixture-project',emulator_host:null};const h=fixture(m);
  expect(await runCommandLicenseAdmin(['--manifest',h.path],{FIREBASE_PROJECT_ID:m.target.project_id},h.dependencies)).toMatchObject({mode:'DRY_RUN',committed:false,target_project_id:m.target.project_id});
 });
 it.each(['public-mode','symlink','hardlink'])('refuses a %s manifest through the actual descriptor reader',async kind=>{
  const h=fixture();let path=h.path;
  if(kind==='public-mode')chmodSync(path,0o644);if(kind==='symlink'){path=join(h.directory,'link.json');symlinkSync(h.path,path);}if(kind==='hardlink')linkSync(h.path,join(h.directory,'another.json'));
  await expect(runCommandLicenseAdmin(['--manifest',path],env,h.dependencies)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_FILE_INVALID'});expect(h.create).not.toHaveBeenCalled();
 });
 it('shows help without reading any file or contacting Firebase',async()=>{
  const h=fixture(),read=vi.fn(()=>{throw Error('MUST_NOT_READ');});
  expect(await runCommandLicenseAdmin(['--help'],{}, {...h.dependencies,readPrivateFile:read})).toHaveProperty('help');expect(h.create).not.toHaveBeenCalled();expect(read).not.toHaveBeenCalled();
 });
 it.each([[],['--apply'],['--manifest'],['--manifest','x','--apply','--dry-run'],['--manifest','x','--manifest','y'],['--manifest','x','--force'],['--manifest','x','--apply','--apply']].map(args=>({args})))('rejects ambiguous command arguments $args',async({args})=>{
  const h=fixture();await expect(runCommandLicenseAdmin(args,env,h.dependencies)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_ARGUMENTS_INVALID'});expect(h.create).not.toHaveBeenCalled();
 });
 it('prints only known error codes and never returns provider messages or paths',()=>{
  expect(commandLicenseAdminErrorCode(Error('secret /run/private/account.json provider payload'))).toBe('COMMAND_LICENSE_ADMIN_FAILED');
  expect(commandLicenseAdminErrorCode({code:'COMMAND_LICENSE_TEST',message:'secret'})).toBe('COMMAND_LICENSE_ADMIN_FAILED');
  expect(commandLicenseAdminErrorCode(new CommandLicenseDomainError('COMMAND_LICENSE_BINDING_CONFLICT'))).toBe('COMMAND_LICENSE_BINDING_CONFLICT');
 });
});

describe('C04 strict private manifest',()=>{
 it.each(['extra-root','version-string','extra-actor','missing-approval','secret-input','key-string','plan-array','generation-float','enabled-string','unknown-catalog','overflow','revocation-zero'])('rejects %s',kind=>{
  const m=manifest() as unknown as Record<string,unknown>,input=m.input as Record<string,unknown>,a=m.actor as Record<string,unknown>;
  if(kind==='extra-root')m.unreviewed=true;if(kind==='version-string')m.expected_version='0';if(kind==='extra-actor')m.actor={...a,role:'ROOT'};if(kind==='missing-approval')m.actor={id:a.id};
  if(kind==='secret-input')input.secret='never-accepted';if(kind==='key-string')input.keyIds='abc';if(kind==='plan-array')input.planBinding={...licensePlan(),local_plan_code:['PRO']};if(kind==='generation-float')input.generation=1.5;if(kind==='enabled-string')input.enabled='true';if(kind==='unknown-catalog')input.planBinding={...licensePlan(),catalog_version:'unknown'};if(kind==='overflow')m.expected_version=Number.MAX_SAFE_INTEGER;if(kind==='revocation-zero'){m.operation='revoke_adoption';m.input={scope:licenseScope(),id:'adoption_fixture'};}
  expect(()=>parseCommandLicenseAdminManifest(Buffer.from(JSON.stringify(m)))).toThrow('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');
 });
 it('rejects duplicate keys, invalid UTF-8 and oversized manifests before dispatch',()=>{
  const raw=JSON.stringify(manifest());
  expect(()=>parseCommandLicenseAdminManifest(Buffer.from(raw.replace('"expected_version":0','"expected_version":0,"expected_version":1')))).toThrow('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');
  expect(()=>parseCommandLicenseAdminManifest(Buffer.from([0xc3,0x28]))).toThrow('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');
  expect(()=>parseCommandLicenseAdminManifest(Buffer.from(raw+' '.repeat(16385)))).toThrow('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');
 });
});
