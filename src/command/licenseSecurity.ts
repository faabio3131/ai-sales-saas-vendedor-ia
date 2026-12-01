import {isAbsolute,normalize} from 'node:path';
import {timingSafeEqual} from 'node:crypto';
import {readPrivateControlBytes} from '../infrastructure/privateControlFile';
import {COMMAND_BINDINGS_SCHEMA} from './contracts';
import {COMMAND_LICENSE_BINDINGS_SCHEMA,COMMAND_LICENSE_LIMITS,commandLicenseCanonicalJson,commandLicenseRequestSignature,commandLicenseSha256,licenseExact,licenseFailure,licenseId,licenseIso,licenseNonce,licenseVersion,parseCommandLicenseJson,type CommandLicenseIdentity,type CommandLicenseKind} from './licenseContract';
export {commandLicenseRequestSignature,commandLicenseResponseSignature} from './licenseContract';

export interface CommandLicenseKeyBinding {
 keyId:string;commandTenantId:string;commandProductId:string;commandSourceId:string;generation:number;
 enabled:boolean;expiresAt:string;secretFile:string;
}
export interface CommandLicenseAuthority {binding:CommandLicenseKeyBinding;secret:string;fingerprint:string;bindingId:string;}

/** A private descriptor read. Values, paths and parse errors never enter HTTP
 * errors or logs. A file changed while reading is not an authority snapshot. */
export function readCommandLicensePrivateFile(path:unknown,min:number,max:number):Buffer {
 return readPrivateControlBytes(path,min,max,()=>licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID'));
}
const readSecret=(path:string)=>{
 let secret:string;try{secret=new TextDecoder('utf-8',{fatal:true}).decode(readCommandLicensePrivateFile(path,32,COMMAND_LICENSE_LIMITS.maxSecretBytes+1)).trim();}catch{return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');}
 if(secret.length<32||secret.length>COMMAND_LICENSE_LIMITS.maxSecretBytes||!/^[\x21-\x7e]+$/.test(secret))return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
 return secret;
};

export class CommandLicenseBindingResolver {
 constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly clock:()=>number=Date.now){}
 enabled(){return this.env.COMMAND_LICENSE_ENABLED==='true';}
 resolve(identity:Pick<CommandLicenseIdentity,'tenant'|'product'|'source'|'keyId'>):CommandLicenseAuthority {
  if(!this.enabled())return licenseFailure('COMMAND_LICENSE_DISABLED',404);
  const readIds=new Set<string>(),readPaths=new Set<string>(),readSecrets=new Set<string>();
  // A configured C08 credential remains read-only even if it is copied to a
  // new path/key ID or its read profile is currently disabled.
  if(this.env.COMMAND_READ_BINDINGS_FILE){
   if(this.env.COMMAND_READ_BINDINGS_FILE===this.env.COMMAND_LICENSE_BINDINGS_FILE)return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
   let readRegistry:unknown;
   try{readRegistry=parseCommandLicenseJson(readCommandLicensePrivateFile(this.env.COMMAND_READ_BINDINGS_FILE,2,COMMAND_LICENSE_LIMITS.maxRegistryBytes),COMMAND_LICENSE_LIMITS.maxRegistryBytes);}catch{return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');}
   if(!licenseExact(readRegistry,['schema_version','bindings'])||readRegistry.schema_version!==COMMAND_BINDINGS_SCHEMA||!Array.isArray(readRegistry.bindings)||readRegistry.bindings.length<1||readRegistry.bindings.length>COMMAND_LICENSE_LIMITS.maxBindings)return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
   for(const read of readRegistry.bindings){
    if(!licenseExact(read,['keyId','commandTenantId','commandProductId','commandSourceId','localTenantIds','secretFile','enabled','expiresAt','kinds'])||
     !licenseId(read.keyId)||typeof read.secretFile!=='string')return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
    readIds.add(read.keyId);readPaths.add(read.secretFile);readSecrets.add(commandLicenseSha256(readSecret(read.secretFile)));
   }
  }
  let raw:unknown;
  try{raw=parseCommandLicenseJson(readCommandLicensePrivateFile(this.env.COMMAND_LICENSE_BINDINGS_FILE,2,COMMAND_LICENSE_LIMITS.maxRegistryBytes),COMMAND_LICENSE_LIMITS.maxRegistryBytes);}catch{return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');}
  if(!licenseExact(raw,['schema_version','bindings'])||raw.schema_version!==COMMAND_LICENSE_BINDINGS_SCHEMA||!Array.isArray(raw.bindings)||raw.bindings.length<1||raw.bindings.length>COMMAND_LICENSE_LIMITS.maxBindings)
   return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
  const ids=new Set<string>(),paths=new Set<string>(),secrets=new Set<string>();let selected:CommandLicenseAuthority|undefined;
  for(const item of raw.bindings){
   if(!licenseExact(item,['keyId','commandTenantId','commandProductId','commandSourceId','generation','enabled','expiresAt','secretFile'])||
    ![item.keyId,item.commandTenantId,item.commandProductId,item.commandSourceId].every(licenseId)||!licenseVersion(item.generation)||typeof item.enabled!=='boolean'||!licenseIso(item.expiresAt)||
    typeof item.secretFile!=='string'||!isAbsolute(item.secretFile)||normalize(item.secretFile)!==item.secretFile||item.secretFile.length>4096)
    return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
   const b=item as unknown as CommandLicenseKeyBinding;
   if(readIds.has(b.keyId)||readPaths.has(b.secretFile))return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
   if(ids.has(b.keyId)||paths.has(b.secretFile))return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');
   ids.add(b.keyId);paths.add(b.secretFile);
   if(!b.enabled||Date.parse(b.expiresAt)<=this.clock())continue;
   const secret=readSecret(b.secretFile),secretHash=commandLicenseSha256(secret);
   if(secrets.has(secretHash)||readSecrets.has(secretHash))return licenseFailure('COMMAND_LICENSE_CONFIGURATION_INVALID');secrets.add(secretHash);
   if(b.keyId===identity.keyId&&b.commandTenantId===identity.tenant&&b.commandProductId===identity.product&&b.commandSourceId===identity.source){
    // Generation is authenticated separately; keep nonce namespace stable across rotations.
    selected={binding:b,secret,fingerprint:commandLicenseSha256(commandLicenseCanonicalJson(b)+'\0'+secret),bindingId:commandLicenseSha256(commandLicenseCanonicalJson([b.commandTenantId,b.commandProductId,b.commandSourceId,b.keyId]))};
   }
  }
  return selected??licenseFailure('COMMAND_LICENSE_AUTH_DENIED',401);
 }
}
export function parseCommandLicenseIdentity(headers:Record<string,string|string[]|undefined>):CommandLicenseIdentity {
 const get=(key:string)=>{const value=headers['x-fm-command-'+key];return typeof value==='string'?value:'';};
 const identity={tenant:get('tenant'),product:get('product'),source:get('source'),keyId:get('key-id'),generation:Number(get('generation')),timestamp:get('timestamp'),nonce:get('nonce'),signature:get('signature')};
 if(!licenseVersion(identity.generation)||String(identity.generation)!==get('generation')||![identity.tenant,identity.product,identity.source,identity.keyId].every(licenseId)||!/^\d{1,12}$/.test(identity.timestamp)||String(Number(identity.timestamp))!==identity.timestamp||
  !Number.isSafeInteger(Number(identity.timestamp))||!licenseNonce(identity.nonce)||!/^[a-f0-9]{64}$/.test(identity.signature))return licenseFailure('COMMAND_LICENSE_AUTH_DENIED',401);
 return identity;
}
export function authenticateCommandLicense(authority:CommandLicenseAuthority,kind:CommandLicenseKind,identity:CommandLicenseIdentity,raw:Buffer,now:number):void {
 const current=Math.floor(now/1000),seconds=Number(identity.timestamp);
 if(!Number.isSafeInteger(current)||seconds<current-300||seconds>current+30||authority.binding.keyId!==identity.keyId||authority.binding.generation!==identity.generation||authority.binding.commandTenantId!==identity.tenant||
  authority.binding.commandProductId!==identity.product||authority.binding.commandSourceId!==identity.source)return licenseFailure('COMMAND_LICENSE_AUTH_DENIED',401);
 const expected=Buffer.from(commandLicenseRequestSignature(authority.secret,kind,identity,raw),'hex'),actual=Buffer.from(identity.signature,'hex');
 if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return licenseFailure('COMMAND_LICENSE_AUTH_DENIED',401);
}
