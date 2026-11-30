import {ApplicationError} from '../infrastructure/errors';
import type {FiscalSourceSnapshot} from './nfcoreSource';

/** Pinned additive NFCore Bridge extension. No issuance authority. */
export const SALES_PREPARATION_CONTRACT='nfcore.sales-preparation/v1' as const;
export type SaleDocumentKind='nfe'|'nfce';
export type SaleSourceBinding={tenant_id:string;unit_id:string;snapshot_id:string;fingerprint:string;amount_minor:number;currency:'BRL'};
export interface SaleRecipient {
 document:string;name:string;street:string;number:string;district:string;municipality_name:string;
 municipality_ibge_code:string;state:string;postal_code:string;ie_indicator:1|2|9;final_consumer:boolean;
 complement?:string|null;state_registration?:string|null;
}
export type SaleLine={product_id:string;quantity:string;unit_price:string;discount:string;freight:string;other:'0.00'};
export interface SalesPreparationRequest{
 contract_version:typeof SALES_PREPARATION_CONTRACT;source:SaleSourceBinding;document_kind:SaleDocumentKind;issued_at:string;
 jurisdiction:{state_code:string;municipality_ibge_code:string};policy_sha256:string;recipient:SaleRecipient|null;
 items:SaleLine[];payments:[{method:'pix';amount:string}];change_amount:'0.00';
}
export interface SalesPreparationReceipt{
 correlationId:string;source:SaleSourceBinding;documentKind:SaleDocumentKind;preparedDocumentId:string;status:string;
 replay:boolean;environment:'homologation';transmitted:false;
}
export interface SaleCommercialFacts{
 method:string|undefined;lines:{sourceItemId:string;quantity:number;unitPriceMinor:number;totalMinor:number}[];
 discountMinor:number;freightMinor:number;
}
export interface ReviewedSaleFacts{
 sourceSnapshotId:string;sourceFingerprint:string;documentKind:SaleDocumentKind;stateCode:string;municipalityIbgeCode:string;
 policySha256:string;issuedAt:string;recipient:SaleRecipient|null;
 lineMappings:{sourceItemId:string;fiscalProductId:string;discountMinor:number;freightMinor:number}[];
}
const LIMIT=999999999999;
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=LIMIT;
const plain=(v:unknown,max=256):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const fail=(code:string,category:'VALIDATION'|'CONFLICT'|'FORBIDDEN'|'PROVIDER'='VALIDATION'):never=>{
 throw new ApplicationError({category,code,message:'NFCore operation blocked or not confirmed.'});
};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function fields(v:Record<string,unknown>,required:string[],optional:string[]=[]){
 return required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
}
function recipient(v:unknown,kind:SaleDocumentKind):SaleRecipient|null{
 if(v===null){if(kind!=='nfce')return fail('NFCORE_RECIPIENT_REQUIRED');return null;}
 const strings=['document','name','street','number','district','municipality_name','municipality_ibge_code','state','postal_code'];
 if(!object(v)||!fields(v,[...strings,'ie_indicator','final_consumer'],['complement','state_registration'])||
 strings.some(k=>!plain(v[k]))||!['1','2','9'].includes(String(v.ie_indicator))||typeof v.ie_indicator!=='number'||
 typeof v.final_consumer!=='boolean'||!/^\d{7}$/.test(String(v.municipality_ibge_code))||
 !/^[A-Z]{2}$/.test(String(v.state))||!/^\d{8}$/.test(String(v.postal_code))||
 ['complement','state_registration'].some(k=>v[k]!==undefined&&v[k]!==null&&!plain(v[k])))
  return fail('NFCORE_RECIPIENT_REQUIRED');
 return v as unknown as SaleRecipient;
}
function cents(v:number):string{if(!amount(v))return fail('NFCORE_SALE_AMOUNT_INVALID');return Math.floor(v/100)+'.'+String(v%100).padStart(2,'0');}
function sum(values:number[]):number{const result=values.reduce((a,b)=>a+b,0);if(!amount(result))return fail('NFCORE_SALE_AMOUNT_INVALID');return result;}
/** A review chooses fiscal mappings and the document explicitly. It cannot
 * change the canonical source quantity, price, discount, freight or settlement. */
export function buildSalesPreparation(source:FiscalSourceSnapshot,facts:SaleCommercialFacts,review:unknown):SalesPreparationRequest{
 if(source.state!=='CLASSIFICATION_REQUIRED'||source.settlement!=='PSP_VERIFIED'||source.domain==='SERVICE_BOOKING'||
 source.automaticIssuanceAuthorized!==false||source.externalFiscalDocumentId!==null||facts.method!=='PIX')
  return fail('NFCORE_SALE_PREPARATION_SOURCE_DENIED','FORBIDDEN');
 if(!amount(source.amountMinor)||source.amountMinor===0||!id(source.tenantId)||!id(source.unitId)||!hex(source.id)||!hex(source.sourceFingerprint)||
 !amount(facts.discountMinor)||!amount(facts.freightMinor)||!Array.isArray(facts.lines)||facts.lines.length<1||facts.lines.length>500)
  return fail('NFCORE_SALE_AMOUNT_INVALID');
 if(!object(review)||!fields(review,['sourceSnapshotId','sourceFingerprint','documentKind','stateCode','municipalityIbgeCode','policySha256','issuedAt','recipient','lineMappings'])||
 review.sourceSnapshotId!==source.id||review.sourceFingerprint!==source.sourceFingerprint)
  return fail('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
 const kind=review.documentKind;
 if((kind!=='nfe'&&kind!=='nfce')||!source.eligibleKinds.includes(kind)||!['SP','MG'].includes(String(review.stateCode))||
 typeof review.stateCode!=='string'||typeof review.municipalityIbgeCode!=='string'||!/^\d{7}$/.test(review.municipalityIbgeCode)||
 !hex(review.policySha256)||typeof review.issuedAt!=='string'||!Number.isFinite(Date.parse(review.issuedAt))||
 new Date(review.issuedAt).toISOString()!==review.issuedAt||Date.parse(review.issuedAt)>Date.now()||
 !Array.isArray(review.lineMappings)||review.lineMappings.length!==facts.lines.length)
  return fail('NFCORE_SALE_REVIEW_INVALID');
 const items=allocateSaleLines(source,facts,review.lineMappings);
 return {contract_version:SALES_PREPARATION_CONTRACT,
  source:{tenant_id:source.tenantId,unit_id:source.unitId,snapshot_id:source.id,fingerprint:source.sourceFingerprint,amount_minor:source.amountMinor,currency:'BRL'},
  document_kind:kind,issued_at:review.issuedAt,jurisdiction:{state_code:review.stateCode,municipality_ibge_code:review.municipalityIbgeCode},
  policy_sha256:review.policySha256,recipient:recipient(review.recipient,kind),items,payments:[{method:'pix',amount:cents(source.amountMinor)}],change_amount:'0.00'};
}
/** Shared exact monetary allocation; no tax or recipient inference. */
export function allocateSaleLines(source:FiscalSourceSnapshot,facts:SaleCommercialFacts,lineMappings:unknown):SaleLine[]{
 if(!amount(source.amountMinor)||source.amountMinor===0||!amount(facts.discountMinor)||!amount(facts.freightMinor)||
  !Array.isArray(facts.lines)||facts.lines.length<1||facts.lines.length>500||
  !Array.isArray(lineMappings)||lineMappings.length!==facts.lines.length)return fail('NFCORE_SALE_AMOUNT_INVALID');
 const mappings=lineMappings;
 const discounts:number[]=[],freights:number[]=[],gross:number[]=[];
 const items:SaleLine[]=facts.lines.map((line,i)=>{
  const m=mappings[i];
  if(!object(m)||!fields(m,['sourceItemId','fiscalProductId','discountMinor','freightMinor'])||
   m.sourceItemId!==line.sourceItemId||!plain(line.sourceItemId)||!plain(m.fiscalProductId,128)||
   !amount(m.discountMinor)||!amount(m.freightMinor)||!Number.isSafeInteger(line.quantity)||line.quantity<=0||
   line.quantity>999999999999||!amount(line.unitPriceMinor)||line.unitPriceMinor===0||
   !amount(line.totalMinor)||line.quantity*line.unitPriceMinor!==line.totalMinor||
   m.discountMinor>line.totalMinor+m.freightMinor)
   return fail('NFCORE_SALE_LINE_REVIEW_INVALID');
  discounts.push(m.discountMinor);freights.push(m.freightMinor);gross.push(line.totalMinor);
  return {product_id:m.fiscalProductId,quantity:String(line.quantity),unit_price:cents(line.unitPriceMinor),discount:cents(m.discountMinor),freight:cents(m.freightMinor),other:'0.00'};
 });
 if(sum(discounts)!==facts.discountMinor||sum(freights)!==facts.freightMinor||
 sum(gross)-facts.discountMinor+facts.freightMinor!==source.amountMinor)
  return fail('NFCORE_SALE_AMOUNT_INVALID','CONFLICT');
 return items;
}
const statuses=['ready_to_transmit','transmitting','authorized','rejected','contingency','contingency_pending','cancel_requested','cancelled','error'];
export function parseSalesPreparationReceipt(raw:unknown,request:SalesPreparationRequest,correlationId:string):SalesPreparationReceipt{
 if(!object(raw)||!fields(raw,['contract_version','source','document_kind','document_id','status','replay','environment','transmitted'])||
 raw.contract_version!==SALES_PREPARATION_CONTRACT||!object(raw.source)||
 !fields(raw.source,['tenant_id','unit_id','snapshot_id','fingerprint','amount_minor','currency'])||
 raw.source.tenant_id!==request.source.tenant_id||raw.source.unit_id!==request.source.unit_id||
 raw.source.snapshot_id!==request.source.snapshot_id||raw.source.fingerprint!==request.source.fingerprint||
 raw.source.amount_minor!==request.source.amount_minor||raw.source.currency!=='BRL'||
 raw.document_kind!==request.document_kind||typeof raw.document_id!=='string'||!/^native-sale-[a-f0-9]{40}$/.test(raw.document_id)||
 typeof raw.status!=='string'||!statuses.includes(raw.status)||typeof raw.replay!=='boolean'||raw.environment!=='homologation'||raw.transmitted!==false)
  return fail('NFCORE_SALE_RECEIPT_INVALID','PROVIDER');
 return {correlationId,source:{...request.source},documentKind:request.document_kind,preparedDocumentId:raw.document_id,
  status:raw.status,replay:raw.replay,environment:'homologation',transmitted:false};
}
