import type {AtendeLicenseScope,AtendeLicensePlanBinding,AtendeLicenseSettlementReference} from '../commandLicense/contract';

export type PlanCode = 'BASIC' | 'STANDARD' | 'PRO' | 'PREMIUM';
export type FeatureCode = 'MULTISECTOR_OPERATIONS' | 'AI_CHAT' | 'CRM_AUTO' | 'FOLLOW_UP' | 'SALES_RECOVERY' | 'QUOTE' | 'UPSELL' | 'CROSS_SELL' | 'CART_RECOVERY' | 'PAYMENTS' | 'AUTONOMOUS_SALES' | 'ADVANCED_ANALYTICS';
export type SubscriptionStatus = 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED';

export interface PlanDefinition {
  code: PlanCode;
  features: readonly FeatureCode[];
  limits: Readonly<Record<string, number>>;
}

/** A selector for approved immutable entitlements, not proof of commercial authority. */
export interface PlanCatalogReference {
  version: string;
  sha256: string;
}

export interface CommandLicenseMetadata {
  licenseId: string;
  revision: 1;
  scope: AtendeLicenseScope;
  commandId: string;
  bodySha256: string;
  planBinding: AtendeLicensePlanBinding;
  settlementReference: AtendeLicenseSettlementReference;
  appliedAt: string;
}

export interface Subscription {
  id: string;
  tenantId: string;
  planCode: PlanCode;
  status: SubscriptionStatus;
  periodStart: string;
  periodEnd: string;
  effectiveLimits?: Record<string, number>;
  commandCatalog?: PlanCatalogReference;
  commandLicense?: CommandLicenseMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface UsageCounter {
  id: string;
  tenantId: string;
  metric: string;
  periodKey: string;
  value: number;
  createdAt: string;
  updatedAt: string;
}
