import express,{Router,type Request,type Response,type NextFunction} from 'express';
import {
 COMMAND_LICENSE_APPLY_PATH,COMMAND_LICENSE_RECEIPT_PATH,COMMAND_LICENSE_FENCE_PATH,COMMAND_LICENSE_LIMITS,COMMAND_LICENSE_RESPONSE_SCHEMA,
 CommandLicenseError,licenseFailure,commandLicenseSha256,commandLicenseResponseSignature,parseCommandLicenseMutationBody,parseCommandLicenseReceiptBody,COMMAND_LICENSE_TRANSITION_SCHEMA,
} from './licenseContract';
import type {CommandLicenseKind,CommandLicenseIdentity,CommandLicensePrincipal,CommandLicenseResponse} from './licenseContract';
import {CommandLicenseBindingResolver,authenticateCommandLicense,parseCommandLicenseIdentity,type CommandLicenseAuthority} from './licenseSecurity';
import {CommandLicenseDomainError,type CommandLicenseRepository,type CommandLicenseNonceStore} from './licenseDomain';
import {FirestoreCommandLicenseRepository,FirestoreCommandLicenseNonceStore} from './licenseFirestore';

export interface CommandLicenseRouterOptions {
 env?:NodeJS.ProcessEnv;clock?:()=>number;repository?:CommandLicenseRepository;nonceStore?:CommandLicenseNonceStore;timeoutMs?:number;
}
interface AuthenticatedAttempt {kind:CommandLicenseKind;identity:CommandLicenseIdentity;authority:CommandLicenseAuthority;raw:Buffer;}

/** Mounted before JSON/browser middleware at /internal/v1/command/licenses.
 * HMAC authenticates the issuer; the repository's transactional binding alone
 * authorizes license writes. No Firebase session or read binding is promoted. */
export function createCommandLicenseRouter(options:CommandLicenseRouterOptions={}):Router {
 const router=Router({strict:true}),clock=options.clock??Date.now,resolver=new CommandLicenseBindingResolver(options.env??process.env,clock);
 const repository=options.repository??new FirestoreCommandLicenseRepository(undefined,clock),nonces=options.nonceStore??new FirestoreCommandLicenseNonceStore(),timeout=options.timeoutMs??COMMAND_LICENSE_LIMITS.timeoutMs;
 if(!Number.isSafeInteger(timeout)||timeout<1||timeout>COMMAND_LICENSE_LIMITS.timeoutMs)throw new Error('Command license deadline invalid.');
 const attempts=new WeakMap<Response,AuthenticatedAttempt>();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Pragma','no-cache');next();});
 router.use((req,_res,next)=>{
  try{
   if(!resolver.enabled())licenseFailure('COMMAND_LICENSE_DISABLED',404);
   if(req.method!=='POST')licenseFailure('COMMAND_LICENSE_METHOD_DENIED',405);
   if(req.originalUrl!==COMMAND_LICENSE_APPLY_PATH&&req.originalUrl!==COMMAND_LICENSE_RECEIPT_PATH&&req.originalUrl!==COMMAND_LICENSE_FENCE_PATH||req.headers['content-encoding']!==undefined||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers['content-type']??'')))licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
   next();
  }catch(error){next(error);}
 });
 router.use(express.raw({type:'application/json',inflate:false,limit:COMMAND_LICENSE_LIMITS.maxBodyBytes}));
 function handler(kind:CommandLicenseKind){return (req:Request,res:Response,next:NextFunction)=>{void(async()=>{
  if(!Buffer.isBuffer(req.body))licenseFailure('COMMAND_LICENSE_BODY_INVALID',400);
  const raw=req.body as Buffer,identity=parseCommandLicenseIdentity(req.headers),authority=resolver.resolve(identity),now=clock();
  authenticateCommandLicense(authority,kind,identity,raw,now);
  attempts.set(res,{kind,identity,authority,raw});
  const request=kind==='receipt'?parseCommandLicenseReceiptBody(raw):parseCommandLicenseMutationBody(raw);
  if(request.scope.command_tenant_id!==identity.tenant||request.scope.command_product_id!==identity.product||request.scope.command_source_id!==identity.source)licenseFailure('COMMAND_LICENSE_SCOPE_DENIED',403);
  const principal:CommandLicensePrincipal={tenant:identity.tenant,product:identity.product,source:identity.source,keyId:identity.keyId,generation:identity.generation};
  let expired=false,timer:ReturnType<typeof setTimeout>|undefined;
  const assertCurrentAuthority=()=>{
   if(expired)licenseFailure('COMMAND_LICENSE_UNAVAILABLE');
   const current=resolver.resolve(identity);
   if(current.fingerprint!==authority.fingerprint)licenseFailure('COMMAND_LICENSE_AUTH_DENIED',401);
   authenticateCommandLicense(current,kind,identity,raw,clock());
   return current;
  };
  try{
   const work=async()=>{
    if(!await nonces.claim(authority.bindingId,identity.nonce,now,Math.max(now+330000,(Number(identity.timestamp)+301)*1000)))licenseFailure('COMMAND_LICENSE_REPLAY_DENIED',409);
    assertCurrentAuthority();
    const attempt={assertCurrentAuthority};
    if(kind==='receipt')return repository.receipt(parseCommandLicenseReceiptBody(raw),principal,clock(),attempt);
    const mutation=parseCommandLicenseMutationBody(raw);
    if(kind==='fence'){if(mutation.schema_version!==COMMAND_LICENSE_TRANSITION_SCHEMA||!['SUSPEND','MIGRATE_PLAN','REACTIVATE','REFUND_REVOKE'].includes(mutation.action)||!repository.fence)return licenseFailure('COMMAND_LICENSE_FENCE_UNAVAILABLE',503);return repository.fence(mutation,principal,commandLicenseSha256(raw),clock(),attempt);}
    if(mutation.schema_version===COMMAND_LICENSE_TRANSITION_SCHEMA){if(!repository.transition) return licenseFailure('COMMAND_LICENSE_LIFECYCLE_UNAVAILABLE',503);return repository.transition(mutation,principal,commandLicenseSha256(raw),clock(),attempt);}
    return repository.apply(mutation,principal,commandLicenseSha256(raw),clock(),attempt);
   };
   const data=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new CommandLicenseError('COMMAND_LICENSE_UNAVAILABLE'));},timeout);})]);
   const current=assertCurrentAuthority();
   const response:CommandLicenseResponse={schema_version:COMMAND_LICENSE_RESPONSE_SCHEMA,kind,scope:request.scope,command_id:request.command_id,request_nonce:identity.nonce,data};
   const body=Buffer.from(JSON.stringify(response),'utf8');
   if(body.length>COMMAND_LICENSE_LIMITS.maxResponseBytes)licenseFailure('COMMAND_LICENSE_CAPACITY_EXCEEDED');
   res.status(200);res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('x-fm-command-response-signature',commandLicenseResponseSignature(current.secret,kind,identity.nonce,200,body));res.end(body);
  }finally{if(timer)clearTimeout(timer);}
 })().catch(next);};}
 router.post('/apply',handler('apply'));router.post('/receipt',handler('receipt'));router.post('/fence',handler('fence'));
 router.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
  const size=error&&typeof error==='object'&&'type' in error&&error.type==='entity.too.large',known=error instanceof CommandLicenseError||error instanceof CommandLicenseDomainError;
  const code=known?error.code:size?'COMMAND_LICENSE_BODY_TOO_LARGE':'COMMAND_LICENSE_UNAVAILABLE',status=known?error.status:size?413:503;
  const body=Buffer.from(JSON.stringify({ok:false,error:{code}}),'utf8'),attempt=attempts.get(res);
  // An authenticated, still authorized issuer may verify a rejection. A 503
  // still denotes uncertain delivery and never claims the absence of a commit.
  if(attempt){try{
   const current=resolver.resolve(attempt.identity);
   if(current.fingerprint===attempt.authority.fingerprint){authenticateCommandLicense(current,attempt.kind,attempt.identity,attempt.raw,clock());res.setHeader('x-fm-command-response-signature',commandLicenseResponseSignature(current.secret,attempt.kind,attempt.identity.nonce,status,body));}
  }catch{/* A revoked/rotated key must not obtain a signed response. */}}
  res.status(status);res.setHeader('Content-Type','application/json; charset=utf-8');res.end(body);
 });
 return router;
}
