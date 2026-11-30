import {Router,type Request} from 'express';
import {requireBusinessAdmin} from '../business/service';
import type {TenantContext} from '../types/contracts';
import {fiscalError} from './nfcoreBridge';
import {fiscalWorkspaceRuntime,fiscalWorkspaceScopes} from './nfcoreWorkspaceRuntime';
import type {FiscalWorkspaceService} from './nfcoreWorkspace';
type WorkspacePort=Pick<FiscalWorkspaceService,'query'|'proposeCatalog'|'source'|'proposeReview'|'prepare'>;
interface Dependencies {
 // The singular adapter remains for callers qualified before multi-unit discovery.
 scope?:(ctx:TenantContext)=>{tenantId:string;unitId:string}|null;
 scopes?:(ctx:TenantContext)=>Array<{tenantId:string;unitId:string}>;
 runtime:(ctx:TenantContext,unitId:string)=>WorkspacePort;
}
function context(req:Request):TenantContext{
 const ctx=req.tenantContext;
 if(!ctx?.userId||!req.authPrincipal?.authUserId)return fiscalError('NFCORE_WORKSPACE_AUTH_REQUIRED','FORBIDDEN');
 requireBusinessAdmin(ctx);return ctx;
}
export function createFiscalWorkspaceRouter(deps:Dependencies={scopes:fiscalWorkspaceScopes,runtime:fiscalWorkspaceRuntime}){
 const router=Router();
 const available=(ctx:TenantContext)=>{
  const single=deps.scopes?null:deps.scope?.(ctx);
  const rows=deps.scopes?deps.scopes(ctx):single?[single]:[];
  if(rows.some(s=>s.tenantId!==ctx.tenantId)||new Set(rows.map(s=>s.unitId)).size!==rows.length)
   return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
  return rows;
 };
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 router.get('/status',(req,res,next)=>{
  try{const ctx=context(req),scopes=available(ctx);
   res.json({ok:true,data:{tenantId:ctx.tenantId,unitId:scopes.length===1?scopes[0].unitId:null,unitIds:scopes.map(s=>s.unitId),enabled:scopes.length>0,environment:'homologation',automaticIssuanceAuthorized:false}});
  }catch(e){next(e);}
 });
 const actions=['query','catalog-proposal','source','review-proposal','prepare'] as const;
 for(const action of actions)router.post('/units/:unitId/'+action,async(req,res,next)=>{
  try{
   const ctx=context(req),unit=String(req.params.unitId),scope=available(ctx).find(s=>s.unitId===unit);
   if(!scope||!req.is('application/json'))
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
