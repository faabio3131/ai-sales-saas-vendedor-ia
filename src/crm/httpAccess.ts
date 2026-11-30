import type {Request} from 'express';
import type {TenantContext} from '../types/contracts';
import type {Customer} from '../customers/model';
import {ApplicationError} from '../infrastructure/errors';
import {crmId} from '../infrastructure/crmWrites';
import {evolutionCustomerPhone} from '../orders/evolutionEvidence';
import {canAdministerCrm,canReadOperationalCustomers,canReadFoodContacts} from './access';

const denied=()=>new ApplicationError({category:'FORBIDDEN',code:'CRM_ROLE_DENIED',message:'CRM access is not authorized for this role.'});
export function requireCrmContext(req:Request,access:'ADMIN'|'CUSTOMER_READ'):TenantContext{
  // tenantContext is populated by the authenticated, per-request membership middleware.
  const ctx=req.tenantContext;
  if(!ctx?.tenantId||!ctx.userId||!req.authPrincipal?.authUserId)
    throw new ApplicationError({category:'FORBIDDEN',code:'TENANT_CONTEXT_REQUIRED',message:'Authenticated tenant context is required.'});
  if(!(access==='ADMIN'?canAdministerCrm(ctx.role):canReadOperationalCustomers(ctx.role)))throw denied();
  return ctx;
}
export function requireCrmRevision(body:unknown,allowMissingRecord=false):void{
  const v=body&&typeof body==='object'&&!Array.isArray(body)&&Object.hasOwn(body,'expectedUpdatedAt')
    ?(body as {expectedUpdatedAt?:unknown}).expectedUpdatedAt:undefined;
  if(allowMissingRecord&&v===null)return;
  if(typeof v!=='string'||!v||!Number.isFinite(Date.parse(v)))
    throw new ApplicationError({category:'VALIDATION',code:'CRM_REVISION_REQUIRED',message:'A current CRM revision is required.'});
}
export type CustomerView={kind:'ADMIN'}|{kind:'DIRECTORY'}|{kind:'FOOD';unitId:string};
export function customerView(req:Request,ctx:TenantContext):CustomerView{
  const {view,unitId}=req.query;
  if(view===undefined&&unitId===undefined)return {kind:canAdministerCrm(ctx.role)?'ADMIN':'DIRECTORY'};
  if(view==='directory'&&unitId===undefined)return {kind:'DIRECTORY'};
  if(view==='food'){
    if(!canReadFoodContacts(ctx.role))throw denied();
    // This identifies the existing operational view, not a new unit membership grant.
    return {kind:'FOOD',unitId:crmId(unitId)};
  }
  throw new ApplicationError({category:'VALIDATION',code:'CRM_INPUT_INVALID',message:'Invalid customer view.'});
}
export type CustomerDirectoryEntry=Pick<Customer,'id'|'tenantId'|'name'|'status'>;
export type FoodContactEntry=CustomerDirectoryEntry&Pick<Customer,'phone'|'externalIdentities'>;
export function projectCustomer(row:Customer,ctx:TenantContext,view:CustomerView):Customer|CustomerDirectoryEntry|FoodContactEntry|null{
  if(row.tenantId!==ctx.tenantId)throw new ApplicationError({category:'FORBIDDEN',code:'CRM_SCOPE_INVALID',message:'Invalid customer scope.'});
  if(view.kind==='ADMIN')return row;
  const base:CustomerDirectoryEntry={id:row.id,tenantId:row.tenantId,name:row.name,status:row.status};
  if(view.kind==='DIRECTORY')return base;
  try{
    // Same evidence predicate as the order engine; never disclose other external identities.
    const phone=evolutionCustomerPhone({tenantId:ctx.tenantId,unitId:view.unitId,customerId:row.id},row);
    return {...base,phone,externalIdentities:[{source:'evolution',value:view.unitId+':'+phone}]};
  }catch(e){
    if(e instanceof ApplicationError&&e.code==='ORDER_EVOLUTION_EVIDENCE_UNVERIFIED')return null;
    throw e;
  }
}
