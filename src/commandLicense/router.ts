import express,{Router,type Request,type Response,type NextFunction} from 'express';
import {
 ATENDE_LICENSE_APPLY_PATH,ATENDE_LICENSE_RECEIPT_PATH,ATENDE_LICENSE_MAX_BYTES,AtendeLicenseContractError,
 assertAtendeLicenseHeaderScope,authenticateLicenseRequest,canonicalLicenseJson,hashLicenseBody,licenseResponseSignature,
 parseAtendeLicenseApply,parseAtendeLicenseIdentity,parseAtendeLicenseReceipt,
 type AtendeLicenseIdentity,type AtendeLicensePath,
} from './contract';
import {CommandLicenseKeyResolver,licenseFailure,type CommandLicenseAuthority} from './config';
import {FirestoreCommandLicenseStore,type CommandLicenseStore} from './firestoreStore';

export const COMMAND_LICENSE_BASE_PATH='/internal/v1/command/licenses';
export interface CommandLicenseRouterOptions {
 env?:NodeJS.ProcessEnv;clock?:()=>number;store?:CommandLicenseStore;requestTimeoutMs?:number;
}
interface ResponseAuthority {path:AtendeLicensePath;identity:AtendeLicenseIdentity;authority:CommandLicenseAuthority;raw:Buffer;}

/** Raw bytes and dedicated HMAC credentials precede all domain access. This
 * route has no browser/session fallback and is disabled without an explicit flag. */
export function createCommandLicenseRouter(options:CommandLicenseRouterOptions={}):Router {
 const router=Router({strict:true}),clock=options.clock??Date.now,resolver=new CommandLicenseKeyResolver(options.env??process.env,clock);
 const store=options.store??new FirestoreCommandLicenseStore(undefined,clock),deadline=options.requestTimeoutMs??15_000;
 if(!Number.isSafeInteger(deadline)||deadline<1||deadline>30_000)throw new Error('Invalid license request deadline.');
 const authenticated=new WeakMap<Request,ResponseAuthority>();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Pragma','no-cache');next();});
 router.use((req,_res,next)=>{
  try{
   if(!resolver.enabled())licenseFailure('ATENDE_LICENSE_DISABLED',404);
   if(req.method!=='POST')licenseFailure('ATENDE_LICENSE_METHOD_DENIED',405);
   if(![ATENDE_LICENSE_APPLY_PATH,ATENDE_LICENSE_RECEIPT_PATH].includes(req.originalUrl))licenseFailure('ATENDE_LICENSE_PATH_INVALID',400);
   if(req.headers['content-encoding']!==undefined||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers['content-type']??'')))licenseFailure('ATENDE_LICENSE_WIRE_INVALID',400);
   next();
  }catch(error){next(error);}
 });
 router.use(express.raw({type:'application/json',inflate:false,limit:ATENDE_LICENSE_MAX_BYTES}));
 router.post(['/apply','/receipt'],(req,res,next)=>{void(async()=>{
  if(!Buffer.isBuffer(req.body))licenseFailure('ATENDE_LICENSE_WIRE_INVALID',400);
  const path=req.originalUrl as AtendeLicensePath,raw=req.body as Buffer,identity=parseAtendeLicenseIdentity(req.headers),authority=resolver.resolve(identity);
  authenticateLicenseRequest(path,authority.secret,identity,raw,clock());
  authenticated.set(req,{path,raw,identity,authority});
  let expired=false,timer:ReturnType<typeof setTimeout>|undefined;
  const assertCurrentAuthority=()=>{
   if(expired)licenseFailure('ATENDE_LICENSE_UNAVAILABLE');
   const current=resolver.resolve(identity);
   if(current.fingerprint!==authority.fingerprint)licenseFailure('ATENDE_LICENSE_AUTH_DENIED',401);
   authenticateLicenseRequest(path,current.secret,identity,raw,clock());
  };
  try{
   const attempt={identity,requestSha256:hashLicenseBody(raw),assertCurrentAuthority};
   const work=()=>{
    if(path===ATENDE_LICENSE_APPLY_PATH){const command=parseAtendeLicenseApply(raw);assertAtendeLicenseHeaderScope(identity,command.scope);return store.apply(command,attempt);}
    const query=parseAtendeLicenseReceipt(raw);assertAtendeLicenseHeaderScope(identity,query.scope);return store.receipt(query,attempt);
   };
   const result=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new AtendeLicenseContractError('ATENDE_LICENSE_UNAVAILABLE',503));},deadline);})]);
   assertCurrentAuthority();
   const body=Buffer.from(canonicalLicenseJson(result),'utf8');
   if(body.length>ATENDE_LICENSE_MAX_BYTES)licenseFailure('ATENDE_LICENSE_RESPONSE_TOO_LARGE');
   res.status(200);res.setHeader('Content-Type','application/json; charset=utf-8');
   res.setHeader('x-fm-command-response-signature',licenseResponseSignature(path,authority.secret,identity.nonce,200,body));res.end(body);
  }finally{if(timer)clearTimeout(timer);}
 })().catch(next);});
 router.use((error:unknown,req:Request,res:Response,_next:NextFunction)=>{
  const size=error!==null&&typeof error==='object'&&'type' in error&&error.type==='entity.too.large';
  const code=error instanceof AtendeLicenseContractError?error.code:size?'ATENDE_LICENSE_BODY_TOO_LARGE':'ATENDE_LICENSE_UNAVAILABLE';
  const status=error instanceof AtendeLicenseContractError?error.status:size?413:503,body=Buffer.from(canonicalLicenseJson({ok:false,error:{code}}));
  const response=authenticated.get(req);
  if(response){
   try{
    const current=resolver.resolve(response.identity);
    if(current.fingerprint===response.authority.fingerprint){
     authenticateLicenseRequest(response.path,current.secret,response.identity,response.raw,clock());
     res.setHeader('x-fm-command-response-signature',licenseResponseSignature(response.path,current.secret,response.identity.nonce,status,body));
    }
   }catch{/* No signed authority is asserted after credential revocation. */}
  }
  res.status(status);res.setHeader('Content-Type','application/json; charset=utf-8');res.end(body);
 });
 return router;
}
