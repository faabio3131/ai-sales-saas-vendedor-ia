import {createHash} from 'node:crypto';
import type {Order} from '../orders/model';
import type {OrderPayment} from '../orderPayments/model';
import type {SalesFiscalHandoff} from './model';
import type {Payment} from '../payments/model';
import type {MultisectorFiscalIntent} from './multisectorIntents';
import {assertBridgeScope,fiscalError,type BridgeScope,type FiscalKind} from './nfcoreBridge';

export type FiscalSourceDomain='QUOTE_SALE'|'RETAIL'|'SERVICE_BOOKING'|'FOOD_ORDER';
export interface FiscalSourceSnapshot extends BridgeScope {
 id:string;domain:FiscalSourceDomain;sourceId:string;sourceFingerprint:string;amountMinor:number|null;
 eligibleKinds:readonly FiscalKind[];settlement:'PSP_VERIFIED'|'OPERATOR_RECORDED'|'DEPOSIT_ONLY'|'UNVERIFIED';
 state:'CLASSIFICATION_REQUIRED'|'MANUAL_REVIEW'|'SERVICE_CONTRACT_REQUIRED'|'AMOUNT_REVIEW'|'SOURCE_REVIEW';
 occurredAt:string;automaticIssuanceAuthorized:false;externalFiscalDocumentId:null;
}
function canonical(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]));
 return value;
}
export const fiscalSourceDigest=(value:unknown)=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const hash=fiscalSourceDigest;
const amount=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const iso=(s:unknown):s is string=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const ref=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=256&&s.trim()===s&&!/[\/\x00-\x1f]/.test(s);
function snapshot(scope:BridgeScope,domain:FiscalSourceDomain,sourceId:string,sourceFingerprint:string,gross:number|null,occurredAt:string,settlement:FiscalSourceSnapshot['settlement'],state:FiscalSourceSnapshot['state']):FiscalSourceSnapshot{
 assertBridgeScope(scope);
 if(!ref(sourceId)||!/^[a-f0-9]{64}$/.test(sourceFingerprint)||!(gross===null||amount(gross))||!iso(occurredAt))
  fiscalError('NFCORE_SOURCE_INVALID','CONFLICT');
 return {id:hash(['nfcore-source-v1',scope.tenantId,scope.unitId,domain,sourceId]),tenantId:scope.tenantId,unitId:scope.unitId,domain,sourceId,sourceFingerprint,amountMinor:gross,eligibleKinds:domain==='SERVICE_BOOKING'?['nfse']:['nfce','nfe'],
  settlement,state,occurredAt,automaticIssuanceAuthorized:false,externalFiscalDocumentId:null};
}
export function quoteSource(h:SalesFiscalHandoff,p?:Payment):FiscalSourceSnapshot{
 if(h.hostNamespace!=='fm.vendedor-ia'||h.packId!=='sales'||h.operationKind!=='sale'||!h.unitId||!amount(h.amountMinor)||h.currency!=='BRL'||!h.items.length||
 !['PENDING_FISCAL_CLASSIFICATION','BLOCKED_UNSUPPORTED_SALE_CONTENT'].includes(h.state))fiscalError('NFCORE_SOURCE_INVALID','CONFLICT');
 if(h.items.some(i=>!amount(i.unitPriceMinor)||!amount(i.totalMinor)||!Number.isSafeInteger(i.quantity)||i.quantity<=0||
  i.unitPriceMinor*i.quantity!==i.totalMinor||!['PRODUCT','SERVICE'].includes(i.itemType)))fiscalError('NFCORE_SOURCE_INVALID','CONFLICT');
 // Read current authoritative payment separately; legacy handoffs alone cannot
 // prove the PSP provenance. No inferred tax recipient or discount allocation.
 if(p&&(p.id!==h.paymentId||p.tenantId!==h.tenantId||p.unitId!==h.unitId||p.quoteId!==h.quoteId||p.customerId!==h.customerId||
 p.status!=='CONFIRMED'||p.currency!=='BRL'||p.amountMinor!==h.amountMinor||p.confirmedAt!==h.paymentConfirmedAt))
 fiscalError('NFCORE_SOURCE_INVALID','CONFLICT');
 const verified=!!p&&p.verificationSource==='PSP_GET'&&iso(p.verifiedAt)&&!!p.providerPaymentId&&p.provider!=='OFFLINE'&&/^[a-f0-9]{64}$/.test(p.merchantBindingHash??'');
 const eligible=verified&&h.state==='PENDING_FISCAL_CLASSIFICATION'&&h.items.every(i=>i.itemType==='PRODUCT'&&ref(i.productId));
 return snapshot({tenantId:h.tenantId,unitId:h.unitId},'QUOTE_SALE',h.id,hash([h.paymentId,h.quoteId,h.customerId,h.amountMinor,h.paymentConfirmedAt,h.items,h.state,p?.version??null,p?.quoteVersion??null,p?.verificationSource??null,p?.verifiedAt??null,p?.method??null,p?.provider??null,p?.providerPaymentId??null,p?.merchantBindingHash??null]),h.amountMinor,h.paymentConfirmedAt,verified?'PSP_VERIFIED':'UNVERIFIED',eligible?'CLASSIFICATION_REQUIRED':'SOURCE_REVIEW');
}
export function multisectorSource(i:MultisectorFiscalIntent):FiscalSourceSnapshot{
 if(i.currency!=='BRL'||i.automaticIssuanceAuthorized!==false||i.externalFiscalDocumentId!==null||i.fiscalScopeBindingRequired!==true||i.nfcoreCapabilityCheckRequired!==true||
 !['RETAIL','SERVICE_BOOKING'].includes(i.sourceDomain)||!['PSP_VERIFIED','OPERATOR_RECORDED','DEPOSIT_ONLY','UNVERIFIED'].includes(i.settlementEvidence))fiscalError('NFCORE_SOURCE_INVALID','CONFLICT');
 if(i.sourceDomain==='SERVICE_BOOKING')return snapshot(i,'SERVICE_BOOKING',i.id,i.sourceFingerprint,i.grossAmountMinor,i.sourceEventAt,i.settlementEvidence,i.grossAmountMinor===null?'AMOUNT_REVIEW':'SERVICE_CONTRACT_REQUIRED');
 const verified=i.classificationState==='PENDING_FISCAL_CLASSIFICATION'&&i.settlementEvidence==='PSP_VERIFIED'&&i.paymentCoverage==='FULL_VALUE'&&i.grossAmountMinor!==null;
 return snapshot(i,'RETAIL',i.id,i.sourceFingerprint,i.grossAmountMinor,i.sourceEventAt,i.settlementEvidence,verified?'CLASSIFICATION_REQUIRED':'MANUAL_REVIEW');
}
/** FOOD T03/T04 had no fiscal source handoff. Capture the exact commercial fact
 * from a consistent read of the current order and payment. No tax item mapping or document choice. */
export function foodSource(o:Order,p:OrderPayment):FiscalSourceSnapshot{
 if(o.id!==p.orderId||o.tenantId!==p.tenantId||o.unitId!==p.unitId||o.customerId!==p.customerId||o.status!=='CONFIRMED'||p.status!=='CONFIRMED'||
 o.paymentState!=='CONFIRMED'||o.currency!=='BRL'||p.currency!=='BRL'||!amount(o.totalMinor)||o.totalMinor!==p.amountMinor||!iso(p.confirmedAt)||
 !amount(o.subtotalMinor)||!amount(o.discountMinor)||!amount(o.deliveryFeeMinor)||o.subtotalMinor-o.discountMinor+o.deliveryFeeMinor!==o.totalMinor||
 !o.lines.length||o.lines.some(l=>!amount(l.unitPriceMinor)||!amount(l.totalMinor)||!Number.isSafeInteger(l.quantity)||l.quantity<=0||l.unitPriceMinor*l.quantity!==l.totalMinor)||
 o.lines.reduce((a,l)=>a+l.totalMinor,0)!==o.subtotalMinor||!['PSP_GET','OPERATOR_COD'].includes(p.verificationSource??''))
  fiscalError('NFCORE_SOURCE_INVALID','CONFLICT');
 const verified=p.verificationSource==='PSP_GET'&&!!p.providerPaymentId&&p.provider!=='OFFLINE'&&/^[a-f0-9]{64}$/.test(p.merchantBindingHash??'');
 const settlement=verified?'PSP_VERIFIED':p.verificationSource==='OPERATOR_COD'?'OPERATOR_RECORDED':'UNVERIFIED';
 return snapshot(o,'FOOD_ORDER',p.id,hash([o.id,o.customerId,o.catalogVersion,o.lines,o.subtotalMinor,o.discountMinor,o.deliveryFeeMinor,o.totalMinor,p.id,p.version,p.confirmedAt,p.method,p.provider,p.providerPaymentId??null,p.merchantBindingHash??null,p.verificationSource]),o.totalMinor,p.confirmedAt,settlement,verified?'CLASSIFICATION_REQUIRED':'MANUAL_REVIEW');
}
