import type {AICapability} from '../ai/contracts';
import type {FeatureCode,PlanCode,SubscriptionStatus} from '../plans/model';

/** C08 is an authenticated read boundary. These contracts grant no writes,
 * identity, entitlement, quota, financial or provider authority. */
export const COMMAND_READ_PATH='/internal/v1/command/read';
export const COMMAND_READ_SCHEMA='atendevendeia.command.read.v1';
export const COMMAND_RESPONSE_SCHEMA='atendevendeia.command.read-response.v1';
export const COMMAND_BINDINGS_SCHEMA='atendevendeia.command.read-bindings.v1';
export const COMMAND_REQUEST_SIGNATURE_DOMAIN='ATENDEVENDEIA-COMMAND-READ-V1';
export const COMMAND_RESPONSE_SIGNATURE_DOMAIN='ATENDEVENDEIA-COMMAND-READ-RESPONSE-V1';
export const COMMAND_READ_KINDS=['health','commercial','usage','quota'] as const;
export type CommandReadKind=typeof COMMAND_READ_KINDS[number];
export type CommandReadRequest=
 | {schema_version:typeof COMMAND_READ_SCHEMA;kind:'health'}
 | {schema_version:typeof COMMAND_READ_SCHEMA;kind:'commercial'}
 | {schema_version:typeof COMMAND_READ_SCHEMA;kind:'usage';window_days?:number}
 | {schema_version:typeof COMMAND_READ_SCHEMA;kind:'quota'};

export interface CommandReadBinding {
 keyId:string;
 commandTenantId:string;
 commandProductId:string;
 commandSourceId:string;
 localTenantIds:readonly string[];
 secretFile:string;
 enabled:boolean;
 expiresAt:string;
 /** Registry requires health plus exactly one independently keyed data domain. */
 kinds:readonly CommandReadKind[];
}
export interface CommandReadBindings {
 schema_version:typeof COMMAND_BINDINGS_SCHEMA;
 bindings:readonly CommandReadBinding[];
}
export interface CommandReadScope {
 command_tenant_id:string;
 command_product_id:string;
 command_source_id:string;
}
export interface CommandReadResponse<K extends CommandReadKind=CommandReadKind> {
 schema_version:typeof COMMAND_RESPONSE_SCHEMA;
 kind:K;
 scope:CommandReadScope;
 as_of:string;
 request_nonce:string;
 data:K extends 'health'?CommandHealthSnapshot:K extends 'commercial'?CommandCommercialSnapshot:K extends 'quota'?CommandQuotaSnapshot:CommandUsageSnapshot;
}
export interface CommandHealthSnapshot {
 status:'ok';
 product_code:'ATENDEVENDEIA';
 read_only:true;
 capabilities:readonly CommandReadKind[];
}

export interface CommandSubscriptionSnapshot {
 external_id:string;
 customer_external_id:string;
 plan_code:PlanCode;
 status:SubscriptionStatus;
 period_start:string;
 period_end:string;
 updated_at:string;
}
export interface CommandEntitlementSnapshot {
 customer_external_id:string;
 subscription_external_id:string|null;
 plan_code:PlanCode|null;
 active:boolean;
 features:readonly FeatureCode[];
 limits:Readonly<Record<string,number>>;
 valid_until:string|null;
 reason:'ACTIVE'|'MISSING_SUBSCRIPTION'|'INACTIVE_STATUS'|'OUTSIDE_PERIOD';
 authority:'LOCAL_SUBSCRIPTION_SNAPSHOT';
}
export interface CommandSubscriptionFact {
 external_id:string;
 fact_type:'atendevendeia.subscription.snapshot';
 payload:CommandSubscriptionSnapshot;
 source_timestamp:string;
}
export interface CommandCommercialSnapshot {
 schema_version:'atendevendeia.fmcc.commercial.v1';
 product_code:'ATENDEVENDEIA';
 as_of:string;
 customers:readonly {external_id:string;kind:'LOCAL_TENANT'}[];
 product_accounts:readonly [];
 trials:readonly [];
 subscriptions:readonly CommandSubscriptionSnapshot[];
 billing_transactions:readonly [];
 entitlements:readonly CommandEntitlementSnapshot[];
 catalog:readonly {code:PlanCode;features:readonly FeatureCode[];limits:Readonly<Record<string,number>>}[];
 summary:{local_tenant_count:number;subscription_count:number;active_subscription_count:number;inactive_subscription_count:number;missing_subscription_count:number};
 coverage:{customers:'CONFIGURED_LOCAL_TENANTS_ONLY';product_accounts:'NOT_INTEGRATED';trials:'NOT_RECORDED';subscriptions:'LOCAL_SUBSCRIPTION_SNAPSHOT';billing_transactions:'FM_COMMAND_AUTHORITY';entitlements:'LOCAL_VALIDITY_ONLY';catalog:'LOCAL_PLAN_CATALOG';prices:'NOT_EXPORTED';quotas:'NOT_INTEGRATED'};
 facts:readonly CommandSubscriptionFact[];
}

export interface CommandUsageCounters {
 event_count:number;
 input_tokens_known:number;
 input_tokens_missing_events:number;
 output_tokens_known:number;
 output_tokens_missing_events:number;
 estimated_cost_micro_usd:number;
 estimated_cost_events:number;
 unknown_cost_events:number;
 no_paid_model_events:number;
}
export interface CommandUsageGroup extends CommandUsageCounters {
 capability:AICapability;
 provider:string;
 model:string;
 outcome:'SUCCESS'|'FAILED'|'TIMEOUT'|'SKIPPED';
}
export interface CommandUsageSnapshot {
 schema_version:'atendevendeia.fmcc.operational-usage.v1';
 product_code:'ATENDEVENDEIA';
 as_of:string;
 window_start:string;
 window_days:number;
 metering:'RECORDED_EVENTS_ONLY';
 quota_enforcement:'NOT_INTEGRATED';
 cost_currency:'USD';
 cost_unit:'MICRO_USD';
 groups:readonly CommandUsageGroup[];
 totals:CommandUsageCounters;
 coverage:{tenant_scope:'CONFIGURED_LOCAL_TENANTS_ONLY';events:'PERSISTED_EVENTS_ONLY';tokens:'KNOWN_VALUES_AND_MISSING_COUNTS';cost:'ESTIMATES_AND_EXPLICIT_UNAVAILABILITY';billing:'NOT_A_BILLING_MEASUREMENT'};
}

export const COMMAND_READ_LIMITS={maxBindings:100,maxLocalTenants:100,maxUsageEvents:5000,maxUsageGroups:500,maxRequestBytes:2048,maxResponseBytes:1024*1024,maxRegistryBytes:256*1024,maxSecretBytes:4096,readTimeoutMs:15000} as const;

export interface CommandQuotaSnapshot {
 schema_version:'atendevendeia.fmcc.quota.v1';product_code:'ATENDEVENDEIA';as_of:string;period_key:string;authority:'LOCAL_TRANSACTIONAL_COUNTERS';
 tenants:readonly import('../plans/quotaModel').QuotaReadTenant[];
}
export interface CommandReadRepository {
 quotas?(tenantIds:readonly string[],now:number):Promise<readonly import('../plans/quotaModel').QuotaReadTenant[]>;
 /** Must prove each canonical tenants/{tenantId} exists and has matching id,
  * then preserve every tenant, including one without a subscription. */
 subscriptions(tenantIds:readonly string[]):Promise<readonly {tenantId:string;subscription:unknown|null}[]>;
 /** Verify canonical tenants and read the complete bounded window or reject;
  * never truncate into a partial total or infer a company from configuration. */
 usage(tenantIds:readonly string[],windowStart:string,asOf:string,maxEvents:number):Promise<readonly unknown[]>;
}
export interface CommandReadNonceStore {
 /** Atomic create; false means an existing nonce even when TTL cleanup is delayed. */
 claim(bindingId:string,nonce:string,acceptedAtMs:number,retainUntilMs:number):Promise<boolean>;
}
