import {Router,type Request} from 'express';
import {requireBusinessAdmin} from '../business/service';
import type {TenantContext} from '../types/contracts';
import {fiscalError} from './nfcoreBridge';
import {fiscalWorkspaceRuntime,fiscalWorkspaceScope} from './nfcoreWorkspaceRuntime';
import type {FiscalWorkspaceService} from './nfcoreWorkspace';
type WorkspacePort=Pick<FiscalWorkspaceService,'query'|'proposeCatalog'|'source'|'proposeReview'|'prepare'>;
interface Dependencies {
 scope:(ctx:TenantContext)=>{tenantId:string;unitId:string}|null;
 runtime:(ctx:TenantContext,unitId:string)=>WorkspacePort;
}
function context(req:Request):TenantContext{
 const ctx=req.tenantContext;
 if(!ctx?.userId||!req.authPrincipal?.authUserId)return fiscalError('NFCORE_WORKSPACE_AUTH_REQUIRED','FORBIDDEN');
 requireBusinessAdmin(ctx);return ctx;
}
export function createFiscalWorkspaceRouter(deps:Dependencies={scope:fiscalWorkspaceScope,runtime:fiscalWorkspaceRuntime}){
 const router=Router();
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 router.get('/status',(req,res,next)=>{
  try{const ctx=context(req),scope=deps.scope(ctx);
   if(scope&&scope.tenantId!==ctx.tenantId)return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
   res.json({ok:true,data:{tenantId:ctx.tenantId,unitId:scope?.unitId??null,enabled:!!scope,environment:'homologation',automaticIssuanceAuthorized:false}});
  }catch(e){next(e);}
 });
 const actions=['query','catalog-proposal','source','review-proposal','prepare'] as const;
 for(const action of actions)router.post('/units/:unitId/'+action,async(req,res,next)=>{
  try{
   const ctx=context(req),unit=String(req.params.unitId),scope=deps.scope(ctx);
   if(!scope||scope.tenantId!==ctx.tenantId||scope.unitId!==unit||!req.is('application/json'))
    return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
   // Custom tenant header + JSON and SameSite session prevent simple cross-site form posts.
   // Explicitly reject browser cross-site requests as defense in depth.
   if(req.get('sec-fetch-site')==='cross-site')return fiscalError('NFCORE_WORKSPACE_AUTH_REQUIRED','FORBIDDEN');
   const service=deps.runtime(ctx,unit);
   const data=action==='query'?await service.query(req.body):action==='catalog-proposal'?
    await service.proposeCatalog(req.body,req.get('Idempotency-Key'),ctx.userId!):
    action==='source'?await service.source(req.body):action==='review-proposal'?
    await service.proposeReview(req.body,ctx.userId!):await service.prepare(req.body);
   res.json({ok:true,data:{tenantId:ctx.tenantId,unitId:unit,result:data}});
  }catch(e){next(e);}
 });
 return router;
}
