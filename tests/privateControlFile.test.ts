import {afterEach,describe,expect,it} from 'vitest';
import {chmodSync,linkSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readPrivateControlBytes,readPrivateControlFile} from '../src/infrastructure/privateControlFile';
import {readCommandLicensePrivateFile} from '../src/command/licenseSecurity';
import {CommandReadBindingResolver} from '../src/command/security';
import {COMMAND_BINDINGS_SCHEMA} from '../src/command/contracts';

const directories:string[]=[];
afterEach(()=>{for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});});
function fixture(){const directory=mkdtempSync(join(tmpdir(),'c04-private-helper-'));directories.push(directory);const path=join(directory,'control.json');return {directory,path};}
const invalid=():never=>{throw Error('PRIVATE_FIXTURE_INVALID');};
describe('shared C08/C04 private control file',()=>{
 it('preserves exact bytes for C04 hashes and the existing strict UTF-8 text API',()=>{
  const h=fixture(),bytes=Buffer.from([0xef,0xbb,0xbf,0x7b,0x7d]);writeFileSync(h.path,bytes,{mode:0o600});
  expect(readPrivateControlBytes(h.path,2,64,invalid)).toEqual(bytes);expect(readCommandLicensePrivateFile(h.path,2,64)).toEqual(bytes);expect(readPrivateControlFile(h.path,2,64,invalid)).toBe('{}');
  writeFileSync(h.path,Buffer.from([0xc3,0x28]));expect(()=>readPrivateControlFile(h.path,2,64,invalid)).toThrow('PRIVATE_FIXTURE_INVALID');
 });
 it.each(['public','final-link','ancestor-link','hardlink','oversize'])('rejects %s without exposing paths through either API',kind=>{
  const h=fixture();writeFileSync(h.path,'{}',{mode:0o600});let path=h.path;
  if(kind==='public')chmodSync(path,0o644);if(kind==='final-link'){path=join(h.directory,'alias.json');symlinkSync(h.path,path);}
  if(kind==='ancestor-link'){const other=fixture();symlinkSync(h.directory,join(other.directory,'alias'));path=join(other.directory,'alias','control.json');}
  if(kind==='hardlink')linkSync(h.path,join(h.directory,'copy.json'));if(kind==='oversize')writeFileSync(h.path,' '.repeat(65));
  expect(()=>readPrivateControlFile(path,2,64,invalid)).toThrow('PRIVATE_FIXTURE_INVALID');expect(()=>readCommandLicensePrivateFile(path,2,64)).toThrow('COMMAND_LICENSE_CONFIGURATION_INVALID');
 });
 it('retains C08 authority with a private canonical path and rejects an ancestor alias after extraction',()=>{
  const h=fixture(),key=join(h.directory,'key');writeFileSync(key,'synthetic-shared-control-key-for-C08-tests',{mode:0o600});
  const binding={keyId:'read_fixture',commandTenantId:'fm_fixture',commandProductId:'product_fixture',commandSourceId:'source_fixture',localTenantIds:['tenant_fixture'],secretFile:key,enabled:true,expiresAt:'2099-01-01T00:00:00.000Z',kinds:['health','commercial']};
  writeFileSync(h.path,JSON.stringify({schema_version:COMMAND_BINDINGS_SCHEMA,bindings:[binding]}),{mode:0o600});
  const identity={tenant:binding.commandTenantId,product:binding.commandProductId,source:binding.commandSourceId,keyId:binding.keyId};
  expect(new CommandReadBindingResolver({COMMAND_READ_ENABLED:'true',COMMAND_READ_BINDINGS_FILE:h.path}).resolve(identity).binding.keyId).toBe(binding.keyId);
  const other=fixture();symlinkSync(h.directory,join(other.directory,'alias'));
  expect(()=>new CommandReadBindingResolver({COMMAND_READ_ENABLED:'true',COMMAND_READ_BINDINGS_FILE:join(other.directory,'alias','control.json')}).resolve(identity)).toThrow('COMMAND_READ_CONFIGURATION_INVALID');
 });
});
