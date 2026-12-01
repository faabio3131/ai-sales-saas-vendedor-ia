import {createHash} from 'node:crypto';
import {ApplicationError} from '../infrastructure/errors';
import {getPlanDefinition} from './catalog';
import type {FeatureCode,PlanCatalogReference,PlanCode,PlanDefinition,Subscription} from './model';
import snapshotV1 from './catalogs/t12-v1.json';

/** Published snapshots are append-only. A future default catalogue must not
 * change the entitlement purchased under this version. Object keys are sorted
 * recursively; arrays retain the frozen snapshot order. No trailing newline. */
export const T12_CATALOG_V1_VERSION='atendevendeia.t12.v1';
export const T12_CATALOG_V1_SHA256='b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918';
function canonical(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonical);
 if(value!==null&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]));
 return value;
}
export const T12_CATALOG_V1_CANONICAL_JSON=JSON.stringify(canonical(snapshotV1));
if(snapshotV1.schema_version!=='atendevendeia.plan-catalog.v1'||snapshotV1.version!==T12_CATALOG_V1_VERSION||snapshotV1.product_code!=='ATENDEVENDEIA'||
 createHash('sha256').update(T12_CATALOG_V1_CANONICAL_JSON,'utf8').digest('hex')!==T12_CATALOG_V1_SHA256)
 throw new Error('PLAN_CATALOG_SNAPSHOT_CORRUPT');

export const T12_CATALOG_V1_REFERENCE:Readonly<PlanCatalogReference>=Object.freeze({version:T12_CATALOG_V1_VERSION,sha256:T12_CATALOG_V1_SHA256});
const codes:readonly PlanCode[]=['BASIC','STANDARD','PRO','PREMIUM'];
const plans=Object.freeze(Object.fromEntries(codes.map(code=>{
 const source=snapshotV1.plans[code];
 const plan:PlanDefinition=Object.freeze({code,features:Object.freeze([...source.features] as FeatureCode[]),limits:Object.freeze({...source.limits})});
 return [code,plan];
})) as Readonly<Record<PlanCode,PlanDefinition>>);

function object(value:unknown):value is Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const prototype=Object.getPrototypeOf(value);
 return prototype===Object.prototype||prototype===null;
}
function invalid():never{
 throw new ApplicationError({category:'FORBIDDEN',code:'SUBSCRIPTION_CATALOG_INVALID',message:'Subscription catalogue reference is invalid.'});
}

/** This resolver only admits locally published versions, never a body-provided
 * feature/limit catalogue or a fallback to a different default version. */
export function getVersionedPlanDefinition(reference:PlanCatalogReference,code:PlanCode):PlanDefinition{
 if(!object(reference)||Object.keys(reference).length!==2||
  reference.version!==T12_CATALOG_V1_VERSION||reference.sha256!==T12_CATALOG_V1_SHA256||
  !codes.includes(code))return invalid();
 return plans[code];
}

/** Legacy subscriptions omit every Command selector until explicit adoption.
 * C04 subscriptions must carry both the source marker and exact catalogue ref.
 * Foreign or incomplete metadata is never silently reinterpreted as legacy.
 * Overrides may repeat canonical values but cannot add or change any limit. */
export function resolveSubscriptionPlan(subscription:Subscription):PlanDefinition{
 if(!object(subscription)||!codes.includes(subscription.planCode))return invalid();
 if(Object.hasOwn(subscription,'commandCatalog')||Object.hasOwn(subscription,'commandLicense'))return invalid();
 const hasSource=Object.hasOwn(subscription,'source'),hasCatalogRef=Object.hasOwn(subscription,'catalogRef');
 if(!hasSource&&!hasCatalogRef)return getPlanDefinition(subscription.planCode);
 if(!hasSource||!hasCatalogRef||subscription.source!=='COMMAND_C04'||subscription.catalogRef===undefined)return invalid();
 const plan=getVersionedPlanDefinition(subscription.catalogRef,subscription.planCode);
 const limits=subscription.effectiveLimits;
 if(limits!==undefined&&(!object(limits)||Object.keys(limits).some(key=>
  !Object.hasOwn(plan.limits,key)||!Number.isSafeInteger(limits[key])||limits[key]!==plan.limits[key])))return invalid();
 return plan;
}

export function resolveSubscriptionLimits(subscription:Subscription):Record<string,number>{
 const plan=resolveSubscriptionPlan(subscription);
 return subscription.source==='COMMAND_C04'?{...plan.limits}:{...plan.limits,...(subscription.effectiveLimits??{})};
}
