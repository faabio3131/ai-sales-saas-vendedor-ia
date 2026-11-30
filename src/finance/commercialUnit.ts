import {createHash} from 'node:crypto';
import type {Firestore,Transaction} from 'firebase-admin/firestore';
import {ApplicationError} from '../infrastructure/errors';
import type {TenantContext} from '../types/contracts';
import {requireBusinessScope} from '../business/service';
import {BUSINESS_VERTICALS,type BusinessProfileRevision,type BusinessVertical,type OperationMode} from '../business/model';
import {capabilityTemplate,capabilityManifest} from '../capabilities/catalog';
import type {CapabilityAssignment} from '../capabilities/model';
import {planAllows} from '../retail/plan';
import type {Subscription} from '../plans/model';
import {readMembershipStringField} from '../tenancy/firebaseMembershipRepository';

export interface CommercialUnitBinding {
 profileVersion:number;assignmentVersion:number;vertical:BusinessVertical;operationMode:OperationMode;
 boundAt:string;boundBy:string;
}
export type CommercialFeature='QUOTE'|'PAYMENTS';
const operators=['OWNER','ADMIN','MANAGER','ATTENDANT','OPERATOR','STAFF','CASHIER'];
export function commercialDenied(code:string,category:'FORBIDDEN'|'CONFLICT'|'VALIDATION'='FORBIDDEN'):never{
 throw new ApplicationError({category,code,message:'Commercial unit authority is missing or inconsistent.'});
}
export function commercialScope(ctx:TenantContext,unit:unknown){
 if(typeof unit!=='string'||!/^[A-Za-z0-9_-]{1,96}$/.test(unit))return commercialDenied('COMMERCIAL_UNIT_REQUIRED','VALIDATION');
 if(typeof ctx.userId!=='string'||!ctx.userId||ctx.userId.includes('/')||!operators.includes(ctx.role??''))
  return commercialDenied('COMMERCIAL_OPERATOR_REQUIRED');
 return requireBusinessScope(ctx,unit);
}
export function isCommercialBinding(v:unknown):v is CommercialUnitBinding{
 if(!v||typeof v!=='object'||Array.isArray(v))return false;
 const b=v as CommercialUnitBinding;
 return Number.isSafeInteger(b.profileVersion)&&b.profileVersion>0&&Number.isSafeInteger(b.assignmentVersion)&&b.assignmentVersion>0&&
  BUSINESS_VERTICALS.includes(b.vertical)&&['NATIVE_OPERATIONS','INTEGRATED_OPERATIONS'].includes(b.operationMode)&&
  typeof b.boundAt==='string'&&Number.isFinite(Date.parse(b.boundAt))&&new Date(b.boundAt).toISOString()===b.boundAt&&
  typeof b.boundBy==='string'&&b.boundBy.trim().length>0;
}
export function sameCommercialBinding(a:CommercialUnitBinding|undefined,b:CommercialUnitBinding|undefined){
 if(!a||!b)return a===b;
 return isCommercialBinding(a)&&isCommercialBinding(b)&&
  (['profileVersion','assignmentVersion','vertical','operationMode','boundAt','boundBy'] as const).every(k=>a[k]===b[k]);
}
/** No default unit or client-supplied authority. Read all fences inside the
 * transaction that creates the commitment or reserves the payment. */
export async function readCommercialUnit(db:Firestore,tx:Transaction,ctx:TenantContext,unit:unknown,feature:CommercialFeature,now:Date):Promise<CommercialUnitBinding>{
 const s=commercialScope(ctx,unit),key=createHash('sha256').update(JSON.stringify([s.tenantId,s.unitId])).digest('hex');
 const p=db.collection('businessProfiles').doc(key),a=db.collection('unitCapabilityAssignments').doc(key);
 const [member,profilePointer,assignmentPointer,subscription]=await Promise.all([
  tx.get(db.collection('users').doc(ctx.userId!)),tx.get(p),tx.get(a),tx.get(db.collection('subscriptions').doc(s.tenantId))
 ]);
 const membership=member.data();
 if(!membership||readMembershipStringField(membership,'tenantId')!==s.tenantId||
  readMembershipStringField(membership,'status')!=='ACTIVE'||readMembershipStringField(membership,'role')!==ctx.role||
  !readMembershipStringField(membership,'authUserId'))return commercialDenied('COMMERCIAL_MEMBERSHIP_REQUIRED');
 const t=now.toISOString(),pv=profilePointer.get('latestVersion'),av=assignmentPointer.get('latestVersion');
 for(const pointer of [profilePointer,assignmentPointer])if(!pointer.exists||pointer.get('tenantId')!==s.tenantId||pointer.get('unitId')!==s.unitId)
  return commercialDenied('COMMERCIAL_UNIT_NOT_CONFIGURED');
 if(!Number.isSafeInteger(pv)||pv<1||!Number.isSafeInteger(av)||av<1)return commercialDenied('COMMERCIAL_UNIT_NOT_CONFIGURED');
 if(!planAllows(subscription.data() as Subscription|undefined,s.tenantId,now.valueOf(),feature))
  return commercialDenied('COMMERCIAL_PLAN_FEATURE_REQUIRED');
 const [profile,assignment]=await Promise.all([
  tx.get(p.collection('versions').where('effectiveFrom','<=',t).orderBy('effectiveFrom','desc').limit(1)),
  tx.get(a.collection('versions').doc(String(av)))
 ]);
 const pr=profile.docs[0]?.data() as BusinessProfileRevision|undefined,ar=assignment.data() as CapabilityAssignment|undefined;
 if(!pr||!ar||pr.tenantId!==s.tenantId||pr.unitId!==s.unitId||ar.tenantId!==s.tenantId||ar.unitId!==s.unitId||
  pr.version!==pv||profile.docs[0]?.id!==String(pv)||ar.version!==av||ar.schemaVersion!==1||ar.templateVersion!==1||
  pr.expiresAt&&pr.expiresAt<=t||ar.state!=='ENABLED_INTERNAL'||ar.vertical!==pr.capabilityRegistry.vertical||
  ar.operationMode!==pr.capabilityRegistry.operationMode||!Array.isArray(ar.enabledCapabilities)||
  !ar.enabledCapabilities.includes('CORE_CUSTOMERS'))return commercialDenied('COMMERCIAL_CAPABILITY_REQUIRED');
 const template=capabilityTemplate(ar.templateId);
 if(!template||template.vertical!==ar.vertical||!ar.enabledCapabilities.every(c=>template.capabilities.includes(c)&&
  capabilityManifest(c)?.maturity==='READY_INTERNAL'&&capabilityManifest(c)!.dependsOn.every(d=>ar.enabledCapabilities.includes(d))))
  return commercialDenied('COMMERCIAL_CAPABILITY_REQUIRED');
 const binding:CommercialUnitBinding={profileVersion:pv,assignmentVersion:av,vertical:ar.vertical,operationMode:ar.operationMode,boundAt:t,boundBy:ctx.userId!};
 if(!isCommercialBinding(binding))return commercialDenied('COMMERCIAL_UNIT_NOT_CONFIGURED');
 return binding;
}
