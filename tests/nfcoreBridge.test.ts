import {describe,it,expect,vi,afterEach} from 'vitest';
import {NFCoreBridge,parseCapabilities,requireFiscalAction,assertFiscalJurisdiction} from '../src/fiscal/nfcoreBridge';
import {foodSource,quoteSource,multisectorSource,fiscalSourceDigest} from '../src/fiscal/nfcoreSource';
import {NFCoreReadinessService,requireCandidate,validateSourceSelector,type FiscalSourceJournal,type FiscalSourceSelector} from '../src/fiscal/nfcoreJournal';
import type {SalesFiscalHandoff} from '../src/fiscal/model';
import type {MultisectorFiscalIntent} from '../src/fiscal/multisectorIntents';
import type {Payment} from '../src/payments/model';
import schema from './fixtures/nfcore-v1/fm-fiscal.schema.json';
import openapi from './fixtures/nfcore-v1/openapi.json';
import manifest from './fixtures/nfcore-v1/manifest.json';
import {nfcoreFixture,capabilityReply,preparedReply,fiscalFood,fiscalAt,fiscalJurisdiction} from './nfcoreBridgeSupport';

const scope={tenantId:'tenant-fixture',unitId:'main'},j=fiscalJurisdiction;
const options=(origin:string)=>({origin,scope,credentialId:'fixture-workload',secret:'s'.repeat(40)});
const capabilities={contract_version:'1.0.0',readiness:'HOMOLOGATION_READY',capability_version:'fixture-1',capabilities:['nfce','issue','query','reconcile'],correlation_id:'corr'};
const sourceSelector:FiscalSourceSelector={...scope,domain:'FOOD_ORDER',recordId:'pay-food-order-fixture'};
afterEach(()=>vi.unstubAllEnvs());
describe('NFCore exact S2S bridge transport',()=>{
 it('transmits only scoped workload headers, exact capability body and never promotes readiness into issuance',async()=>{
  const fixture=await nfcoreFixture();
  try{
   const bridge=new NFCoreBridge(options(fixture.origin));
   const cap=await bridge.capabilities(scope,j);
   expect(cap).toMatchObject({readiness:'HOMOLOGATION_READY',capabilityVersion:'fixture-1'});
   expect(fixture.calls).toHaveLength(1);
   const call=fixture.calls[0];
   expect(call.path).toBe('/v1/capabilities/query');expect(call.method).toBe('POST');
   expect(call.headers).toMatchObject({'authorization':'Bearer '+'s'.repeat(40),'x-fm-workload-credential-id':'fixture-workload','x-fm-host-namespace':'fm.vendedor-ia','x-fm-tenant-id':scope.tenantId,'x-fm-unit-id':scope.unitId,'x-fm-environment':'homologation','x-correlation-id':cap.correlationId});
   expect(call.headers['idempotency-key']).toBeUndefined();
   expect(call.body).toEqual({document_kind:'nfce',state_code:'SP',municipality_ibge_code:'3509205'});
   await expect(bridge.prepared(scope,j,'fixture-doc','fixture-key','issue')).rejects.toMatchObject({code:'NFCORE_MUTATION_DISABLED'});
   await expect(bridge.capabilities({...scope,unitId:'other'},j)).rejects.toMatchObject({code:'NFCORE_SCOPE_DENIED'});
   await expect(bridge.capabilities({...scope,tenantId:'other'},j)).rejects.toMatchObject({code:'NFCORE_SCOPE_DENIED'});
   expect(fixture.calls).toHaveLength(1);
  }finally{await fixture.close();}
 });
 it('exercises prepared runtime issuance and reconciliation only against explicit loopback test transport',async()=>{
  const fixture=await nfcoreFixture(c=>c.path==='/v1/capabilities/query'?capabilityReply(c):preparedReply(c,c.path==='/v1/issuances'?'transmitting':'authorized'));
  try{
   const bridge=new NFCoreBridge({...options(fixture.origin),syntheticMutationTest:true});
   const issued=await bridge.prepared(scope,j,'fixture-doc','fixture-issue-key','issue');
   expect(issued).toMatchObject({documentId:'fixture-doc',status:'transmitting',recoveryRequired:true,resultReference:null});
   const reconciled=await bridge.prepared(scope,j,'fixture-doc','fixture-reconcile-key','reconcile');
   expect(reconciled).toMatchObject({documentId:'fixture-doc',status:'authorized',recoveryRequired:false,resultReference:'synthetic-protocol-reference'});
   expect(fixture.calls.map(c=>c.path)).toEqual(['/v1/capabilities/query','/v1/issuances','/v1/capabilities/query','/v1/reconciliations']);
   expect(fixture.calls[1].body).toEqual({document_id:'fixture-doc'});
   expect(fixture.calls[1].headers['idempotency-key']).toBe('fixture-issue-key');
   expect(fixture.calls[3].headers['idempotency-key']).toBe('fixture-reconcile-key');
  }finally{await fixture.close();}
 });
 it('queries an access key only after an exact capability, refusing cross-reference responses',async()=>{
  let mismatch=false;const key='1'.repeat(44);
  const fixture=await nfcoreFixture(c=>c.path==='/v1/capabilities/query'?capabilityReply(c):{status:200,body:{access_key:mismatch?'2'.repeat(44):key,status:'authorized',provider_request_id:'request-fixture',protocol_reference:'protocol-fixture'}});
  try{
   const bridge=new NFCoreBridge(options(fixture.origin));
   expect(await bridge.query(scope,j,key)).toMatchObject({accessKey:key,status:'authorized',protocolReference:'protocol-fixture'});
   expect(fixture.calls[1].body).toEqual({access_key:key});
   mismatch=true;
   await expect(bridge.query(scope,j,key)).rejects.toMatchObject({code:'NFCORE_RESPONSE_INVALID'});
   await expect(bridge.query(scope,j,'not-a-key')).rejects.toMatchObject({code:'NFCORE_QUERY_REFERENCE_INVALID'});
  }finally{await fixture.close();}
 });
 it.each([401,403,409,429,503])('fails closed on remote HTTP %s without returning provider diagnostics',async(status)=>{
  const fixture=await nfcoreFixture(()=>({status,body:{message:'fixture-internal-diagnostic'}}));
  try{
   const expected=status===401||status===403?'NFCORE_AUTHORITY_DENIED':status===409?'NFCORE_REMOTE_CONFLICT':status===429?'NFCORE_RATE_LIMITED':'NFCORE_REMOTE_UNCONFIRMED';
   await expect(new NFCoreBridge(options(fixture.origin)).capabilities(scope,j)).rejects.toMatchObject({code:expected,message:'NFCore operation blocked or not confirmed.'});
  }finally{await fixture.close();}
 });
 it('rejects redirect, correlation mismatch, invalid JSON, oversized payload and disconnected transport',async()=>{
  const cases=[
   {reply:{status:302,location:'https://fiscal.invalid/',body:{}},code:'NFCORE_REMOTE_UNCONFIRMED'},
   {reply:{status:200,correlation:'wrong',body:{}},code:'NFCORE_CORRELATION_MISMATCH'},
   {reply:{status:200,raw:'not-json'},code:'NFCORE_RESPONSE_INVALID'},
   {reply:{status:200,raw:'"'+('x'.repeat(70000))+'"'},code:'NFCORE_RESPONSE_TOO_LARGE'},
   {reply:{status:200,disconnect:true},code:'NFCORE_REMOTE_UNCONFIRMED'},
  ];
  for(const item of cases){
   const fixture=await nfcoreFixture(()=>item.reply);
   try{await expect(new NFCoreBridge(options(fixture.origin)).capabilities(scope,j)).rejects.toMatchObject({code:item.code});}
   finally{await fixture.close();}
  }
 });
 it('rejects an invalid prepared acknowledgement and never retries the request',async()=>{
  const fixture=await nfcoreFixture(c=>c.path==='/v1/capabilities/query'?capabilityReply(c):{status:202,body:{document_id:'other-doc',status:'authorized',replay:false,recovery_required:false,result_reference:'fixture'}});
  try{
   await expect(new NFCoreBridge({...options(fixture.origin),syntheticMutationTest:true}).prepared(scope,j,'fixture-doc','fixture-key','issue')).rejects.toMatchObject({code:'NFCORE_RESPONSE_INVALID'});
   expect(fixture.calls.filter(c=>c.path==='/v1/issuances')).toHaveLength(1);
  }finally{await fixture.close();}
 });
 it('does not allow production or uncontrolled origins, credentials or mutation test mode',()=>{
  for(const origin of ['http://example.test','https://user:pass@example.test','https://example.test/path','https://example.test/?a=1','https://example.test/#x','https://fiscal.invalid','not-url'])
   expect(()=>new NFCoreBridge(options(origin))).toThrow();
  expect(()=>new NFCoreBridge({...options('https://example.test'),syntheticMutationTest:true})).toThrow();
  expect(()=>new NFCoreBridge({...options('https://example.test'),secret:'short'})).toThrow();
  expect(()=>new NFCoreBridge({...options('https://example.test'),timeoutMs:0})).toThrow();
  vi.stubEnv('NODE_ENV','production');
  expect(()=>new NFCoreBridge(options('http://127.0.0.1:1234'))).toThrow();
 });
 it('requires complete jurisdiction and capability shapes, including exact action and environment',()=>{
  for(const v of [{...j,stateCode:'XX'},{...j,documentKind:'unknown'},{...j,municipalityIbgeCode:'123'},{documentKind:'nfse',stateCode:'SP'}])
   expect(()=>assertFiscalJurisdiction(v as typeof j)).toThrow();
  const valid=parseCapabilities(capabilities,'corr');requireFiscalAction(valid,'nfce','issue');
  for(const v of [{...capabilities,contract_version:'2.0.0'},{...capabilities,correlation_id:'other'},{...capabilities,capabilities:['nfce','nfce']},{...capabilities,capabilities:['unknown']},{...capabilities,extra:true},{...capabilities,readiness:'UNKNOWN'},null])
   expect(()=>parseCapabilities(v,'corr')).toThrow();
  for(const state of ['CONTRACT_ONLY','PRODUCTION_APPROVED'] as const)expect(()=>requireFiscalAction({...valid,readiness:state},'nfce','issue')).toThrow();
  expect(()=>requireFiscalAction(valid,'nfe','issue')).toThrow();
  expect(()=>requireFiscalAction({...valid,capabilities:['nfce']},'nfce','issue')).toThrow();
 });
});
describe('NFCore source facts, without fiscal classification',()=>{
 it('captures exact food totals and settlement, keeps manual or unverified cases blocked, rejects refund/foreign/amount changes',()=>{
  const {order,payment}=fiscalFood();
  const source=foodSource(order,payment);
  expect(source).toMatchObject({domain:'FOOD_ORDER',sourceId:payment.id,amountMinor:5000,state:'CLASSIFICATION_REQUIRED',settlement:'PSP_VERIFIED',automaticIssuanceAuthorized:false,externalFiscalDocumentId:null});
  expect(foodSource(order,{...payment,merchantBindingHash:undefined}).settlement).toBe('UNVERIFIED');
  const manual=foodSource(order,{...payment,verificationSource:'OPERATOR_COD',provider:'OFFLINE'});
  expect(manual.state).toBe('MANUAL_REVIEW');expect(()=>requireCandidate(manual,j)).toThrow();
  for(const p of [{...payment,status:'REFUNDED' as const},{...payment,tenantId:'other'},{...payment,amountMinor:1},{...payment,confirmedAt:undefined}])
   expect(()=>foodSource(order,p)).toThrow();
  expect(()=>foodSource({...order,subtotalMinor:10},payment)).toThrow();
  expect(()=>foodSource({...order,lines:[]},payment)).toThrow();
  expect(fiscalSourceDigest({a:1,b:2})).toBe(fiscalSourceDigest({b:2,a:1}));
 });
 it('does not infer quote settlement or accept legacy/service handoffs',()=>{
  const h:SalesFiscalHandoff={...scope,id:'handoff',hostNamespace:'fm.vendedor-ia',packId:'sales',operationKind:'sale',allowedUseCaseIds:['nfce-sale','nfe-sale'],allowedDocumentKinds:['nfce','nfe'],state:'PENDING_FISCAL_CLASSIFICATION',paymentId:'pay',quoteId:'quote',customerId:'customer',amountMinor:5000,currency:'BRL',paymentConfirmedAt:fiscalAt,
   items:[{itemType:'PRODUCT',productId:'product',description:'Produto',quantity:2,unitPriceMinor:2500,totalMinor:5000}],idempotencyKey:'fixture',documentSelectionRequired:true,fiscalRecipientDataRequired:true,fiscalScopeBindingRequired:true,readinessRequiredBeforeIssuance:true,capabilitiesPath:'/v1/capabilities/query',issuancePath:'/v1/issuances',createdAt:fiscalAt,updatedAt:fiscalAt};
  const p:Payment={...scope,id:'pay',quoteId:'quote',customerId:'customer',provider:'ASAAS',providerPaymentId:'fixture',method:'PIX',status:'CONFIRMED',amountMinor:5000,currency:'BRL',idempotencyKey:'fixture',confirmedAt:fiscalAt,createdAt:fiscalAt,updatedAt:fiscalAt,verificationSource:'PSP_GET',verifiedAt:fiscalAt,merchantBindingHash:'a'.repeat(64)};
  expect(quoteSource(h).state).toBe('SOURCE_REVIEW');
  expect(quoteSource(h,p).state).toBe('CLASSIFICATION_REQUIRED');
  expect(quoteSource({...h,state:'BLOCKED_UNSUPPORTED_SALE_CONTENT'},p).state).toBe('SOURCE_REVIEW');
  expect(()=>quoteSource({...h,unitId:undefined},p)).toThrow();
  expect(()=>quoteSource(h,{...p,status:'REFUNDED'})).toThrow();
 });
 it('keeps service deposits and unpriced service explicitly out of issuance, distinguishes manual retail',()=>{
  const i:MultisectorFiscalIntent={...scope,id:'intent',sourceDomain:'SERVICE_BOOKING',sourceId:'booking',sourceVersion:1,sourceFingerprint:'a'.repeat(64),customerId:'customer',currency:'BRL',grossAmountMinor:8000,settlementEvidence:'DEPOSIT_ONLY',paymentCoverage:'PARTIAL_DEPOSIT',eligibleDocumentKinds:['nfse'],classificationState:'BLOCKED_SERVICE_NFSE_CONTRACT',fiscalScopeBindingRequired:true,nfcoreCapabilityCheckRequired:true,automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,sourceEventAt:fiscalAt};
  expect(multisectorSource(i).state).toBe('SERVICE_CONTRACT_REQUIRED');
  expect(multisectorSource({...i,grossAmountMinor:null,classificationState:'BLOCKED_AMOUNT_INTEGRITY'}).state).toBe('AMOUNT_REVIEW');
  const retail:MultisectorFiscalIntent={...i,sourceDomain:'RETAIL',eligibleDocumentKinds:['nfce','nfe'],settlementEvidence:'PSP_VERIFIED',paymentCoverage:'FULL_VALUE',classificationState:'PENDING_FISCAL_CLASSIFICATION'};
  expect(multisectorSource(retail).state).toBe('CLASSIFICATION_REQUIRED');
  expect(multisectorSource({...retail,settlementEvidence:'OPERATOR_RECORDED',classificationState:'BLOCKED_MANUAL_SETTLEMENT_REVIEW'}).state).toBe('MANUAL_REVIEW');
  expect(()=>requireCandidate(multisectorSource(i),{documentKind:'nfse',stateCode:'SP',municipalityIbgeCode:'3509205'})).toThrow();
  expect(()=>validateSourceSelector({...sourceSelector,recordId:'../foreign'})).toThrow();
 });
 it('persists a readiness observation through a scoped port, never an issuance grant',async()=>{
  const {order,payment}=fiscalFood();const snapshot=foodSource(order,payment);
  const journal:FiscalSourceJournal={capture:vi.fn(async()=>snapshot),observe:vi.fn(async(_s,expected,jurisdiction,receipt)=>({id:'fixture-observation',...scope,sourceSnapshotId:expected.id,sourceFingerprint:expected.sourceFingerprint,environment:'homologation' as const,jurisdiction,receipt,observedAt:fiscalAt,automaticIssuanceAuthorized:false as const,externalFiscalDocumentId:null}))};
  const fixture=await nfcoreFixture();
  try{
   const service=new NFCoreReadinessService(journal,new NFCoreBridge(options(fixture.origin)));
   expect(await service.inspect(sourceSelector,j)).toMatchObject({automaticIssuanceAuthorized:false,externalFiscalDocumentId:null,receipt:{readiness:'HOMOLOGATION_READY'}});
   expect(journal.observe).toHaveBeenCalledTimes(1);
   await expect(service.inspect({...sourceSelector,tenantId:'other'},j)).rejects.toMatchObject({code:'NFCORE_SCOPE_DENIED'});
   expect(fixture.calls).toHaveLength(1);
  }finally{await fixture.close();}
 });
});

describe('Pinned NFCore contract artifact compatibility',()=>{
 it('pins the public schema separately from the prepared runtime shape',()=>{
  expect(openapi.info.version).toBe('1.1.0');
  expect(manifest.contract_version).toBe('1.1.0');
  expect(schema.$defs.CapabilityResponse.properties.contract_version.const).toBe('1.0.0');
  expect(schema.$defs.IssuanceRequest.required).toEqual(['contract_version','operation','document']);
  expect(schema.$defs.QueryRequest.required).toEqual(['access_key']);
  expect(openapi.paths['/v1/issuances'].post.responses['202']).toBeDefined();
  expect(openapi.paths['/v1/reconciliations'].post.responses['200']).toBeDefined();
  expect(openapi.components.securitySchemes.FMWorkloadCredentialId.name).toBe('X-FM-Workload-Credential-Id');
 });
});
