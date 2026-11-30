import type {GovernedRecord,GovernedPolicy,GovernedRef} from '../fiscal/nfcoreGovernanceContract';
import type {FiscalReviewSource} from '../fiscal/nfcoreJournal';

export type FiscalScope={tenantId:string;unitId:string};
export interface FiscalWorkspaceStatus{tenantId:string;unitId:string|null;unitIds:string[];enabled:boolean;environment:'homologation';automaticIssuanceAuthorized:false}
export type PreparationView={phase:'SENDING'|'UNCONFIRMED'|'PREPARED'|'REVIEW_REQUIRED'|'SOURCE_CHANGED_REVIEW';sourceSnapshotId:string;
 sourceFingerprint:string;documentKind:'nfe'|'nfce';preparedDocumentId:string|null;status:string|null;
 automaticIssuanceAuthorized:false;transmitted:false};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const amount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('NFCORE_UI_RESPONSE_INVALID');return v as Record<string,unknown>;}
export async function fiscalRequest(tenantId:string,path:string,signal:AbortSignal,body?:unknown,key?:string):Promise<unknown>{
 if(!id(tenantId)||!path.startsWith('/api/fiscal-governance/'))throw Error('NFCORE_UI_SCOPE_INVALID');
 const response=await fetch(path,{method:body===undefined?'GET':'POST',signal,credentials:'same-origin',
  headers:{'x-tenant-id':tenantId,...(body===undefined?{}:{'content-type':'application/json'}),...(key?{'Idempotency-Key':key}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});
 const envelope=obj(await response.json());
 if(!response.ok||envelope.ok!==true){
  const code=envelope.error&&typeof envelope.error==='object'?(envelope.error as {code?:unknown}).code:undefined;
  if(response.status===401||response.status===403)throw Error('NFCORE_UI_ACCESS_DENIED');
  if(typeof code==='string'&&/^NFCORE_[A-Z0-9_]{1,100}$/.test(code))throw Error(code);
  throw Error('NFCORE_UI_REQUEST_FAILED');
 }
 return envelope.data;
}
export function fiscalStatusView(tenantId:string,value:unknown):FiscalWorkspaceStatus{
 const row=obj(value);
 // The qualified single-scope response remains readable during a rolling update.
 const units=row.unitIds===undefined?(id(row.unitId)?[row.unitId]:[]):row.unitIds;
 if(row.tenantId!==tenantId||typeof row.enabled!=='boolean'||row.environment!=='homologation'||
  row.automaticIssuanceAuthorized!==false||!Array.isArray(units)||units.length>1000||units.some(u=>!id(u))||
  new Set(units).size!==units.length||row.enabled!==(units.length>0)||
  row.unitId!==(units.length===1?units[0]:null))throw Error('NFCORE_UI_SCOPE_INVALID');
 return {tenantId,unitId:row.unitId as string|null,unitIds:units as string[],enabled:row.enabled,
  environment:'homologation',automaticIssuanceAuthorized:false};
}
export async function fiscalStatus(tenantId:string,signal:AbortSignal):Promise<FiscalWorkspaceStatus>{
 return fiscalStatusView(tenantId,await fiscalRequest(tenantId,'/api/fiscal-governance/status',signal));
}
export async function fiscalCommand(scope:FiscalScope,action:'query'|'catalog-proposal'|'source'|'review-proposal'|'prepare',body:unknown,signal:AbortSignal,key?:string){
 if(!id(scope.unitId))throw Error('NFCORE_UI_SCOPE_INVALID');
 const row=obj(await fiscalRequest(scope.tenantId,'/api/fiscal-governance/units/'+encodeURIComponent(scope.unitId)+'/'+action,signal,body,key));
 if(row.tenantId!==scope.tenantId||row.unitId!==scope.unitId)throw Error('NFCORE_UI_SCOPE_INVALID');
 return row.result;
}
export function recordView(raw:unknown,kind:string,externalId:string):GovernedRecord{
 const v=obj(raw);
 if(v.contract_version!=='nfcore.sales-governance/v1'||v.kind!==kind||v.external_id!==externalId||
 !id(v.external_id)||!pin(v.pin)||!Number.isSafeInteger(v.version)||Number(v.version)<1||
 !['draft','approved','rejected','revoked'].includes(String(v.state))||typeof v.expires_at!=='string'||!Number.isFinite(Date.parse(v.expires_at)))
  throw Error('NFCORE_UI_RESPONSE_INVALID');
 return v as unknown as GovernedRecord;
}
export function approvedReference(record:GovernedRecord):GovernedRef{
 if(record.state!=='approved'||Date.parse(record.expires_at)<=Date.now())throw Error('NFCORE_GOVERNED_REVIEW_UNAVAILABLE');
 return {external_id:record.external_id,version:record.version,pin:record.pin};
}
export function policyView(raw:unknown,kind:string):GovernedPolicy{
 const v=obj(raw);
 if(v.contract_version!=='nfcore.sales-governance/v1'||v.kind!=='policy'||v.document_kind!==kind||
  !pin(v.policy_sha256)||!Number.isSafeInteger(v.version)||Number(v.version)<1||typeof v.policy_id!=='string')
  throw Error('NFCORE_UI_RESPONSE_INVALID');
 return v as unknown as GovernedPolicy;
}
export function sourceView(raw:unknown,scope:FiscalScope,domain:string):FiscalReviewSource{
 const v=obj(raw),s=obj(v.snapshot);
 if(s.tenantId!==scope.tenantId||s.unitId!==scope.unitId||s.domain!==domain||!pin(s.id)||!pin(s.sourceFingerprint)||
  !(s.amountMinor===null||amount(s.amountMinor))||s.automaticIssuanceAuthorized!==false||s.externalFiscalDocumentId!==null||
  !Array.isArray(s.eligibleKinds)||s.eligibleKinds.some(k=>!['nfe','nfce','nfse'].includes(String(k)))||
  !['CLASSIFICATION_REQUIRED','MANUAL_REVIEW','SERVICE_CONTRACT_REQUIRED','AMOUNT_REVIEW','SOURCE_REVIEW'].includes(String(s.state))||
  !['PSP_VERIFIED','OPERATOR_RECORDED','DEPOSIT_ONLY','UNVERIFIED'].includes(String(s.settlement))||
  typeof s.occurredAt!=='string'||!Number.isFinite(Date.parse(s.occurredAt)))
  throw Error('NFCORE_UI_SCOPE_INVALID');
 if(v.facts!==null){
  const f=obj(v.facts);
  if(!Array.isArray(f.lines)||f.lines.length<1||f.lines.length>500||!amount(f.discountMinor)||!amount(f.freightMinor)||
   f.lines.some(rawLine=>{const l=obj(rawLine);return typeof l.sourceItemId!=='string'||!amount(l.quantity)||Number(l.quantity)<1||!amount(l.unitPriceMinor)||!amount(l.totalMinor);}))
   throw Error('NFCORE_UI_RESPONSE_INVALID');
 }
 if(v.serviceId!==null&&typeof v.serviceId!=='string')throw Error('NFCORE_UI_RESPONSE_INVALID');
 return v as unknown as FiscalReviewSource;
}
export function preparationView(raw:unknown,source:FiscalReviewSource):PreparationView{
 const v=obj(raw);
 if(v.sourceSnapshotId!==source.snapshot.id||v.sourceFingerprint!==source.snapshot.sourceFingerprint||
  !['SENDING','UNCONFIRMED','PREPARED','REVIEW_REQUIRED','SOURCE_CHANGED_REVIEW'].includes(String(v.phase))||
  !['nfe','nfce'].includes(String(v.documentKind))||v.automaticIssuanceAuthorized!==false||v.transmitted!==false||
  !(v.preparedDocumentId===null||typeof v.preparedDocumentId==='string'&&/^native-sale-[a-f0-9]{40}$/.test(v.preparedDocumentId))||
  !(v.status===null||typeof v.status==='string')||
  v.phase==='PREPARED'&&(v.preparedDocumentId===null||v.status!=='ready_to_transmit'))throw Error('NFCORE_UI_RESPONSE_INVALID');
 return v as unknown as PreparationView;
}
export function fiscalMessage(error:unknown):string{
 const code=error instanceof Error?error.message:'';
 if(code==='NFCORE_UI_ACCESS_DENIED'||code==='NFCORE_AUTHORITY_DENIED'||code==='NFCORE_WORKSPACE_BINDING_CHANGED')return 'Acesso fiscal não autorizado ou alterado para esta empresa ou unidade. Atualize a disponibilidade.';
 if(code==='NFCORE_GOVERNED_REVIEW_UNAVAILABLE'||code==='NFCORE_REVIEW_LINK_REQUIRED')return 'A revisão atual precisa estar aprovada no NFCore e vinculada à proposta desta operação.';
 if(code==='NFCORE_GOVERNED_POLICY_CHANGED')return 'A política mudou. Consulte novamente a política e as referências antes de enviar.';
 if(code==='NFCORE_SOURCE_CHANGED'||code==='NFCORE_SALE_REVIEW_BINDING_INVALID')return 'A origem comercial mudou. A revisão anterior não pode ser usada.';
 if(code==='NFCORE_REMOTE_CONFLICT'||code==='NFCORE_REVIEW_LINK_CONFLICT'||code==='NFCORE_SALE_PREPARATION_CONFLICT')return 'Há uma revisão ou solicitação concorrente. Consulte a versão atual antes de continuar.';
 if(code==='NFCORE_SERVICE_PREPARATION_UNSUPPORTED')return 'Serviço: somente classificação fiscal nesta etapa; preparação e emissão NFS-e não estão habilitadas.';
 if(code==='NFCORE_SALE_PREPARATION_SOURCE_DENIED')return 'Esta origem ainda não cumpre os requisitos da preparação fiscal.';
 if(code==='NFCORE_UI_SCOPE_INVALID'||code==='NFCORE_UI_RESPONSE_INVALID')return 'Não foi possível validar o escopo ou a resposta. Os dados foram bloqueados.';
 if(code==='NFCORE_SALE_AMOUNT_INVALID'||code==='NFCORE_SALE_LINE_REVIEW_INVALID')return 'Confira as alocações de desconto e frete: o total comercial deve ser preservado.';
 return 'Operação fiscal não confirmada. Consulte o cadastro ou a revisão atual no NFCore antes de propor outra versão, inclusive após mudar de aba ou unidade. Confira também os campos, a configuração e a autoridade fiscal.';
}
