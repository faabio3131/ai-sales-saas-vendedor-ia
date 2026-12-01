import { ApplicationError } from '../infrastructure/errors';
import { FeatureEntitlementServiceInterface, SubscriptionRepository, UsageRepository } from './contracts';
import { resolveSubscriptionPlan, resolveSubscriptionLimits } from './versionedCatalog';
import { FeatureCode, PlanDefinition, Subscription, UsageCounter } from './model';
import {quotaDefinition,quotaPeriod,type QuotaMetric} from './quotaModel';

export function assertActiveSubscription(subscription:Subscription|null|undefined,tenantId:string,now:number):Subscription{
 if(!subscription||subscription.status!=='ACTIVE')throw new ApplicationError({category:'FORBIDDEN',code:'SUBSCRIPTION_INACTIVE',message:'Active subscription required.'});
 if(subscription.tenantId!==tenantId||!['BASIC','STANDARD','PRO','PREMIUM'].includes(subscription.planCode)||!Number.isFinite(now)||!Number.isFinite(Date.parse(subscription.periodStart))||!Number.isFinite(Date.parse(subscription.periodEnd))||Date.parse(subscription.periodStart)>now||Date.parse(subscription.periodEnd)<=now)throw new ApplicationError({category:'FORBIDDEN',code:'SUBSCRIPTION_OUT_OF_PERIOD',message:'Subscription is outside its active period.'});
 return subscription;
}
export class FeatureEntitlementService implements FeatureEntitlementServiceInterface {
  constructor(private readonly subscriptions: SubscriptionRepository) {}

  private async activeSubscription(tenantId:string) {
    if (!tenantId?.trim()) throw new ApplicationError({category:'FORBIDDEN',code:'TENANT_CONTEXT_REQUIRED',message:'Tenant context is required.'});
    return assertActiveSubscription(await this.subscriptions.findByTenant(tenantId),tenantId,Date.now());
  }

  async getPlan(tenantId: string): Promise<PlanDefinition> {
    const subscription = await this.activeSubscription(tenantId);
    return resolveSubscriptionPlan(subscription);
  }

  async canUse(tenantId: string, feature: FeatureCode): Promise<boolean> {
    const plan = await this.getPlan(tenantId);
    return plan.features.includes(feature);
  }

  async getLimits(tenantId: string): Promise<Record<string, number>> {
    const subscription = await this.activeSubscription(tenantId);
    return resolveSubscriptionLimits(subscription);
  }
}

export class UsageService {
  constructor(private readonly usage: UsageRepository, private readonly entitlements: FeatureEntitlementServiceInterface, private readonly now:()=>string=()=>new Date().toISOString()) {}

  async get(tenantId:string, metric:string, periodKey:string): Promise<UsageCounter | null> {
    return this.usage.find(tenantId, metric, periodKey);
  }

  async increment(tenantId:string,metric:QuotaMetric,periodKey:string,amount:number,limitKey:string,operationId:string):Promise<UsageCounter>{
    if(periodKey!==quotaPeriod(Date.parse(this.now()))||limitKey!==quotaDefinition(metric).limitKey)throw new ApplicationError({category:'VALIDATION',code:'USAGE_INPUT_INVALID',message:'Usage input is invalid.'});
    return (await this.usage.reserve({tenantId,metric,operationId,amount,state:'CONSUMED'},()=>Date.parse(this.now()))).counter;
  }
  async summary(tenantId:string){
    const now=Date.parse(this.now()),periodKey=quotaPeriod(now);
    if(!this.usage.summary)throw new ApplicationError({category:'INTERNAL',code:'USAGE_SNAPSHOT_UNAVAILABLE',message:'Usage snapshot unavailable.'});
    const snapshot=await this.usage.summary(tenantId,now);
    if(!snapshot.active)throw new ApplicationError({category:'FORBIDDEN',code:'SUBSCRIPTION_INACTIVE',message:'Active subscription required.'});
    return {tenantId,periodKey,metrics:snapshot.metrics};
  }
}
