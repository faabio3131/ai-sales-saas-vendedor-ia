import type {BusinessVertical,OperationMode} from '../business/model';
import type {FinancialWindow} from './model';
export const HORIZONTAL_DOMAINS=['ORDER_PAYMENT','QUOTE_PAYMENT','RETAIL','BOOKING_DEPOSIT'] as const;
export type HorizontalDomain=typeof HORIZONTAL_DOMAINS[number];
export type LedgerKind='PSP_RECEIPT'|'MANUAL_RECEIPT'|'PSP_REFUND';
export interface LedgerFact {
 id:string;tenantId:string;unitId:string;domain:HorizontalDomain;sourceId:string;
 sourceVersion:number;kind:LedgerKind;amountMinor:number;currency:'BRL';
 commercialAt:string;occurredAt:string;providerIdentity?:string;
}
export interface LedgerAmounts {
 pspReceiptsMinor:number;manualReceiptsMinor:number;refundsMinor:number;netReceiptsMinor:number;
}
export interface LedgerDomainReport {
 domain:HorizontalDomain;status:'VERIFIED_INTERNAL'|'REVIEW_REQUIRED'|'NOT_ENABLED';
 amounts:LedgerAmounts|null;eventCount:number|null;
}
export type FoodParityDetail={
 reason:'NOT_ENABLED'|'REFERENCE_UNAVAILABLE'|'SOURCE_REVIEW_REQUIRED'|'REFERENCE_SCOPE_OR_WINDOW_MISMATCH'|'REFERENCE_METRICS_INVALID'|'AMOUNTS_MISMATCH'|'MATCH';
 differenceMinor:{confirmedReceiptsMinor:number;refundsMinor:number;netReceiptsMinor:number}|null;
};
export interface HorizontalReport {
 tenantId:string;unitId:string;profileVersion:number;vertical:BusinessVertical;mode:OperationMode;
 source:'HORIZONTAL_CANONICAL_RECONSTRUCTION';authority:'PARALLEL_INTERNAL_NOT_CUTOVER';
 externalCoverage:'NOT_VERIFIED';legacyAttribution:'EXCLUDED_UNTIL_PROVEN';commercialGoLiveAuthorized:false;
 currency:'BRL';window:FinancialWindow;domains:LedgerDomainReport[];totals:LedgerAmounts|null;
 legacyPaymentsExcluded:number;unitReviewCount:number;processingFeesMinor:null;
 foodParity:'MATCH'|'NOT_APPLICABLE'|'REVIEW_REQUIRED';
 foodParityDetail:FoodParityDetail;
}
export const HORIZONTAL_METRICS=['pspReceipts','manualReceipts','refunds','netReceipts','processingFees'] as const;
export type HorizontalMetric=typeof HORIZONTAL_METRICS[number];
export interface HorizontalAnswer {metric:HorizontalMetric;question:string;valueMinor:number|null;report:HorizontalReport}
