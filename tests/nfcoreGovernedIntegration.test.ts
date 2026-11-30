import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {NFCoreBridge} from '../src/fiscal/nfcoreBridge';
import {GOVERNANCE_CONTRACT,buildGovernedPreparation,governedRef,governedSource,type GovernedPreparationCommand} from '../src/fiscal/nfcoreGovernanceContract';
import {foodSource} from '../src/fiscal/nfcoreSource';
import {fiscalFood} from './nfcoreBridgeSupport';
import schema from './fixtures/nfcore-v1/sales-governance.schema.json';

describe('governed NFCore source contract',()=>{
 it('uses the exact pinned NFCore schema and binds commercial amounts and review',()=>{
  const {order,payment}=fiscalFood(),source=foodSource(order,payment);
  const facts={method:'PIX',lines:order.lines.map(l=>({sourceItemId:l.catalogItemId,quantity:l.quantity,unitPriceMinor:l.unitPriceMinor,totalMinor:l.totalMinor})),discountMinor:0,freightMinor:0};
  const selection={sourceSnapshotId:source.id,sourceFingerprint:source.sourceFingerprint,documentKind:'nfce',approvedReview:{external_id:source.id,version:2,pin:'a'.repeat(64)}};
  const c=buildGovernedPreparation(source,facts,selection);
  expect(c.request.contract_version).toBe(GOVERNANCE_CONTRACT);
  expect(Object.keys(c.request).sort()).toEqual([...schema.$defs.preparation.required].sort());
  expect(c.request.source.amount_minor).toBe(5000);
  expect(()=>buildGovernedPreparation(source,{...facts,method:'CASH'},selection)).toThrow();
  expect(()=>buildGovernedPreparation(source,{...facts,discountMinor:1},selection)).toThrow();
  expect(()=>buildGovernedPreparation(source,facts,{...selection,sourceFingerprint:'c'.repeat(64)})).toThrow();
  expect(()=>buildGovernedPreparation(source,facts,{...selection,approvedReview:{...selection.approvedReview,external_id:'c'.repeat(64)}})).toThrow();
 });
});

const fixturePath=process.env.NFCORE_GOVERNED_FIXTURE_FILE;
describe.skipIf(!fixturePath)('AtendeVendeIA actual transport against real NFCore loopback runtime',()=>{
 it('queries approved NFCore records, prepares once, replays and rejects invalid authority',async()=>{
  const fixture=JSON.parse(readFileSync(fixturePath!,'utf8'));
  expect(fixture.synthetic).toBe(true);
  expect(new URL(fixture.base_url).hostname).toBe('127.0.0.1');
  expect(new URL(fixture.base_url).protocol).toBe('http:');
  const source=governedSource(fixture.request.source),review=governedRef(fixture.request.review);
  const scope={tenantId:source.tenant_id,unitId:source.unit_id};
  const opts={origin:fixture.base_url,scope,credentialId:fixture.headers['X-FM-Workload-Credential-Id'],secret:fixture.headers.Authorization.slice(7)};
  const bridge=new NFCoreBridge({...opts,governedSalesEnabled:true});
  const c:GovernedPreparationCommand={documentKind:'nfce',request:{contract_version:GOVERNANCE_CONTRACT,source,review}};
  for(const kind of ['recipient','product','service'] as const){
   const ref=governedRef(fixture[kind]);
   const rec=await bridge.governedRecord(scope,kind,ref.external_id);
   expect(rec).toMatchObject({...ref,state:'approved'});
  }
  const first=await bridge.prepareGovernedSale(scope,c,randomUUID());
  expect(first).toMatchObject({review,source,documentKind:'nfce',status:'ready_to_transmit',replay:false,transmitted:false,environment:'homologation'});
  const replay=await bridge.prepareGovernedSale(scope,c,randomUUID());
  expect(replay).toMatchObject({...first,correlationId:expect.any(String),replay:true});
  await expect(bridge.prepareGovernedSale(scope,{...c,request:{...c.request,source:{...source,fingerprint:'c'.repeat(64)}}},randomUUID())).rejects.toMatchObject({code:'NFCORE_REMOTE_CONFLICT'});
  await expect(bridge.prepareGovernedSale(scope,{...c,request:{...c.request,review:{...review,pin:'0'.repeat(64)}}},randomUUID())).rejects.toMatchObject({code:'NFCORE_GOVERNED_REVIEW_UNAVAILABLE'});
  await expect(bridge.prepareGovernedSale({...scope,unitId:'foreign'},c,randomUUID())).rejects.toMatchObject({code:'NFCORE_SCOPE_DENIED'});
  await expect(bridge.prepared(scope,{documentKind:'nfce',stateCode:'MG'},first.preparedDocumentId,randomUUID(),'issue')).rejects.toMatchObject({code:'NFCORE_MUTATION_DISABLED'});
  const disabled=new NFCoreBridge(opts);
  await expect(disabled.prepareGovernedSale(scope,c,randomUUID())).rejects.toMatchObject({code:'NFCORE_GOVERNED_SALES_DISABLED'});
  const proposal=await bridge.proposeGovernedRecord(scope,{contract_version:GOVERNANCE_CONTRACT,kind:'product',external_id:'consumer-e2e-'+randomUUID(),expected_version:0,action:'propose',data:{product_id:'p1',profile_version:1},evidence:null,expires_at:new Date(Date.now()+3600000).toISOString()},randomUUID());
  expect(proposal.state).toBe('draft');
 },30000);
});
