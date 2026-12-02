import {createHash} from 'node:crypto';
import {ApplicationError} from '../infrastructure/errors';
import type {FeatureCode,UsageCounter} from './model';
const definitions={aiActions:{limitKey:'aiActionsPerMonth',feature:'AI_CHAT'},followUps:{limitKey:'followUpsPerMonth',feature:'FOLLOW_UP'},recoveryActions:{limitKey:'recoveryActionsPerMonth',feature:'SALES_RECOVERY'}} as const satisfies Record<string,{limitKey:string;feature:FeatureCode}>;
export const AI_QUOTA_RECONCILE_AFTER_MS=15*60_000;
export type QuotaMetric=keyof typeof definitions;
export const QUOTA_METRICS=['aiActions','followUps','recoveryActions'] as const satisfies readonly QuotaMetric[];
export interface QuotaReadMetric {metric:QuotaMetric;used:number;limit:number|null;remaining:number|null;thresholds:readonly number[];blocked:boolean;}
export interface QuotaReadTenant {tenantId:string;active:boolean;metrics:readonly QuotaReadMetric[];}
export interface QuotaInput{tenantId:string;metric:QuotaMetric;operationId:string;amount:number;unitId?:string;capability?:string;state:'RESERVED'|'CONSUMED';}
export interface QuotaOperation extends QuotaInput{id:string;periodKey:string;createdAt:string;subscriptionId:string;limit:number;}
export interface QuotaReservation{fresh:boolean;operation:QuotaOperation;counter:UsageCounter;}
export function quotaError(code:string,category:'VALIDATION'|'FORBIDDEN'|'CONFLICT'|'RATE_LIMIT'='FORBIDDEN'):never{throw new ApplicationError({category,code,message:'Quota admission denied.'});}
export const scopeId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(v);
export function quotaDefinition(metric:string){if(!Object.hasOwn(definitions,metric))return quotaError('USAGE_METRIC_INVALID','VALIDATION');return definitions[metric as QuotaMetric];}
export function quotaPeriod(now:number):string{if(!Number.isFinite(now))return quotaError('USAGE_CLOCK_INVALID','VALIDATION');return new Date(now).toISOString().slice(0,7);}
export function validateQuotaInput(i:QuotaInput){
 quotaDefinition(i.metric);
 if(!scopeId(i.tenantId)||!scopeId(i.operationId)||!Number.isSafeInteger(i.amount)||i.amount<1||i.unitId!==undefined&&!scopeId(i.unitId)||i.capability!==undefined&&!scopeId(i.capability)||!['RESERVED','CONSUMED'].includes(i.state))return quotaError('USAGE_INPUT_INVALID','VALIDATION');
}
export const quotaCounterId=(tenantId:string,metric:string,periodKey:string)=>tenantId+'_'+periodKey+'_'+metric;
export const quotaOperationId=(i:Pick<QuotaInput,'tenantId'|'metric'|'operationId'>)=>createHash('sha256').update(JSON.stringify([i.tenantId,i.metric,i.operationId])).digest('hex');
export function validateQuotaCounter(row:UsageCounter,t:string,m:string,p:string):UsageCounter{
 if(!row||row.id!==quotaCounterId(t,m,p)||row.tenantId!==t||row.metric!==m||row.periodKey!==p||!Number.isSafeInteger(row.value)||row.value<0||typeof row.createdAt!=='string'||typeof row.updatedAt!=='string')return quotaError('USAGE_COUNTER_INVALID','CONFLICT');return row;
}
export function quotaSummary(metric:QuotaMetric,used:number,limit:number){
 if(!Number.isSafeInteger(used)||used<0||!Number.isSafeInteger(limit)||limit<0)return quotaError('USAGE_LIMIT_INVALID');
 const thresholds=([70,90,100] as const).filter(n=>limit===0?n===100:BigInt(used)*100n>=BigInt(limit)*BigInt(n));
 return {metric,used,limit,remaining:Math.max(0,limit-used),thresholds,blocked:used>=limit};
}
export function nextQuotaCounter(existing:UsageCounter|null,i:QuotaInput,p:string,limit:number,at:string):UsageCounter{
 const current=existing?validateQuotaCounter(existing,i.tenantId,i.metric,p).value:0;quotaSummary(i.metric,current,limit);
 if(!Number.isSafeInteger(current+i.amount)||current+i.amount>limit)return quotaError('USAGE_LIMIT_EXCEEDED','RATE_LIMIT');
 return {id:quotaCounterId(i.tenantId,i.metric,p),tenantId:i.tenantId,metric:i.metric,periodKey:p,value:current+i.amount,createdAt:existing?.createdAt??at,updatedAt:at};
}
