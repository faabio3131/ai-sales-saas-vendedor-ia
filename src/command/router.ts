import express,{Router,type Request,type Response,type NextFunction} from 'express';
import {COMMAND_READ_LIMITS,COMMAND_READ_PATH,COMMAND_RESPONSE_SCHEMA,type CommandReadNonceStore,type CommandReadRepository} from './contracts';
import {CommandReadService} from './readModel';
import {FirestoreCommandReadNonceStore,FirestoreCommandReadRepository} from './firestore';
import {CommandReadBindingResolver,CommandReadError,authenticateCommandRead,commandFailure,commandResponseSignature,parseCommandReadBody,parseCommandReadIdentity} from './security';

export interface CommandReadRouterOptions {
 env?:NodeJS.ProcessEnv;
 clock?:()=>number;
 repository?:CommandReadRepository;
 nonceStore?:CommandReadNonceStore;
 readTimeoutMs?:number;
}
/** Separate from browser/Firebase session authority: only a server-managed,
 * exact-scope signed binding can enter this read-only boundary. */
export function createCommandReadRouter(options:CommandReadRouterOptions={}):Router {
 const router=Router({strict:true}),clock=options.clock??Date.now,resolver=new CommandReadBindingResolver(options.env??process.env,clock);
 const service=new CommandReadService(options.repository??new FirestoreCommandReadRepository(),clock),nonces=options.nonceStore??new FirestoreCommandReadNonceStore();
 const deadline=options.readTimeoutMs??COMMAND_READ_LIMITS.readTimeoutMs;
 if(!Number.isSafeInteger(deadline)||deadline<1||deadline>COMMAND_READ_LIMITS.readTimeoutMs)throw new Error('Command read deadline invalid.');
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Pragma','no-cache');next();});
 router.use((req,_res,next)=>{
  try{
   if(!resolver.enabled())commandFailure('COMMAND_READ_DISABLED',404);
   if(req.method!=='POST')commandFailure('COMMAND_READ_METHOD_DENIED',405);
   if(req.originalUrl!==COMMAND_READ_PATH||req.headers['content-encoding']!==undefined||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers['content-type']??'')))commandFailure('COMMAND_READ_BODY_INVALID',400);
   next();
  }catch(e){next(e);}
 });
 router.use(express.raw({type:'application/json',inflate:false,limit:COMMAND_READ_LIMITS.maxRequestBytes}));
 router.post('/',(req,res,next)=>{void (async()=>{
  if(!Buffer.isBuffer(req.body))commandFailure('COMMAND_READ_BODY_INVALID',400);
  const raw=req.body as Buffer,identity=parseCommandReadIdentity(req.headers),authority=resolver.resolve(identity),now=clock();
  authenticateCommandRead(authority,identity,raw,now);
  const request=parseCommandReadBody(raw);
  if(!authority.binding.kinds.includes(request.kind))commandFailure('COMMAND_READ_SCOPE_DENIED',403);
  let timer:ReturnType<typeof setTimeout>|undefined,expired=false;
  try{
   const work=async()=>{
    // TTL retention exceeds the admissible timestamp window. Duplicate rows
    // are denied independently of TTL cleanup. A late claim cannot start a
    // source read after the overall request deadline has already elapsed.
    if(!await nonces.claim(authority.bindingId,identity.nonce,now,Math.max(now+330000,(Number(identity.timestamp)+301)*1000)))commandFailure('COMMAND_READ_REPLAY_DENIED',409);
    if(expired)commandFailure('COMMAND_READ_UNAVAILABLE');
    return service.read(authority.binding,request);
   };
   const result=await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new CommandReadError('COMMAND_READ_UNAVAILABLE'));},deadline);})]);
   const current=resolver.resolve(identity);
   if(current.fingerprint!==authority.fingerprint)commandFailure('COMMAND_READ_AUTH_DENIED',401);
   authenticateCommandRead(current,identity,raw,clock());
   const body=Buffer.from(JSON.stringify({schema_version:COMMAND_RESPONSE_SCHEMA,kind:request.kind,scope:{command_tenant_id:identity.tenant,command_product_id:identity.product,command_source_id:identity.source},as_of:result.asOf,request_nonce:identity.nonce,data:result.data}),'utf8');
   if(body.length>COMMAND_READ_LIMITS.maxResponseBytes)commandFailure('COMMAND_READ_CAPACITY_EXCEEDED');
   res.status(200);res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('x-fm-command-response-signature',commandResponseSignature(current.secret,identity.nonce,200,body));res.end(body);
  }finally{if(timer)clearTimeout(timer);}
 })().catch(next);});
 router.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
  const size=error&&typeof error==='object'&&'type' in error&&error.type==='entity.too.large';
  const code=error instanceof CommandReadError?error.code:size?'COMMAND_READ_BODY_TOO_LARGE':'COMMAND_READ_UNAVAILABLE';
  res.status(error instanceof CommandReadError?error.status:size?413:503).json({ok:false,error:{code}});
 });
 return router;
}
