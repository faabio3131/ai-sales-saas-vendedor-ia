import {getPlanDefinition} from './catalog';
import type {PlanCatalogReference,PlanCode,PlanDefinition,Subscription} from './model';

export const T12_PLAN_CATALOG_V1_VERSION='atendevendeia.t12.v1';
export const T12_PLAN_CATALOG_V1_SHA256='b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918';
export const T12_PLAN_CATALOG_V1_REFERENCE:Readonly<PlanCatalogReference>=Object.freeze({
 version:T12_PLAN_CATALOG_V1_VERSION,sha256:T12_PLAN_CATALOG_V1_SHA256,
});

function freeze<T>(value:T):T {
 if(value!==null&&typeof value==='object'){
  for(const child of Object.values(value))freeze(child);
  Object.freeze(value);
 }
 return value;
}

/** This is an independent, permanent T12 snapshot. Never derive a published
 * version from the mutable local catalog. A changed right requires a new version. */
export const T12_PLAN_CATALOG_V1=freeze({
 schema_version:'atendevendeia.plan-catalog.v1',product_code:'ATENDEVENDEIA',version:T12_PLAN_CATALOG_V1_VERSION,
 plans:{
  BASIC:{code:'BASIC',features:['MULTISECTOR_OPERATIONS','AI_CHAT','CRM_AUTO','QUOTE'],limits:{aiActionsPerMonth:500,followUpsPerMonth:0,recoveryActionsPerMonth:0}},
  STANDARD:{code:'STANDARD',features:['MULTISECTOR_OPERATIONS','AI_CHAT','CRM_AUTO','FOLLOW_UP','QUOTE','PAYMENTS'],limits:{aiActionsPerMonth:2000,followUpsPerMonth:500,recoveryActionsPerMonth:0}},
  PRO:{code:'PRO',features:['MULTISECTOR_OPERATIONS','AI_CHAT','CRM_AUTO','FOLLOW_UP','SALES_RECOVERY','QUOTE','UPSELL','CROSS_SELL','PAYMENTS'],limits:{aiActionsPerMonth:10000,followUpsPerMonth:3000,recoveryActionsPerMonth:1000}},
  PREMIUM:{code:'PREMIUM',features:['MULTISECTOR_OPERATIONS','AI_CHAT','CRM_AUTO','FOLLOW_UP','SALES_RECOVERY','QUOTE','UPSELL','CROSS_SELL','CART_RECOVERY','PAYMENTS','AUTONOMOUS_SALES','ADVANCED_ANALYTICS'],limits:{aiActionsPerMonth:50000,followUpsPerMonth:15000,recoveryActionsPerMonth:5000}},
 } satisfies Record<PlanCode,PlanDefinition>,
});

/** UTF-8 JSON; object keys sorted lexicographically at every level; array order
 * is normative; no whitespace or trailing LF. The committed golden fixture and
 * SHA pin these exact bytes for both the Command producer and this consumer. */
function canonical(value:unknown):string {
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';
 return JSON.stringify(value);
}
export const T12_PLAN_CATALOG_V1_CANONICAL=canonical(T12_PLAN_CATALOG_V1);

const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const knownPlan=(code:string):code is PlanCode=>Object.hasOwn(T12_PLAN_CATALOG_V1.plans,code);

/** An invalid or unsupported reference never falls back to today's catalog. */
export function getVersionedPlanDefinition(planCode:string,reference:unknown):PlanDefinition|null {
 if(!knownPlan(planCode)||!object(reference)||Object.keys(reference).length!==2||
    reference.version!==T12_PLAN_CATALOG_V1_VERSION||reference.sha256!==T12_PLAN_CATALOG_V1_SHA256)return null;
 return T12_PLAN_CATALOG_V1.plans[planCode];
}

/** Local subscriptions without Command metadata retain their existing catalog
 * and effective-limit behavior. The receiver separately authenticates and
 * validates the full commercial provenance before writing commandCatalog. */
export function getSubscriptionPlanDefinition(subscription:Pick<Subscription,'planCode'|'effectiveLimits'|'commandCatalog'>):PlanDefinition|null {
 if(!Object.hasOwn(subscription,'commandCatalog')){
  if(Object.hasOwn(subscription,'commandLicense')||!knownPlan(subscription.planCode))return null;
  return getPlanDefinition(subscription.planCode);
 }
 const plan=getVersionedPlanDefinition(subscription.planCode,subscription.commandCatalog);
 if(!plan)return null;
 // A pinned license cannot acquire different rights through a mutable override.
 const effective=subscription.effectiveLimits;
 if(effective!==undefined&&(!object(effective)||Object.keys(effective).some(key=>!Object.hasOwn(plan.limits,key)||effective[key]!==plan.limits[key])))return null;
 return plan;
}
