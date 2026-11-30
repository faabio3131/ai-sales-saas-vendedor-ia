import {commercialRequest,scopedList,scopedRecord,type ScopedRecord} from './commercialWorkspaceApi';
import {brlMinor,opportunityRecord} from './crmWorkspace';
import type {Opportunity} from '../leads/model';
import type {CatalogItem} from '../catalog/model';
import type {Quote,QuoteItem,QuoteWithItems,CreateQuoteInput} from '../quotes/model';
import type {RevenueExpansion} from '../revenueExpansion/model';

export interface CustomerOption extends ScopedRecord {name:string;status:'ACTIVE'|'INACTIVE'}
export interface PaymentOption extends ScopedRecord {customerId:string;status:string;amountMinor:number;currency:'BRL';method:string;createdAt:string;unitId?:string}
export interface CommercialChoices {catalog:CatalogItem[];customers:CustomerOption[];opportunities:Opportunity[]}
export interface CatalogDraft {type:'PRODUCT'|'SERVICE';name:string;description:string;active:boolean;price:string;externalRef:string}
export interface QuoteDraft {customerId:string;opportunityId:string;items:Array<{catalogItemId:string;quantity:string}>;discount:string;validUntil:string}
export interface QuotePage {items:Quote[];nextCursor:string|null}
const invalid=():never=>{throw Error('CRM_RESPONSE_INVALID');};
const text=(v:unknown,max=1000):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const id=(v:unknown):v is string=>text(v,200)&&!/[\/\x00-\x1f]/.test(v);
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const timestamp=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const optional=(v:unknown,validate:(v:unknown)=>boolean)=>v===undefined||validate(v);
function record(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))return invalid();return v as Record<string,unknown>;}
export function moneyText(value:number):string{
 if(!amount(value))return invalid();const cents=BigInt(value);
 return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).formatToParts(cents/100n).map(p=>p.type==='fraction'?(cents%100n).toString().padStart(2,'0'):p.value).join('');
}
export function amountInput(value:number|undefined):string{return value===undefined?'':(BigInt(value)/100n).toString()+','+(BigInt(value)%100n).toString().padStart(2,'0');}
export function commercialDate(value:string):string{
 const match=/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(value);
 const day=match?new Date(match[1]+'T00:00:00.000Z'):new Date(NaN);
 if(!match||!Number.isFinite(day.valueOf())||day.toISOString().slice(0,10)!==match[1]||!Number.isFinite(Date.parse(value)))throw Error('CRM_DATE_INVALID');
 return new Date(value).toISOString();
}
export function catalogRecord(value:unknown,tenantId:string,expectedId?:string):CatalogItem{
 const r=scopedRecord<CatalogItem>(value,tenantId,expectedId);
 if(!id(r.id)||!['PRODUCT','SERVICE'].includes(r.type)||!text(r.name,160)||!optional(r.description,v=>text(v,4000))||typeof r.active!=='boolean'||!optional(r.priceMinor,amount)||r.currency!=='BRL'||!optional(r.externalRef,v=>text(v,200))||!timestamp(r.createdAt)||!timestamp(r.updatedAt)||r.updatedAt<r.createdAt)return invalid();
 return r;
}
export function catalogFields(draft:CatalogDraft,original?:CatalogItem):Record<string,unknown>{
 const name=draft.name.trim(),description=draft.description.trim(),externalRef=draft.externalRef.trim(),priceMinor=brlMinor(draft.price);
 if(!name||name.length>160||description.length>4000||externalRef.length>200)throw Error('CRM_INPUT_INVALID');
 if(!original)return {type:draft.type,name,active:draft.active,...(description?{description}:{}),...(externalRef?{externalRef}:{}),...(priceMinor===undefined?{}:{priceMinor})};
 const patch:Record<string,unknown>={expectedUpdatedAt:original.updatedAt};
 if(name!==original.name)patch.name=name;
 if(draft.active!==original.active)patch.active=draft.active;
 if(description!==(original.description??''))patch.description=description||null;
 if(externalRef!==(original.externalRef??''))patch.externalRef=externalRef||null;
 if(priceMinor!==original.priceMinor)patch.priceMinor=priceMinor??null;
 return patch;
}
export async function readCommercialChoices(tenantId:string,signal:AbortSignal):Promise<CommercialChoices>{
 const [catalog,customers,opportunities]=await Promise.all([
  commercialRequest(tenantId,'/api/catalog',signal),commercialRequest(tenantId,'/api/customers?view=directory',signal),commercialRequest(tenantId,'/api/leads/opportunities/list',signal),
 ]);
 const cs=scopedList<CustomerOption>(customers,tenantId).map(r=>{if(!id(r.id)||!text(r.name,160)||!['ACTIVE','INACTIVE'].includes(r.status))return invalid();return {id:r.id,tenantId:r.tenantId,name:r.name,status:r.status};});
 const ops=scopedList<Opportunity>(opportunities,tenantId).map(r=>opportunityRecord(r,tenantId));
 if(ops.some(r=>!cs.some(c=>c.id===r.customerId)))throw Error('CRM_SCOPE_INVALID');
 return {catalog:scopedList<CatalogItem>(catalog,tenantId).map(r=>catalogRecord(r,tenantId)),customers:cs,opportunities:ops};
}
export async function readCommercialCatalog(tenantId:string,signal:AbortSignal):Promise<CatalogItem[]>{return scopedList<CatalogItem>(await commercialRequest(tenantId,'/api/catalog',signal),tenantId).map(r=>catalogRecord(r,tenantId));}
export async function saveCommercialCatalog(tenantId:string,body:Record<string,unknown>,signal:AbortSignal,expectedId?:string):Promise<CatalogItem>{
 return catalogRecord(await commercialRequest(tenantId,'/api/catalog'+(expectedId?'/'+encodeURIComponent(expectedId):''),signal,expectedId?'PATCH':'POST',body),tenantId,expectedId);
}
export function quoteRecord(value:unknown,tenantId:string,unitId?:string,expectedId?:string):Quote{
 const q=scopedRecord<Quote>(value,tenantId,expectedId);
 if(unitId!==undefined&&q.unitId!==unitId)throw Error('CRM_SCOPE_INVALID');
 if(!id(q.id)||!id(q.customerId)||!optional(q.opportunityId,id)||!optional(q.unitId,id)||!['DRAFT','SENT','ACCEPTED','REJECTED','EXPIRED','CANCELLED'].includes(q.status)||q.currency!=='BRL'||!amount(q.subtotalMinor)||!amount(q.discountMinor)||!amount(q.totalMinor)||q.discountMinor>q.subtotalMinor||q.totalMinor!==q.subtotalMinor-q.discountMinor||!timestamp(q.createdAt)||!timestamp(q.updatedAt)||!optional(q.validUntil,timestamp))return invalid();
 if(q.unitId!==undefined&&(!Number.isSafeInteger(q.version)||(q.version??0)<1))return invalid();
 if(q.unitBinding&&(!Number.isSafeInteger(q.unitBinding.profileVersion)||q.unitBinding.profileVersion<1||!Number.isSafeInteger(q.unitBinding.assignmentVersion)||q.unitBinding.assignmentVersion<1||!['NATIVE_OPERATIONS','INTEGRATED_OPERATIONS'].includes(q.unitBinding.operationMode)||!timestamp(q.unitBinding.boundAt)||!id(q.unitBinding.boundBy)))return invalid();
 return q;
}
export function quoteDetails(value:unknown,tenantId:string,unitId?:string,expectedId?:string):QuoteWithItems{
 const data=record(value),quote=quoteRecord(data.quote,tenantId,unitId,expectedId);
 const items=scopedList<QuoteItem>(data.items,tenantId);
 if(!items.length||items.length>100)return invalid();
 let sum=0n;
 for(const item of items){
  if(item.quoteId!==quote.id||item.unitId!==quote.unitId)throw Error('CRM_SCOPE_INVALID');
  if(!id(item.id)||!['PRODUCT','SERVICE'].includes(item.itemType)||!text(item.descriptionSnapshot,500)||!Number.isSafeInteger(item.quantity)||item.quantity<=0||!amount(item.unitPriceMinor)||!amount(item.totalMinor))return invalid();
  if(item.itemType==='PRODUCT'? !id(item.productId)||item.serviceId!==undefined:!id(item.serviceId)||item.productId!==undefined)return invalid();
  if(BigInt(item.unitPriceMinor)*BigInt(item.quantity)!==BigInt(item.totalMinor))return invalid();sum+=BigInt(item.totalMinor);
 }
 if(sum!==BigInt(quote.subtotalMinor))return invalid();return {quote,items};
}
export function quoteRequest(draft:QuoteDraft,unitId:string,choices:CommercialChoices,idempotencyKey:string):CreateQuoteInput&{idempotencyKey:string}{
 if(!id(unitId)||!choices.customers.some(c=>c.id===draft.customerId&&c.status==='ACTIVE')||!draft.items.length||draft.items.length>100||draft.opportunityId&&!choices.opportunities.some(o=>o.id===draft.opportunityId&&o.customerId===draft.customerId))throw Error('CRM_INPUT_INVALID');
 let subtotal=0n;
 const items=draft.items.map(line=>{
  const item=choices.catalog.find(c=>c.id===line.catalogItemId&&c.active&&c.priceMinor!==undefined),quantity=Number(line.quantity);
  if(!item||!/^\d+$/.test(line.quantity)||!Number.isSafeInteger(quantity)||quantity<1)throw Error('CRM_INPUT_INVALID');
  subtotal+=BigInt(item.priceMinor!)*BigInt(quantity);return {catalogItemId:item.id,quantity};
 });
 const discountMinor=brlMinor(draft.discount)??0;
 if(subtotal>BigInt(Number.MAX_SAFE_INTEGER)||BigInt(discountMinor)>subtotal)throw Error('CRM_AMOUNT_INVALID');
 return {unitId,customerId:draft.customerId,...(draft.opportunityId?{opportunityId:draft.opportunityId}:{}),items,discountMinor,...(draft.validUntil.trim()?{validUntil:commercialDate(draft.validUntil.trim())}:{}),idempotencyKey};
}
export async function readCommercialQuotes(tenantId:string,unitId:string,signal:AbortSignal,cursor:string|null):Promise<QuotePage>{
 const q='?unitId='+encodeURIComponent(unitId)+'&limit=25'+(cursor?'&cursor='+encodeURIComponent(cursor):'');
 const data=record(await commercialRequest(tenantId,'/api/quotes'+q,signal));
 if(!(data.nextCursor===null||text(data.nextCursor,4096)))return invalid();
 const items=scopedList<Quote>(data.items,tenantId).map(r=>quoteRecord(r,tenantId,unitId));if(items.length>25)return invalid();
 return {items,nextCursor:data.nextCursor as string|null};
}
export async function readCommercialQuote(tenantId:string,id:string,signal:AbortSignal,unitId?:string):Promise<QuoteWithItems>{return quoteDetails(await commercialRequest(tenantId,'/api/quotes/'+encodeURIComponent(id),signal),tenantId,unitId,id);}
export async function createCommercialQuote(tenantId:string,input:CreateQuoteInput&{idempotencyKey:string},signal:AbortSignal):Promise<QuoteWithItems>{
 const data=quoteDetails(await commercialRequest(tenantId,'/api/quotes',signal,'POST',input),tenantId,input.unitId);
 if(data.quote.customerId!==input.customerId||data.quote.opportunityId!==input.opportunityId||data.quote.discountMinor!==(input.discountMinor??0)||data.quote.validUntil!==input.validUntil||data.items.length!==input.items.length||JSON.stringify(data.items.map(line=>[line.productId??line.serviceId,line.quantity]).sort())!==JSON.stringify(input.items.map(line=>[line.catalogItemId,line.quantity]).sort()))throw Error('CRM_SCOPE_INVALID');
 return data;
}
export async function updateCommercialQuote(tenantId:string,quote:Quote,action:'send'|'accept',signal:AbortSignal):Promise<Quote>{
 if(!quote.unitId||!Number.isSafeInteger(quote.version))throw Error('CRM_REVISION_REQUIRED');
 const result=quoteRecord(await commercialRequest(tenantId,'/api/quotes/'+encodeURIComponent(quote.id)+'/'+action,signal,'POST',{expectedVersion:quote.version}),tenantId,quote.unitId,quote.id);
 if(result.customerId!==quote.customerId||result.status!==(action==='send'?'SENT':'ACCEPTED'))throw Error('CRM_SCOPE_INVALID');return result;
}
export function expansionRecord(value:unknown,tenantId:string,expectedId?:string):RevenueExpansion{
 const r=scopedRecord<RevenueExpansion>(value,tenantId,expectedId);
 if(!id(r.id)||!id(r.customerId)||!optional(r.opportunityId,id)||!id(r.catalogItemId)||!text(r.catalogItemName,160)||!['UPSELL','CROSS_SELL'].includes(r.type)||!['SUGGESTED','APPROVAL_REQUIRED','APPROVED','ATTRIBUTED','DISMISSED'].includes(r.status)||!amount(r.suggestedAmountMinor)||r.currency!=='BRL'||!text(r.reason,2000)||typeof r.requiresHumanApproval!=='boolean'||!timestamp(r.createdAt)||!timestamp(r.updatedAt))return invalid();
 if(r.status==='ATTRIBUTED'&&(!id(r.attributedPaymentId)||!amount(r.attributedRevenueMinor)||!timestamp(r.attributedAt)))return invalid();return r;
}
export async function readCommercialExpansions(tenantId:string,signal:AbortSignal):Promise<{expansions:RevenueExpansion[];payments:PaymentOption[]}>{
 const [expansions,payments]=await Promise.all([commercialRequest(tenantId,'/api/revenue-expansion',signal),commercialRequest(tenantId,'/api/payments',signal)]);
 return {expansions:scopedList<RevenueExpansion>(expansions,tenantId).map(r=>expansionRecord(r,tenantId)),payments:scopedList<PaymentOption>(payments,tenantId).map(r=>{
  if(!id(r.id)||!id(r.customerId)||!['CREATED','PENDING','CONFIRMED','FAILED','CANCELLED','EXPIRED','REFUNDED'].includes(r.status)||!amount(r.amountMinor)||r.currency!=='BRL'||!text(r.method,60)||!timestamp(r.createdAt)||!optional(r.unitId,id))return invalid();
  return {id:r.id,tenantId:r.tenantId,customerId:r.customerId,status:r.status,amountMinor:r.amountMinor,currency:r.currency,method:r.method,createdAt:r.createdAt,...(r.unitId?{unitId:r.unitId}:{})};
 })};
}
export async function suggestCommercialExpansion(tenantId:string,input:{customerId:string;opportunityId?:string;type:'UPSELL'|'CROSS_SELL';catalogItemId:string;reason:string;idempotencyKey:string},signal:AbortSignal):Promise<RevenueExpansion>{
 const result=expansionRecord(await commercialRequest(tenantId,'/api/revenue-expansion',signal,'POST',input),tenantId);
 if(result.customerId!==input.customerId||result.opportunityId!==input.opportunityId||result.catalogItemId!==input.catalogItemId||result.type!==input.type)throw Error('CRM_SCOPE_INVALID');return result;
}
export async function changeCommercialExpansion(tenantId:string,row:RevenueExpansion,action:'approve'|'attribute',signal:AbortSignal,paymentId?:string):Promise<RevenueExpansion>{
 const result=expansionRecord(await commercialRequest(tenantId,'/api/revenue-expansion/'+encodeURIComponent(row.id)+'/'+action,signal,'POST',{expectedUpdatedAt:row.updatedAt,...(action==='attribute'?{paymentId}:{})}),tenantId,row.id);
 if(result.customerId!==row.customerId||result.catalogItemId!==row.catalogItemId||result.status!==(action==='approve'?'APPROVED':'ATTRIBUTED')||action==='attribute'&&result.attributedPaymentId!==paymentId)throw Error('CRM_SCOPE_INVALID');return result;
}
