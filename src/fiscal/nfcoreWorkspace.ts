import {fiscalError,assertBridgeScope,type BridgeScope,type NFCoreBridge,type FiscalKind} from './nfcoreBridge';
import {GOVERNANCE_CONTRACT,governedRef,governedSource,sameGovernedRef,type GovernedProposal,type GovernedRecord,type GovernedRef} from './nfcoreGovernanceContract';
import {allocateSaleLines} from './nfcoreSaleContract';
import {fiscalSourceDigest,type FiscalSourceDomain} from './nfcoreSource';
import {NFCoreGovernedSalePreparationService,type FiscalSourceSelector,type FiscalReviewSource,type FirestoreNFCoreJournal} from './nfcoreJournal';

export type CatalogKind='recipient'|'product'|'service';
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
function exact(x:unknown,required:string[],optional:string[]=[]):Record<string,unknown>{
 if(!object(x)||required.some(k=>!Object.hasOwn(x,k))||Object.keys(x).some(k=>!required.includes(k)&&!optional.includes(k)))
  return fiscalError('NFCORE_WORKSPACE_INPUT_INVALID');
 return x;
}
const id=(x:unknown,max=128):x is string=>typeof x==='string'&&x.length<=max&&/^[A-Za-z0-9_-]+$/.test(x);
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const text=(x:unknown,max=120):x is string=>typeof x==='string'&&x.length>0&&x.length<=max&&x===x.trim()&&!/[\x00-\x1f\x7f]/.test(x);
const version=(x:unknown,min=0):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=2147483645;
const cents=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=999999999999;
function iso(x:unknown):x is string{return typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;}
function expiry(x:unknown):string{
 if(!iso(x)||Date.parse(x)<=Date.now()||Date.parse(x)>Date.now()+366*86400000)return fiscalError('NFCORE_WORKSPACE_EXPIRY_INVALID');
 return x;
}
function number(x:unknown):number{if(!version(x))return fiscalError('NFCORE_WORKSPACE_VERSION_INVALID');return x;}
function identifier(x:unknown,max=128):string{if(!id(x,max))return fiscalError('NFCORE_WORKSPACE_ID_INVALID');return x;}
function kind(x:unknown):FiscalKind{if(x!=='nfe'&&x!=='nfce'&&x!=='nfse')return fiscalError('NFCORE_WORKSPACE_INPUT_INVALID');return x;}
function catalogKind(x:unknown):CatalogKind{if(x!=='recipient'&&x!=='product'&&x!=='service')return fiscalError('NFCORE_WORKSPACE_INPUT_INVALID');return x;}
function commandKey(x:unknown):string{if(typeof x!=='string'||!/^[a-f0-9-]{36}$/.test(x))return fiscalError('NFCORE_WORKSPACE_COMMAND_REQUIRED');return x;}
const money=(v:number)=>Math.floor(v/100)+'.'+String(v%100).padStart(2,'0');
function approved(record:GovernedRecord,reference:GovernedRef):void{
 if(record.state!=='approved'||Date.parse(record.expires_at)<=Date.now()||!sameGovernedRef(record,reference))
  fiscalError('NFCORE_GOVERNED_REVIEW_UNAVAILABLE','CONFLICT');
}
export function selector(scope:BridgeScope,input:unknown):FiscalSourceSelector{
 assertBridgeScope(scope);
 const row=exact(input,['domain','recordId']);
 if(!['QUOTE_SALE','RETAIL','SERVICE_BOOKING','FOOD_ORDER'].includes(String(row.domain)))return fiscalError('NFCORE_SOURCE_SELECTOR_INVALID');
 return {...scope,domain:row.domain as FiscalSourceDomain,recordId:identifier(row.recordId,256)};
}
export function registryData(k:CatalogKind,value:unknown):Record<string,unknown>{
 if(k==='product'){
  const v=exact(value,['product_id','profile_version']);
  if(!id(v.product_id)||!version(v.profile_version,1))return fiscalError('NFCORE_WORKSPACE_INPUT_INVALID');
  return v;
 }
 if(k==='recipient'){
  const names=['document','name','street','number','district','municipality_name','municipality_ibge_code','state','postal_code'];
  const v=exact(value,[...names,'ie_indicator','final_consumer'],['complement','state_registration']);
  if(names.some(key=>!text(v[key]))||typeof v.ie_indicator!=='number'||![1,2,9].includes(v.ie_indicator)||
   typeof v.final_consumer!=='boolean'||!/^\d{7}$/.test(String(v.municipality_ibge_code))||
   !/^\d{8}$/.test(String(v.postal_code))||!/^[A-Z]{2}$/.test(String(v.state))||
   ['complement','state_registration'].some(key=>v[key]!==undefined&&v[key]!==null&&!text(v[key])))
   return fiscalError('NFCORE_WORKSPACE_INPUT_INVALID');
  return v;
 }
 const v=exact(value,['state_code','municipality_ibge_code','municipal_service_code','description','source_normative','rule_version','iss_withheld'],
  ['national_taxation_code','nbs_code','municipal_taxation_detail']);
 if(!/^[A-Z]{2}$/.test(String(v.state_code))||!/^\d{7}$/.test(String(v.municipality_ibge_code))||
  !text(v.municipal_service_code,512)||!text(v.description,1000)||!text(v.source_normative,512)||
  !version(v.rule_version,1)||typeof v.iss_withheld!=='boolean'||
  ['national_taxation_code','nbs_code','municipal_taxation_detail'].some(key=>v[key]!==undefined&&v[key]!==null&&!text(v[key],64)))
  return fiscalError('NFCORE_WORKSPACE_INPUT_INVALID');
 return v;
}
export function catalogProposal(body:unknown):GovernedProposal{
 const row=exact(body,['kind','externalId','expectedVersion','expiresAt','data']);
 const k=catalogKind(row.kind);
 return {contract_version:GOVERNANCE_CONTRACT,kind:k,external_id:identifier(row.externalId),
  expected_version:number(row.expectedVersion),action:'propose',data:registryData(k,row.data),evidence:null,expires_at:expiry(row.expiresAt)};
}
export function buildReviewProposal(current:FiscalReviewSource,input:unknown):GovernedProposal{
 const row=exact(input,['sourceSnapshotId','sourceFingerprint','documentKind','stateCode','municipalityIbgeCode',
  'policySha256','recipientRef','lineMappings','expectedVersion','expiresAt','issuedAt']);
 const s=current.snapshot,k=kind(row.documentKind);
 if(row.sourceSnapshotId!==s.id||row.sourceFingerprint!==s.sourceFingerprint||!s.eligibleKinds.includes(k)||
  !cents(s.amountMinor)||s.amountMinor===0||s.automaticIssuanceAuthorized!==false||s.externalFiscalDocumentId!==null||
  !hex(row.policySha256)||typeof row.stateCode!=='string'||!/^[A-Z]{2}$/.test(row.stateCode)||
  typeof row.municipalityIbgeCode!=='string'||!/^\d{7}$/.test(row.municipalityIbgeCode)||
  !Array.isArray(row.lineMappings)||!iso(s.occurredAt)||Date.parse(s.occurredAt)>Date.now()||
  !iso(row.issuedAt)||Date.parse(row.issuedAt)>Date.now())
  return fiscalError('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
 const recipient=row.recipientRef===null?null:governedRef(row.recipientRef);
 if(!recipient&&k!=='nfce')return fiscalError('NFCORE_RECIPIENT_REQUIRED');
 const source=governedSource({tenant_id:s.tenantId,unit_id:s.unitId,snapshot_id:s.id,fingerprint:s.sourceFingerprint,amount_minor:s.amountMinor,currency:'BRL'});
 let lines:Record<string,unknown>[],payments:Record<string,unknown>[];
 if(k==='nfse'){
  // Service completion and explicit price, not deposit as payment or full settlement.
  if(s.domain!=='SERVICE_BOOKING'||s.state!=='SERVICE_CONTRACT_REQUIRED'||!current.serviceId||
   row.lineMappings.length!==1)return fiscalError('NFCORE_SERVICE_PREPARATION_UNSUPPORTED','FORBIDDEN');
  const m=exact(row.lineMappings[0],['sourceItemId','ref']);
  if(m.sourceItemId!==current.serviceId)return fiscalError('NFCORE_SALE_LINE_REVIEW_INVALID');
  lines=[{ref:governedRef(m.ref),gross_amount:money(s.amountMinor)}];payments=[];
 }else{
  const facts=current.facts;
  if(!facts)return fiscalError('NFCORE_SALE_PREPARATION_SOURCE_DENIED','FORBIDDEN');
  const mappings=row.lineMappings.map(m=>{
   const v=exact(m,['sourceItemId','ref','discountMinor','freightMinor']);
   if(!cents(v.discountMinor)||!cents(v.freightMinor))return fiscalError('NFCORE_SALE_LINE_REVIEW_INVALID');
   return {sourceItemId:v.sourceItemId,ref:governedRef(v.ref),discountMinor:v.discountMinor,freightMinor:v.freightMinor};
  });
  // Commercial facts and exact cent allocations are canonical; no fabricated recipient.
  if(s.state!=='CLASSIFICATION_REQUIRED'||s.settlement!=='PSP_VERIFIED'||s.domain==='SERVICE_BOOKING'||
   facts.method!=='PIX'||!['SP','MG'].includes(row.stateCode))return fiscalError('NFCORE_SALE_PREPARATION_SOURCE_DENIED','FORBIDDEN');
  const material=allocateSaleLines(s,facts,mappings.map(m=>({sourceItemId:m.sourceItemId,fiscalProductId:m.ref.external_id,
   discountMinor:m.discountMinor,freightMinor:m.freightMinor})));
  lines=material.map(({product_id:_,...item},i)=>({...item,ref:mappings[i].ref}));
  payments=[{method:'pix',amount:money(s.amountMinor)}];
 }
 return {contract_version:GOVERNANCE_CONTRACT,kind:'review',external_id:s.id,
  expected_version:number(row.expectedVersion),action:'propose',evidence:null,expires_at:expiry(row.expiresAt),
  data:{source,document_kind:k,issued_at:row.issuedAt,jurisdiction:{state_code:row.stateCode,municipality_ibge_code:row.municipalityIbgeCode},
   policy_sha256:row.policySha256,recipient_ref:recipient,lines,payments,change_amount:'0.00'}};
}
export type WorkspaceJournal=Pick<FirestoreNFCoreJournal,'captureReviewSource'|'saveReviewLink'|'approvedReviewLink'|'saveCatalogReceipt'>;
export type WorkspaceBridge=Pick<NFCoreBridge,'governedRecord'|'governedPolicy'|'proposeGovernedRecord'|'assertGovernedSales'>;
export class FiscalWorkspaceService{
 constructor(readonly scope:BridgeScope,private readonly journal:WorkspaceJournal,private readonly bridge:WorkspaceBridge,
  private readonly preparation:Pick<NFCoreGovernedSalePreparationService,'prepare'>){}
 async query(body:unknown){
  const v=exact(body,['kind','externalId']);const externalId=identifier(v.externalId);
  if(v.kind==='policy')return this.bridge.governedPolicy(this.scope,kind(externalId));
  const k=v.kind==='review'?'review':catalogKind(v.kind);
  return this.bridge.governedRecord(this.scope,k,externalId);
 }
 async proposeCatalog(body:unknown,key:unknown,actor:string){
  const proposal=catalogProposal(body);
  // Idempotency is bound to the authenticated actor, scope and explicit key.
  const token='ui-catalog-'+fiscalSourceDigest([this.scope,actor,commandKey(key)]);
  const receipt=await this.bridge.proposeGovernedRecord(this.scope,proposal,token);
  await this.journal.saveCatalogReceipt(this.scope,actor,token,receipt);
  return receipt;
 }
 async source(body:unknown){return this.journal.captureReviewSource(selector(this.scope,body));}
 async proposeReview(body:unknown,actor:string){
  const v=exact(body,['selector','review']),s=selector(this.scope,v.selector);
  const current=await this.journal.captureReviewSource(s),proposal=buildReviewProposal(current,v.review);
  const k=kind(proposal.data.document_kind);
  const policy=await this.bridge.governedPolicy(this.scope,k);
  if(policy.policy_sha256!==proposal.data.policy_sha256)return fiscalError('NFCORE_GOVERNED_POLICY_CHANGED','CONFLICT');
  const recipient=proposal.data.recipient_ref;
  if(recipient!==null){const ref=governedRef(recipient);approved(await this.bridge.governedRecord(this.scope,'recipient',ref.external_id),ref);}
  const refs=new Map<string,GovernedRef>();
  for(const item of proposal.data.lines as Array<{ref:unknown}>){
   const ref=governedRef(item.ref),old=refs.get(ref.external_id);
   if(old&&!sameGovernedRef(old,ref))return fiscalError('NFCORE_SALE_LINE_REVIEW_INVALID','CONFLICT');
   refs.set(ref.external_id,ref);
  }
  // Bound remote request fan-out for the administrative interface.
  if(refs.size>100)return fiscalError('NFCORE_WORKSPACE_REFERENCE_LIMIT');
  for(const ref of refs.values())approved(await this.bridge.governedRecord(this.scope,k==='nfse'?'service':'product',ref.external_id),ref);
  // NFCore validates all refs, policy and expiry in one authoritative transaction.
  // No consumer-side approval; the remote draft is bound to a local source/link.
  const digest=fiscalSourceDigest(proposal),token='ui-review-'+fiscalSourceDigest([this.scope,actor,digest]);
  const draft=await this.bridge.proposeGovernedRecord(this.scope,proposal,token);
  const reference=governedRef({external_id:draft.external_id,version:draft.version,pin:draft.pin});
  await this.journal.saveReviewLink(s,current.snapshot,{...this.scope,sourceSnapshotId:current.snapshot.id,
   sourceFingerprint:current.snapshot.sourceFingerprint,documentKind:k,draft:reference,actorId:actor,proposalDigest:digest});
  return draft;
 }
 async prepare(body:unknown){
  const v=exact(body,['selector','sourceSnapshotId','sourceFingerprint','approvedReview']),s=selector(this.scope,v.selector);
  const current=await this.journal.captureReviewSource(s);
  if(v.sourceSnapshotId!==current.snapshot.id||v.sourceFingerprint!==current.snapshot.sourceFingerprint)
   return fiscalError('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
  const ref=governedRef(v.approvedReview);
  if(ref.external_id!==current.snapshot.id)return fiscalError('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
  const record=await this.bridge.governedRecord(this.scope,'review',ref.external_id);approved(record,ref);
  const link=await this.journal.approvedReviewLink(s,current.snapshot,record);
  if(link.documentKind==='nfse')return fiscalError('NFCORE_SERVICE_PREPARATION_UNSUPPORTED','FORBIDDEN');
  const result=await this.preparation.prepare(s,{sourceSnapshotId:current.snapshot.id,
   sourceFingerprint:current.snapshot.sourceFingerprint,documentKind:link.documentKind,approvedReview:ref});
  return {phase:result.phase,sourceSnapshotId:result.sourceSnapshotId,sourceFingerprint:result.sourceFingerprint,
   documentKind:link.documentKind,preparedDocumentId:result.receipt?.preparedDocumentId??null,
   status:result.receipt?.status??null,automaticIssuanceAuthorized:false as const,transmitted:false as const};
 }
}
