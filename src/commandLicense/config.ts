import {isAbsolute,normalize} from 'node:path';
import {readPrivateControlFile} from '../infrastructure/privateControlFile';
import {AtendeLicenseContractError,canonicalLicenseJson,hashLicenseBody,isAtendeLicenseId,isAtendeLicenseIso,isAtendeLicenseUuid,type AtendeLicenseIdentity} from './contract';

export const COMMAND_LICENSE_KEYS_SCHEMA='atendevendeia.command.license.keys.v1';
export interface CommandLicenseKeyConfig {
 keyId:string;commandTenantId:string;commandProductId:string;commandSourceId:string;
 secretFile:string;enabled:boolean;expiresAt:string;
}
export interface CommandLicenseAuthority {key:CommandLicenseKeyConfig;secret:string;fingerprint:string;}
export const licenseFailure=(code:string,status=503):never=>{throw new AtendeLicenseContractError(code,status);};
const invalid=():never=>licenseFailure('ATENDE_LICENSE_CONFIGURATION_INVALID');
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const keys=['keyId','commandTenantId','commandProductId','commandSourceId','secretFile','enabled','expiresAt'];

/** C04 has its own private key registry and explicit activation flag. A C08
 * registry, session cookie, request body or client binding cannot grant access. */
export class CommandLicenseKeyResolver {
 constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly clock:()=>number=Date.now){}
 enabled():boolean{return this.env.COMMAND_LICENSE_ENABLED==='true';}
 resolve(identity:Pick<AtendeLicenseIdentity,'tenant'|'product'|'source'|'keyId'>):CommandLicenseAuthority {
  if(!this.enabled())return licenseFailure('ATENDE_LICENSE_DISABLED',404);
  if(this.env.COMMAND_LICENSE_KEYS_FILE===this.env.COMMAND_READ_BINDINGS_FILE)return invalid();
  let parsed:unknown;
  try{parsed=JSON.parse(readPrivateControlFile(this.env.COMMAND_LICENSE_KEYS_FILE,2,65_536,invalid));}catch{return invalid();}
  if(!object(parsed)||Object.keys(parsed).length!==2||parsed.schema_version!==COMMAND_LICENSE_KEYS_SCHEMA||!Array.isArray(parsed.keys)||parsed.keys.length<1||parsed.keys.length>64)return invalid();
  const ids=new Set<string>(),paths=new Set<string>(),secretHashes=new Set<string>();
  let selected:CommandLicenseAuthority|undefined;
  for(const raw of parsed.keys){
   if(!object(raw)||Object.keys(raw).length!==keys.length||!keys.every(key=>Object.hasOwn(raw,key))||
      !isAtendeLicenseId(raw.keyId)||!isAtendeLicenseId(raw.commandTenantId)||!isAtendeLicenseUuid(raw.commandProductId)||!isAtendeLicenseUuid(raw.commandSourceId)||
      typeof raw.enabled!=='boolean'||!isAtendeLicenseIso(raw.expiresAt)||typeof raw.secretFile!=='string'||!isAbsolute(raw.secretFile)||normalize(raw.secretFile)!==raw.secretFile||raw.secretFile.length>4096)return invalid();
   const key=raw as unknown as CommandLicenseKeyConfig;
   if(ids.has(key.keyId)||paths.has(key.secretFile)||key.secretFile===this.env.COMMAND_LICENSE_KEYS_FILE||key.secretFile===this.env.COMMAND_READ_BINDINGS_FILE)return invalid();
   ids.add(key.keyId);paths.add(key.secretFile);
   if(!key.enabled||Date.parse(key.expiresAt)<=this.clock())continue;
   const secret=readPrivateControlFile(key.secretFile,32,4097,invalid).trim();
   if(secret.length<32||secret.length>4096||!/^[\x21-\x7e]+$/.test(secret))return invalid();
   const digest=hashLicenseBody(secret);if(secretHashes.has(digest))return invalid();secretHashes.add(digest);
   if(identity.keyId===key.keyId&&identity.tenant===key.commandTenantId&&identity.product===key.commandProductId&&identity.source===key.commandSourceId){
    selected={key,secret,fingerprint:hashLicenseBody(canonicalLicenseJson(key)+'\0'+secret)};
   }
  }
  return selected??licenseFailure('ATENDE_LICENSE_AUTH_DENIED',401);
 }
}
