import type {Request} from 'express';
import {requireCrmContext,requireCrmRevision} from '../crm/httpAccess';
import {crmInput} from '../infrastructure/crmWrites';
import {ApplicationError} from '../infrastructure/errors';
import {FirestoreCustomerRepository} from '../customers/firestoreRepository';
import type {WorkspacePage} from './workspacePage';
import {FeatureEntitlementService} from '../plans/service';
import {FirestoreSubscriptionRepository} from '../plans/firestoreRepository';
import type {FeatureCode} from '../plans/model';
import type {TenantContext} from '../types/contracts';
export const requireActivityContext=(req:Request)=>requireCrmContext(req,'ADMIN');
export function activityWrite(req:Request,keys:string[],revision=true){
 const ctx=requireActivityContext(req);crmInput(req.body,keys);
 if(revision)requireCrmRevision(req.body);return ctx;
}
export function unavailablePage():never{throw new ApplicationError({category:'PROVIDER',code:'ACTIVITY_PAGE_UNAVAILABLE',message:'Activity pagination is unavailable.'});}
export async function requireActivityFeature(ctx:TenantContext,feature:FeatureCode){
 if(!await new FeatureEntitlementService(new FirestoreSubscriptionRepository()).canUse(ctx.tenantId,feature))
  throw new ApplicationError({category:'FORBIDDEN',code:'ACTIVITY_FEATURE_DENIED',message:'The current subscription does not authorize this activity.'});
}
export async function withPageCustomers<T extends {customerId:string}>(tenantId:string,page:WorkspacePage<T>,customers=new FirestoreCustomerRepository()){
 const rows=await Promise.all([...new Set(page.items.map(x=>x.customerId))].map(id=>customers.findById(tenantId,id)));
 return {...page,customers:rows.filter(x=>x!==null).map(x=>({id:x.id,tenantId:x.tenantId,name:x.name}))};
}
