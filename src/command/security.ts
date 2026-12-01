import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';
import {isAbsolute,normalize} from 'node:path';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {COMMAND_BINDINGS_SCHEMA,COMMAND_READ_KINDS,COMMAND_READ_LIMITS,COMMAND_READ_PATH,COMMAND_READ_SCHEMA,COMMAND_REQUEST_SIGNATURE_DOMAIN,COMMAND_RESPONSE_SIGNATURE_DOMAIN,type CommandReadBinding,type CommandReadKind,type CommandReadRequest} from './contracts';

export class CommandReadError extends Error {
 constructor(readonly code:string,readonly status=503){super(code);this.name='CommandReadError';}
}
export const commandFailure=(code:string,status=503):never=>{throw new CommandReadError(code,status);};
export const commandId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
export const commandObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function commandIso(v:unknown):v is string {
 if(typeof v!=='string'||v.length!==24||!Number.isFinite(Date.parse(v)))return false;
 return new Date(v).toISOString()===v;
}
const exact=(o:Record<string,unknown>,keys:readonly string[])=>Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));

/** A bounded descriptor read, private ownership/mode and no final symlink.
 * Neither parse errors nor paths/file contents are exposed to callers. */
function privateFile(path:unknown,min:number,max:number):string {
 if(typeof path!=='string'||!isAbsolute(path)||normalize(path)!==path||path.length>4096||process.platform==='win32'||!constants.O_NOFOLLOW||!constants.O_NONBLOCK)
  return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
 let fd:number;
 try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');}
 try{
  const before=fstatSync(fd),privateMode=[0o400,0o600].includes(before.mode&0o777);
  if(!before.isFile()||!privateMode||before.nlink!==1||typeof process.getuid!=='function'||before.uid!==process.getuid()||before.size<min||before.size>max)
   return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
  const buffer=Buffer.alloc(max+1);let bytes=0;
  while(bytes<buffer.length){const n=readSync(fd,buffer,bytes,buffer.length-bytes,bytes);if(n===0)break;bytes+=n;}
  const after=fstatSync(fd);
  if(bytes<min||bytes>max||bytes!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.nlink!==1||after.mode!==before.mode||after.uid!==before.uid)
   return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
  return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytes));
 }catch{return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');}finally{closeSync(fd);}
}
function privateSecret(path:string):string {
 const value=privateFile(path,32,COMMAND_READ_LIMITS.maxSecretBytes+1).trim();
 if(value.length<32||value.length>COMMAND_READ_LIMITS.maxSecretBytes||!/^[\x21-\x7e]+$/.test(value))return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
 return value;
}
export interface CommandReadIdentity {tenant:string;product:string;source:string;keyId:string;timestamp:string;nonce:string;signature:string;}
export interface CommandReadAuthority {binding:CommandReadBinding;secret:string;fingerprint:string;bindingId:string;}
const bindingKeys=['keyId','commandTenantId','commandProductId','commandSourceId','localTenantIds','secretFile','enabled','expiresAt','kinds'] as const;
export class CommandReadBindingResolver {
 constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly clock:()=>number=Date.now){}
 enabled(){return this.env.COMMAND_READ_ENABLED==='true';}
 resolve(identity:Pick<CommandReadIdentity,'tenant'|'product'|'source'|'keyId'>):CommandReadAuthority {
  if(!this.enabled())return commandFailure('COMMAND_READ_DISABLED',404);
  let raw:unknown;
  try{raw=JSON.parse(privateFile(this.env.COMMAND_READ_BINDINGS_FILE,2,COMMAND_READ_LIMITS.maxRegistryBytes));}catch{return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');}
  if(!commandObject(raw)||!exact(raw,['schema_version','bindings'])||raw.schema_version!==COMMAND_BINDINGS_SCHEMA||!Array.isArray(raw.bindings)||raw.bindings.length<1||raw.bindings.length>COMMAND_READ_LIMITS.maxBindings)
   return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
  const keys=new Set<string>(),scopes=new Set<string>(),paths=new Set<string>(),secrets=new Set<string>();
  let selected:CommandReadAuthority|undefined;
  for(const item of raw.bindings){
   if(!commandObject(item)||!exact(item,bindingKeys)||![item.keyId,item.commandTenantId,item.commandProductId,item.commandSourceId].every(commandId)||typeof item.enabled!=='boolean'||!commandIso(item.expiresAt)||
    !Array.isArray(item.localTenantIds)||item.localTenantIds.length<1||item.localTenantIds.length>COMMAND_READ_LIMITS.maxLocalTenants||!item.localTenantIds.every(commandId)||new Set(item.localTenantIds).size!==item.localTenantIds.length||
    !Array.isArray(item.kinds)||item.kinds.length!==2||!item.kinds.includes('health')||!item.kinds.every(x=>COMMAND_READ_KINDS.includes(x))||new Set(item.kinds).size!==item.kinds.length||
    typeof item.secretFile!=='string'||!isAbsolute(item.secretFile)||normalize(item.secretFile)!==item.secretFile||item.secretFile.length>4096)
    return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
   const b:CommandReadBinding={keyId:item.keyId as string,commandTenantId:item.commandTenantId as string,commandProductId:item.commandProductId as string,commandSourceId:item.commandSourceId as string,
    localTenantIds:[...item.localTenantIds as string[]].sort(),secretFile:item.secretFile,enabled:item.enabled,expiresAt:item.expiresAt,kinds:[...item.kinds as CommandReadKind[]].sort()};
   const scope=JSON.stringify([b.commandTenantId,b.commandProductId,b.commandSourceId]);
   if(keys.has(b.keyId)||scopes.has(scope)||paths.has(b.secretFile))return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
   keys.add(b.keyId);scopes.add(scope);paths.add(b.secretFile);
   if(!b.enabled||Date.parse(b.expiresAt)<=this.clock())continue;
   const secret=privateSecret(b.secretFile),secretHash=createHash('sha256').update(secret,'utf8').digest('hex');
   if(secrets.has(secretHash))return commandFailure('COMMAND_READ_CONFIGURATION_INVALID');
   secrets.add(secretHash);
   if(b.keyId===identity.keyId&&b.commandTenantId===identity.tenant&&b.commandProductId===identity.product&&b.commandSourceId===identity.source){
    selected={binding:b,secret,fingerprint:createHash('sha256').update(JSON.stringify(b)).update('\0').update(secret,'utf8').digest('hex'),
     bindingId:createHash('sha256').update(JSON.stringify([b.commandTenantId,b.commandProductId,b.commandSourceId,b.keyId])).digest('hex')};
   }
  }
  return selected??commandFailure('COMMAND_READ_AUTH_DENIED',401);
 }
}

export function parseCommandReadIdentity(headers:Record<string,string|string[]|undefined>):CommandReadIdentity {
 const get=(key:string)=>{const v=headers['x-fm-command-'+key];return typeof v==='string'?v:'';};
 const x={tenant:get('tenant'),product:get('product'),source:get('source'),keyId:get('key-id'),timestamp:get('timestamp'),nonce:get('nonce'),signature:get('signature')};
 if(![x.tenant,x.product,x.source,x.keyId].every(commandId)||!/^\d{1,12}$/.test(x.timestamp)||String(Number(x.timestamp))!==x.timestamp||!Number.isSafeInteger(Number(x.timestamp))||!/^([a-f0-9]{32})$/.test(x.nonce)||!/^([a-f0-9]{64})$/.test(x.signature))
  return commandFailure('COMMAND_READ_AUTH_DENIED',401);
 return x;
}
export function commandRequestSignature(secret:string,identity:Omit<CommandReadIdentity,'signature'>,body:Buffer):string {
 const text=[COMMAND_REQUEST_SIGNATURE_DOMAIN,'POST',COMMAND_READ_PATH,identity.tenant,identity.product,identity.source,identity.keyId,identity.timestamp,identity.nonce,createHash('sha256').update(body).digest('hex')].join('\n');
 return createHmac('sha256',Buffer.from(secret,'utf8')).update(text,'utf8').digest('hex');
}
export function authenticateCommandRead(authority:CommandReadAuthority,identity:CommandReadIdentity,body:Buffer,now:number):void {
 const seconds=Number(identity.timestamp),current=Math.floor(now/1000);
 if(!Number.isSafeInteger(current)||seconds<current-300||seconds>current+30)return commandFailure('COMMAND_READ_AUTH_DENIED',401);
 const expected=Buffer.from(commandRequestSignature(authority.secret,identity,body),'hex'),received=Buffer.from(identity.signature,'hex');
 if(expected.length!==received.length||!timingSafeEqual(expected,received))return commandFailure('COMMAND_READ_AUTH_DENIED',401);
}
export function parseCommandReadBody(raw:Buffer):CommandReadRequest {
 if(raw.length<2||raw.length>COMMAND_READ_LIMITS.maxRequestBytes)return commandFailure('COMMAND_READ_BODY_INVALID',400);
 let input:unknown;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return commandFailure('COMMAND_READ_BODY_INVALID',400);}
 if(!commandObject(input)||input.schema_version!==COMMAND_READ_SCHEMA||!COMMAND_READ_KINDS.includes(input.kind as CommandReadKind)||Object.keys(input).some(k=>!['schema_version','kind','window_days'].includes(k)))return commandFailure('COMMAND_READ_BODY_INVALID',400);
 if(input.kind!=='usage'&&Object.hasOwn(input,'window_days')||Object.hasOwn(input,'window_days')&&(!Number.isSafeInteger(input.window_days)||Number(input.window_days)<1||Number(input.window_days)>31))return commandFailure('COMMAND_READ_BODY_INVALID',400);
 return input as unknown as CommandReadRequest;
}
export function commandResponseSignature(secret:string,nonce:string,status:number,raw:Buffer):string {
 return createHmac('sha256',Buffer.from(secret,'utf8')).update([COMMAND_RESPONSE_SIGNATURE_DOMAIN,nonce,String(status),createHash('sha256').update(raw).digest('hex')].join('\n'),'utf8').digest('hex');
}
