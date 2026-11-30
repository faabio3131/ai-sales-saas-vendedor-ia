import {Router,type Request} from 'express';
import {ApplicationError} from '../infrastructure/errors';
import {requireFinanceAdmin} from './service';
import {HorizontalFinanceService,askHorizontal} from './horizontalService';
function context(req:Request){
 if(!req.tenantContext)throw new ApplicationError({category:'FORBIDDEN',code:'FINANCE_TENANT_REQUIRED',message:'Authenticated tenant required.'});
 requireFinanceAdmin(req.tenantContext);return req.tenantContext;
}
export function createHorizontalFinanceRouter(service=new HorizontalFinanceService()){
 const router=Router();
 router.get('/units/:unitId/report',async(req,res,next)=>{
  try{res.json({ok:true,data:await service.report(context(req),req.params.unitId,{period:req.query.period,anchor:req.query.anchor})});}
  catch(e){next(e);}
 });
 router.post('/units/:unitId/ask',async(req,res,next)=>{
  try{res.json({ok:true,data:await askHorizontal(service,context(req),req.params.unitId,req.body)});}
  catch(e){next(e);}
 });
 return router;
}
