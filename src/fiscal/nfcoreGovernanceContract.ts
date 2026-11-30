import {ApplicationError} from '../infrastructure/errors';
import {parseSalesPreparationReceipt,SALES_PREPARATION_CONTRACT,type SaleCommercialFacts,type SaleDocumentKind,type SaleSourceBinding,type SalesPreparationReceipt} from './nfcoreSaleContract';
import type {FiscalSourceSnapshot} from './nfcoreSource';

export const GOVERNANCE_CONTRACT='nfcore.sales-governance/v1' as const;
export const GOVERNANCE_NFCORE_SHA='dcef6466d4f9679c3657ac5f035cad67852b100d';
export type RegistryKind='recipient'|'product'|'service'|'review';
export interface GovernedRef{external_id:string;version:number;pin:string}
export interface GovernedRecord extends GovernedRef{
 contract_version:typeof GOVERNANCE_CONTRACT;kind:RegistryKind;state:'draft'|'approved'|'rejected'|'revoked';
 recorded_at:string;expires_at:string;binding_id:string;previous_pin:string|null;
}
export interface GovernedProposal{
 contract_version:typeof GOVERNANCE_CONTRACT;kind:RegistryKind;external_id:string;expected_version:number;
 action:'propose';data:Record<string,unknown>;evidence:null;expires_at:string;
}
export interface GovernedPreparationRequest{contract_version:typeof GOVERNANCE_CONTRACT;source:SaleSourceBinding;review:GovernedRef}
export interface GovernedPreparationCommand{request:GovernedPreparationRequest;documentKind:SaleDocumentKind}
export interface GovernedPreparationReceipt extends SalesPreparationReceipt{review:GovernedRef}
const kinds=['recipient','product','service','review'];
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const text=(v:unknown,n:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=n&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=1&&v<=2147483646;
const date=(v:unknown):v is string=>typeof v==='string'&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v));
const money=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=999999999999;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fields=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function fail(code:string,category:'VALIDATION'|'CONFLICT'|'FORBIDDEN'|'PROVIDER'='VALIDATION'):never{
 throw new ApplicationError({category,code,message:'NFCore governed operation blocked or not confirmed.'});
}
export function governedRef(v:unknown):GovernedRef{
 if(!object(v)||!fields(v,['external_id','version','pin'])||!id(v.external_id)||!version(v.version)||!hex(v.pin))
  return fail('NFCORE_GOVERNED_REFERENCE_INVALID');
 return {external_id:v.external_id,version:v.version,pin:v.pin};
}
export function sameGovernedRef(a:GovernedRef,b:GovernedRef):boolean{
 return a.external_id===b.external_id&&a.version===b.version&&a.pin===b.pin;
}
export function governedSource(v:unknown):SaleSourceBinding{
 if(!object(v)||!fields(v,['tenant_id','unit_id','snapshot_id','fingerprint','amount_minor','currency'])||
 !id(v.tenant_id)||!id(v.unit_id)||!hex(v.snapshot_id)||!hex(v.fingerprint)||!money(v.amount_minor)||v.amount_minor===0||v.currency!=='BRL')
  return fail('NFCORE_GOVERNED_SOURCE_INVALID');
 return {tenant_id:v.tenant_id,unit_id:v.unit_id,snapshot_id:v.snapshot_id,fingerprint:v.fingerprint,amount_minor:v.amount_minor,currency:'BRL'};
}
export function validateGovernedCommand(c:GovernedPreparationCommand):GovernedPreparationCommand{
 if(!object(c)||!fields(c,['request','documentKind'])||!['nfe','nfce'].includes(c.documentKind)||
 !object(c.request)||!fields(c.request,['contract_version','source','review'])||c.request.contract_version!==GOVERNANCE_CONTRACT)
  return fail('NFCORE_GOVERNED_COMMAND_INVALID');
 const source=governedSource(c.request.source),review=governedRef(c.request.review);
 if(review.external_id!==source.snapshot_id)return fail('NFCORE_GOVERNED_SOURCE_INVALID','CONFLICT');
 return {documentKind:c.documentKind,request:{contract_version:GOVERNANCE_CONTRACT,source,review}};
}
export function buildGovernedPreparation(s:FiscalSourceSnapshot,f:SaleCommercialFacts,selection:unknown):GovernedPreparationCommand{
 if(s.state!=='CLASSIFICATION_REQUIRED'||s.settlement!=='PSP_VERIFIED'||s.domain==='SERVICE_BOOKING'||
 s.automaticIssuanceAuthorized!==false||s.externalFiscalDocumentId!==null||f.method!=='PIX')
  return fail('NFCORE_SALE_PREPARATION_SOURCE_DENIED','FORBIDDEN');
 if(!object(selection)||!fields(selection,['sourceSnapshotId','sourceFingerprint','documentKind','approvedReview'])||
 selection.sourceSnapshotId!==s.id||selection.sourceFingerprint!==s.sourceFingerprint||
 (selection.documentKind!=='nfe'&&selection.documentKind!=='nfce')||!s.eligibleKinds.includes(selection.documentKind))
  return fail('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
 if(!money(s.amountMinor)||s.amountMinor===0||!money(f.discountMinor)||!money(f.freightMinor)||
 !Array.isArray(f.lines)||f.lines.length<1||f.lines.length>500)return fail('NFCORE_SALE_AMOUNT_INVALID');
 let total=0;
 for(const line of f.lines){
  if(!text(line.sourceItemId,256)||!Number.isSafeInteger(line.quantity)||line.quantity<=0||
   !money(line.unitPriceMinor)||line.unitPriceMinor===0||!money(line.totalMinor)||line.quantity*line.unitPriceMinor!==line.totalMinor)
    return fail('NFCORE_SALE_AMOUNT_INVALID');
  total+=line.totalMinor;if(!money(total))return fail('NFCORE_SALE_AMOUNT_INVALID');
 }
 if(total-f.discountMinor+f.freightMinor!==s.amountMinor)return fail('NFCORE_SALE_AMOUNT_INVALID','CONFLICT');
 return validateGovernedCommand({documentKind:selection.documentKind,request:{contract_version:GOVERNANCE_CONTRACT,
  source:{tenant_id:s.tenantId,unit_id:s.unitId,snapshot_id:s.id,fingerprint:s.sourceFingerprint,amount_minor:s.amountMinor,currency:'BRL'},
  review:governedRef(selection.approvedReview)}});
}
export function parseGovernedRecord(v:unknown,kind:RegistryKind,externalId:string):GovernedRecord{
 if(!object(v)||!fields(v,['contract_version','kind','external_id','version','state','recorded_at','expires_at','binding_id','previous_pin','pin'])||
 v.contract_version!==GOVERNANCE_CONTRACT||v.kind!==kind||v.external_id!==externalId||!kinds.includes(kind)||!id(externalId)||
 !version(v.version)||!hex(v.pin)||!['draft','approved','rejected','revoked'].includes(String(v.state))||
 !date(v.recorded_at)||!date(v.expires_at)||!text(v.binding_id,512)||!(v.previous_pin===null||hex(v.previous_pin)))
  return fail('NFCORE_GOVERNED_RECORD_INVALID','PROVIDER');
 return v as unknown as GovernedRecord;
}
export function requireApprovedReview(record:GovernedRecord,ref:GovernedRef):void{
 if(record.kind!=='review'||record.state!=='approved'||!sameGovernedRef(record,ref)||Date.parse(record.expires_at)<=Date.now())
  fail('NFCORE_GOVERNED_REVIEW_UNAVAILABLE','CONFLICT');
}
export function validateGovernedProposal(v:GovernedProposal):void{
 if(!object(v)||!fields(v,['contract_version','kind','external_id','expected_version','action','data','evidence','expires_at'])||
 v.contract_version!==GOVERNANCE_CONTRACT||!kinds.includes(v.kind)||!id(v.external_id)||
 !Number.isInteger(v.expected_version)||v.expected_version<0||v.expected_version>2147483646||
 v.action!=='propose'||v.evidence!==null||!object(v.data)||!date(v.expires_at)||Date.parse(v.expires_at)<=Date.now()||
 (v.kind==='review'&&(!hex(v.external_id)||governedSource(v.data.source).snapshot_id!==v.external_id)))
  fail('NFCORE_GOVERNED_PROPOSAL_INVALID');
}
export function parseGovernedPreparation(v:unknown,c:GovernedPreparationCommand,correlationId:string):GovernedPreparationReceipt{
 const expected=validateGovernedCommand(c);
 if(!object(v)||!fields(v,['contract_version','source','document_kind','document_id','status','replay','environment','transmitted','review'])||
 v.contract_version!==GOVERNANCE_CONTRACT)return fail('NFCORE_GOVERNED_RECEIPT_INVALID','PROVIDER');
 let reference:GovernedRef;
 try{reference=governedRef(v.review);}catch{return fail('NFCORE_GOVERNED_RECEIPT_INVALID','PROVIDER');}
 if(!sameGovernedRef(reference,expected.request.review))return fail('NFCORE_GOVERNED_RECEIPT_INVALID','PROVIDER');
 // Reuse existing strict source/receipt checks. The projection is local only.
 const {review:_,...legacy}=v;
 const result=parseSalesPreparationReceipt({...legacy,contract_version:SALES_PREPARATION_CONTRACT},
  {source:expected.request.source,document_kind:expected.documentKind} as Parameters<typeof parseSalesPreparationReceipt>[1],correlationId);
 return {...result,review:reference};
}

/** Current NFCore policy metadata, not authorization to prepare or issue. */
export type GovernedPolicy={
 contract_version:typeof GOVERNANCE_CONTRACT;kind:'policy';document_kind:'nfe'|'nfce'|'nfse';
 policy_id:string;version:number;policy_sha256:string;
 issuer_profile_id?:string;issuer_profile_version?:number;products?:Record<string,{version:number}>;
};
export function parseGovernedPolicy(v:unknown,kind:GovernedPolicy['document_kind']):GovernedPolicy{
 const base=['contract_version','kind','document_kind','policy_id','version','policy_sha256'];
 if(!object(v)||!fields(v,kind==='nfse'?base:[...base,'issuer_profile_id','issuer_profile_version','products'])||
  v.contract_version!==GOVERNANCE_CONTRACT||v.kind!=='policy'||v.document_kind!==kind||!text(v.policy_id,512)||
  !version(v.version)||!hex(v.policy_sha256))return fail('NFCORE_GOVERNED_POLICY_INVALID','PROVIDER');
 if(kind!=='nfse'&&(!text(v.issuer_profile_id,512)||!version(v.issuer_profile_version)||!object(v.products)||
  Object.entries(v.products).some(([k,val])=>!id(k)||!object(val)||!fields(val,['version'])||!version(val.version))))
  return fail('NFCORE_GOVERNED_POLICY_INVALID','PROVIDER');
 return v as unknown as GovernedPolicy;
}
