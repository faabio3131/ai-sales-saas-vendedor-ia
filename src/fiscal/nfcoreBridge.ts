import {randomUUID} from 'node:crypto';
import {ApplicationError} from '../infrastructure/errors';
import {SALES_PREPARATION_CONTRACT,parseSalesPreparationReceipt,type SalesPreparationRequest,type SalesPreparationReceipt} from './nfcoreSaleContract';

import {GOVERNANCE_CONTRACT,governedSource,parseGovernedRecord,parseGovernedPreparation,requireApprovedReview,validateGovernedCommand,validateGovernedProposal,type RegistryKind,type GovernedRecord,type GovernedProposal,type GovernedPreparationCommand,type GovernedPreparationReceipt,parseGovernedPolicy,type GovernedPolicy} from './nfcoreGovernanceContract';

/** NFCore Bridge 1.1.0 transport; capability payload version 1.0.0.
 * Provider runtime at 3b13071e accepts prepared references, not neutral issuance
 * bodies. This adapter is never a tax authority; the additive sales extension delegates preparation to NFCore. */
export const NFCORE_CONTRACT_SHA='3b13071e2f11e32b38a9268bf9433960449fe7e1';
export const NFCORE_HOST='fm.vendedor-ia';
export type FiscalKind='nfe'|'nfce'|'nfse';
export type BridgeScope={tenantId:string;unitId:string};
export type FiscalJurisdiction={documentKind:FiscalKind;stateCode:string;municipalityIbgeCode?:string};
export type Readiness='CONTRACT_ONLY'|'HOMOLOGATION_READY'|'PRODUCTION_APPROVED';
export type CapabilityReceipt={correlationId:string;readiness:Readiness;capabilityVersion:string;capabilities:string[]};
export type PreparedReceipt={correlationId:string;documentId:string;status:string;replay:boolean;recoveryRequired:boolean;resultReference:string|null};
export type QueryReceipt={correlationId:string;accessKey:string;status:string;protocolReference:string|null};
export type BridgeOptions={origin:string;scope:BridgeScope;credentialId:string;secret:string;timeoutMs?:number;syntheticMutationTest?:boolean;salesPreparationEnabled?:boolean;governedSalesEnabled?:boolean;assertWorkloadAuthority?:()=>void};
const states=['draft','validating','ready_to_sign','signing','ready_to_transmit','transmitting','authorized','rejected','contingency','contingency_pending','cancel_requested','cancelled','error'];
const actions=['nfe','nfce','nfse','issue','query','cancel','inutilize','contingency','reconcile','archive_reference'];
const readiness=['CONTRACT_ONLY','HOMOLOGATION_READY','PRODUCTION_APPROVED'];
const UFS='AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
export function fiscalError(code:string,category:'VALIDATION'|'FORBIDDEN'|'CONFLICT'|'PROVIDER'='VALIDATION'):never{
 throw new ApplicationError({category,code,message:'NFCore operation blocked or not confirmed.'});
}
function text(v:unknown,max:number):v is string{return typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);}
export function assertBridgeScope(s:BridgeScope):void{
 if(!s||!text(s.tenantId,128)||!text(s.unitId,128)||!/^[-A-Za-z0-9_]+$/.test(s.tenantId)||!/^[-A-Za-z0-9_]+$/.test(s.unitId))fiscalError('NFCORE_SCOPE_INVALID');
}
export function assertFiscalJurisdiction(j:FiscalJurisdiction):void{
 if(!j||!['nfe','nfce','nfse'].includes(j.documentKind)||!UFS.includes(j.stateCode)||
 (j.municipalityIbgeCode!==undefined&&!/^[0-9]{7}$/.test(j.municipalityIbgeCode))||
 (j.documentKind==='nfse'&&!j.municipalityIbgeCode))fiscalError('NFCORE_JURISDICTION_REQUIRED');
}
function record(v:unknown):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v))fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
 return v as Record<string,unknown>;
}
function exact(row:Record<string,unknown>,required:string[],optional:string[]=[]):void{
 if(required.some(k=>!Object.hasOwn(row,k))||Object.keys(row).some(k=>!required.includes(k)&&!optional.includes(k)))fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
}
function nullable(v:unknown,max:number):v is string|null{return v===null||text(v,max);}
export function parseCapabilities(raw:unknown,correlationId:string):CapabilityReceipt{
 const v=record(raw);
 exact(v,['contract_version','readiness','capability_version','capabilities','correlation_id'],['provenance']);
 if(v.contract_version!=='1.0.0'||v.correlation_id!==correlationId||(typeof v.readiness!=='string'||!readiness.includes(v.readiness))||
 !text(v.capability_version,64)||!Array.isArray(v.capabilities)||v.capabilities.length>actions.length||
 v.capabilities.some(c=>typeof c!=='string'||!actions.includes(c))||new Set(v.capabilities).size!==v.capabilities.length||
 (v.provenance!==undefined&&!nullable(v.provenance,512)))fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
 return {correlationId,readiness:v.readiness as Readiness,capabilityVersion:v.capability_version,capabilities:v.capabilities as string[]};
}
export function requireFiscalAction(cap:CapabilityReceipt,kind:FiscalKind,action:'issue'|'query'|'reconcile'):void{
 // A production approval is not a homologation approval and never grants local authority.
 if(cap.readiness!=='HOMOLOGATION_READY'||!cap.capabilities.includes(kind)||!cap.capabilities.includes(action))
 fiscalError('NFCORE_CAPABILITY_DENIED','FORBIDDEN');
}
function parsePrepared(raw:unknown,documentId:string,correlationId:string,mode:'issue'|'reconcile'):PreparedReceipt{
 const v=record(raw);
 exact(v,['document_id','status','replay','recovery_required','result_reference'],mode==='issue'?['rejection_reason','rejection_message']:['query_status']);
 if(v.document_id!==documentId||typeof v.status!=='string'||!states.includes(v.status)||
 typeof v.replay!=='boolean'||typeof v.recovery_required!=='boolean'||!nullable(v.result_reference,512)||
 (v.status==='authorized'&&!v.recovery_required&&!text(v.result_reference,512)))fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
 // Provider diagnostic messages are deliberately not persisted or returned.
 return {correlationId,documentId,status:v.status,replay:v.replay,recoveryRequired:v.recovery_required,resultReference:v.result_reference};
}
function parseQuery(raw:unknown,key:string,correlationId:string):QueryReceipt{
 const v=record(raw);
 exact(v,['access_key','status','provider_request_id','protocol_reference']);
 if(v.access_key!==key||(typeof v.status!=='string'||!['authorized','cancelled','not_found','pending','rejected','unknown','unavailable'].includes(v.status))||
 !nullable(v.provider_request_id,512)||!nullable(v.protocol_reference,512))fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
 return {correlationId,accessKey:key,status:v.status,protocolReference:v.protocol_reference};
}
const RESPONSE_LIMIT=64*1024;
async function readResponse(response:Response):Promise<unknown>{
 if(!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')||!response.body)fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');
 const reader=response.body.getReader();let count=0;const chunks:Uint8Array[]=[];
 try{
  while(true){const {done,value}=await reader.read();if(done)break;
   count+=value.length;if(count>RESPONSE_LIMIT){await reader.cancel();fiscalError('NFCORE_RESPONSE_TOO_LARGE','PROVIDER');}
   chunks.push(value);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 }catch(e){if(e instanceof ApplicationError)throw e;return fiscalError('NFCORE_RESPONSE_INVALID','PROVIDER');}
 finally{reader.releaseLock();}
}
export class NFCoreBridge {
 private readonly origin:string;private readonly scope:Readonly<BridgeScope>;private readonly credentialId:string;private readonly secret:string;
 private readonly timeoutMs:number;private readonly synthetic:boolean;private readonly salesPreparation:boolean;private readonly governedSales:boolean;
 private readonly assertWorkloadAuthority:(()=>void)|undefined;
 constructor(o:BridgeOptions){
  assertBridgeScope(o.scope);
  let u:URL;try{u=new URL(o.origin);}catch{fiscalError('NFCORE_ORIGIN_INVALID');}
  const loopback=u.protocol==='http:'&&u.hostname==='127.0.0.1'&&!!u.port&&process.env.NODE_ENV==='test';
  if((u.protocol!=='https:'&&!loopback)||u.username||u.password||u.pathname!=='/'||u.search||u.hash||u.hostname.endsWith('.invalid')||
   (o.syntheticMutationTest===true&&!loopback))fiscalError('NFCORE_ORIGIN_INVALID');
  if(!text(o.credentialId,128)||!text(o.secret,4096)||o.secret.length<32||!/^[\x21-\x7e]+$/.test(o.secret))
   fiscalError('NFCORE_CREDENTIAL_INVALID');
  const timeout=o.timeoutMs??10000;if(!Number.isSafeInteger(timeout)||timeout<100||timeout>30000)fiscalError('NFCORE_TIMEOUT_INVALID');
  this.origin=u.origin;this.scope=Object.freeze({...o.scope});this.credentialId=o.credentialId;this.secret=o.secret;
  this.timeoutMs=timeout;this.synthetic=loopback&&o.syntheticMutationTest===true;
  this.salesPreparation=o.salesPreparationEnabled===true;this.governedSales=o.governedSalesEnabled===true;
  this.assertWorkloadAuthority=o.assertWorkloadAuthority;
  if(this.salesPreparation&&this.governedSales)fiscalError('NFCORE_SALE_MODES_CONFLICT','FORBIDDEN');
 }
 assertScope(s:BridgeScope){assertBridgeScope(s);if(s.tenantId!==this.scope.tenantId||s.unitId!==this.scope.unitId)fiscalError('NFCORE_SCOPE_DENIED','FORBIDDEN');}
 assertSyntheticMutation(s:BridgeScope){this.assertScope(s);if(!this.synthetic||process.env.NODE_ENV!=='test')fiscalError('NFCORE_MUTATION_DISABLED','FORBIDDEN');}
 assertSalesPreparation(s:BridgeScope){this.assertScope(s);if(!this.salesPreparation)fiscalError('NFCORE_SALES_PREPARATION_DISABLED','FORBIDDEN');}
 assertGovernedSales(s:BridgeScope){this.assertScope(s);if(!this.governedSales)fiscalError('NFCORE_GOVERNED_SALES_DISABLED','FORBIDDEN');}
 private async post(path:'/v1/capabilities/query'|'/v1/queries'|'/v1/issuances'|'/v1/reconciliations'|'/v1/sales/preparations'|'/v1/fiscal-registry/records/query'|'/v1/fiscal-registry/records/proposals'|'/v1/sales/governed-preparations',payload:object,status:number,key?:string){
  this.assertWorkloadAuthority?.();
  if((path==='/v1/issuances'||path==='/v1/reconciliations')&&!this.synthetic)fiscalError('NFCORE_MUTATION_DISABLED','FORBIDDEN');
  if(path==='/v1/sales/preparations'&&!this.salesPreparation)fiscalError('NFCORE_SALES_PREPARATION_DISABLED','FORBIDDEN');
  if((path==='/v1/fiscal-registry/records/query'||path==='/v1/fiscal-registry/records/proposals'||path==='/v1/sales/governed-preparations')&&!this.governedSales)fiscalError('NFCORE_GOVERNED_SALES_DISABLED','FORBIDDEN');
  const correlationId=randomUUID();
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),this.timeoutMs);
  try{
   const response=await fetch(this.origin+path,{method:'POST',redirect:'error',signal:controller.signal,headers:{
    'Authorization':'Bearer '+this.secret,'X-FM-Workload-Credential-Id':this.credentialId,'X-FM-Host-Namespace':NFCORE_HOST,
    'X-FM-Tenant-Id':this.scope.tenantId,'X-FM-Unit-Id':this.scope.unitId,'X-FM-Environment':'homologation',
    'X-Correlation-Id':correlationId,'Content-Type':'application/json','Accept':'application/json',...(key?{'Idempotency-Key':key}:{})
   },body:JSON.stringify(payload)});
   if(response.status!==status){await response.body?.cancel();
    if(response.status===401||response.status===403)fiscalError('NFCORE_AUTHORITY_DENIED','FORBIDDEN');
    if(response.status===409)fiscalError('NFCORE_REMOTE_CONFLICT','CONFLICT');
    if(response.status===429)fiscalError('NFCORE_RATE_LIMITED','PROVIDER');
    return fiscalError('NFCORE_REMOTE_UNCONFIRMED','PROVIDER');
   }
   if(response.headers.get('x-correlation-id')!==correlationId){await response.body?.cancel();return fiscalError('NFCORE_CORRELATION_MISMATCH','PROVIDER');}
   return {raw:await readResponse(response),correlationId};
  }catch(e){if(e instanceof ApplicationError)throw e;return fiscalError('NFCORE_REMOTE_UNCONFIRMED','PROVIDER');}
  finally{clearTimeout(timer);}
 }
 async capabilities(scope:BridgeScope,j:FiscalJurisdiction):Promise<CapabilityReceipt>{
  this.assertScope(scope);assertFiscalJurisdiction(j);
  const r=await this.post('/v1/capabilities/query',{document_kind:j.documentKind,state_code:j.stateCode,...(j.municipalityIbgeCode?{municipality_ibge_code:j.municipalityIbgeCode}:{})},200);
  return parseCapabilities(r.raw,r.correlationId);
 }
 async query(scope:BridgeScope,j:FiscalJurisdiction,accessKey:string):Promise<QueryReceipt>{
  this.assertScope(scope);
  if(!/^[0-9]{44}$/.test(accessKey)||j.documentKind==='nfse')fiscalError('NFCORE_QUERY_REFERENCE_INVALID');
  requireFiscalAction(await this.capabilities(scope,j),j.documentKind,'query');
  const r=await this.post('/v1/queries',{access_key:accessKey},200);
  return parseQuery(r.raw,accessKey,r.correlationId);
 }
 async prepareSale(scope:BridgeScope,request:SalesPreparationRequest,key:string):Promise<SalesPreparationReceipt>{
  this.assertSalesPreparation(scope);
  if(!request||request.contract_version!==SALES_PREPARATION_CONTRACT||request.source?.tenant_id!==scope.tenantId||request.source?.unit_id!==scope.unitId||!text(key,256))
   fiscalError('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
  const r=await this.post('/v1/sales/preparations',request,200,key);
  return parseSalesPreparationReceipt(r.raw,request,r.correlationId);
 }
 async governedPolicy(scope:BridgeScope,kind:FiscalKind):Promise<GovernedPolicy>{
  this.assertGovernedSales(scope);
  if(!['nfe','nfce','nfse'].includes(kind))fiscalError('NFCORE_GOVERNED_QUERY_INVALID');
  const r=await this.post('/v1/fiscal-registry/records/query',{contract_version:GOVERNANCE_CONTRACT,kind:'policy',external_id:kind},200);
  return parseGovernedPolicy(r.raw,kind);
 }
 async governedRecord(scope:BridgeScope,kind:RegistryKind,externalId:string):Promise<GovernedRecord>{
  this.assertGovernedSales(scope);
  if(!['recipient','product','service','review'].includes(kind)||!/^[-A-Za-z0-9_]{1,128}$/.test(externalId))fiscalError('NFCORE_GOVERNED_QUERY_INVALID');
  const r=await this.post('/v1/fiscal-registry/records/query',{contract_version:GOVERNANCE_CONTRACT,kind,external_id:externalId},200);
  return parseGovernedRecord(r.raw,kind,externalId);
 }
 async proposeGovernedRecord(scope:BridgeScope,proposal:GovernedProposal,key:string):Promise<GovernedRecord>{
  this.assertGovernedSales(scope);validateGovernedProposal(proposal);
  if(!text(key,256))fiscalError('NFCORE_GOVERNED_KEY_INVALID');
  if(proposal.kind==='review'){
   const source=governedSource(proposal.data.source);
   if(source.tenant_id!==scope.tenantId||source.unit_id!==scope.unitId)fiscalError('NFCORE_SCOPE_DENIED','FORBIDDEN');
  }
  const r=await this.post('/v1/fiscal-registry/records/proposals',proposal,200,key);
  const result=parseGovernedRecord(r.raw,proposal.kind,proposal.external_id);
  if(result.version!==proposal.expected_version+1||result.state!=='draft')fiscalError('NFCORE_GOVERNED_RECORD_INVALID','PROVIDER');
  return result;
 }
 async prepareGovernedSale(scope:BridgeScope,command:GovernedPreparationCommand,key:string):Promise<GovernedPreparationReceipt>{
  this.assertGovernedSales(scope);
  const c=validateGovernedCommand(command);
  if(c.request.source.tenant_id!==scope.tenantId||c.request.source.unit_id!==scope.unitId||!text(key,256))
   fiscalError('NFCORE_SALE_REVIEW_BINDING_INVALID','CONFLICT');
  requireApprovedReview(await this.governedRecord(scope,'review',c.request.review.external_id),c.request.review);
  const r=await this.post('/v1/sales/governed-preparations',c.request,200,key);
  return parseGovernedPreparation(r.raw,c,r.correlationId);
 }
 /** Exact runtime transport implemented for internal loopback qualification only.
  * No real host can execute these methods until NFCore exposes source-bound
  * preparation and the governed authorization contract is reconciled. */
 async prepared(scope:BridgeScope,j:FiscalJurisdiction,documentId:string,key:string,mode:'issue'|'reconcile'):Promise<PreparedReceipt>{
  this.assertSyntheticMutation(scope);
  if(!text(documentId,128)||!text(key,256)||j.documentKind==='nfse'||!['issue','reconcile'].includes(mode))fiscalError('NFCORE_PREPARED_REFERENCE_INVALID');
  requireFiscalAction(await this.capabilities(scope,j),j.documentKind,mode);
  const r=await this.post(mode==='issue'?'/v1/issuances':'/v1/reconciliations',{document_id:documentId},mode==='issue'?202:200,key);
  return parsePrepared(r.raw,documentId,r.correlationId,mode);
 }
}
