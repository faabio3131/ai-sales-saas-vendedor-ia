import {describe,it,expect} from 'vitest';
import {catalogProposal,buildReviewProposal,selector} from '../src/fiscal/nfcoreWorkspace';
import {fiscalWorkspaceScope} from '../src/fiscal/nfcoreWorkspaceRuntime';
import type {FiscalReviewSource} from '../src/fiscal/nfcoreJournal';
import {governedFoodFixture} from './nfcoreGovernedJournalSupport';
import {recordView,policyView,sourceView,preparationView} from '../src/ui/fiscalWorkspaceApi';
const {snapshot}=governedFoodFixture();
const source:FiscalReviewSource={snapshot:{...snapshot,occurredAt:new Date(Date.now()-1000).toISOString()},
 facts:{method:'PIX',lines:[{sourceItemId:'item-fixture',quantity:2,unitPriceMinor:500,totalMinor:1000}],discountMinor:0,freightMinor:0},serviceId:null};
const ref={external_id:'product',version:2,pin:'a'.repeat(64)};
const scope={tenantId:snapshot.tenantId,unitId:snapshot.unitId};
const expiresAt=()=>new Date(Date.now()+3600000).toISOString();
const review=()=>({sourceSnapshotId:source.snapshot.id,sourceFingerprint:source.snapshot.sourceFingerprint,
 documentKind:'nfce',stateCode:'MG',municipalityIbgeCode:'3106200',policySha256:'b'.repeat(64),recipientRef:null,
 lineMappings:[{sourceItemId:'item-fixture',ref,discountMinor:0,freightMinor:0}],expectedVersion:0,issuedAt:new Date(Date.now()-1000).toISOString(),expiresAt:expiresAt()});
describe('governed fiscal consumer workspace',()=>{
 it('requires administrative membership and exact opted-in scope',()=>{
  const ctx={tenantId:scope.tenantId,userId:'admin',role:'OWNER',requestId:'fixture'};
  const env={NFCORE_GOVERNED_UI_ENABLED:'true',NFCORE_SALES_GOVERNANCE_ENABLED:'true',NFCORE_BRIDGE_TENANT_ID:scope.tenantId,NFCORE_BRIDGE_UNIT_ID:scope.unitId};
  expect(fiscalWorkspaceScope(ctx,{})).toBeNull();
  expect(fiscalWorkspaceScope(ctx,env)).toEqual(scope);
  expect(fiscalWorkspaceScope({...ctx,role:'ADMIN'},env)).toEqual(scope);
  expect(fiscalWorkspaceScope({...ctx,tenantId:'foreign'},env)).toBeNull();
  expect(fiscalWorkspaceScope(ctx,{...env,NFCORE_SALES_PREPARATION_ENABLED:'true'})).toBeNull();
  expect(()=>fiscalWorkspaceScope({...ctx,role:'OPERATOR'},env)).toThrow();
  expect(()=>fiscalWorkspaceScope({...ctx,userId:undefined},env)).toThrow();
  expect(()=>selector(scope,{domain:'FOOD_ORDER',recordId:'x',tenantId:'foreign'})).toThrow();
 });
 it('accepts only catalog draft proposals and strict allowlisted facts',()=>{
  const data={product_id:'p1',profile_version:1};
  const p={kind:'product',externalId:'sku-1',expectedVersion:0,expiresAt:expiresAt(),data};
  expect(catalogProposal(p)).toMatchObject({action:'propose',evidence:null,data});
  expect(()=>catalogProposal({...p,action:'approve'})).toThrow();
  expect(()=>catalogProposal({...p,data:{...data,ncm:'invented'}})).toThrow();
  expect(()=>catalogProposal({...p,kind:'review'})).toThrow();
  expect(()=>catalogProposal({...p,expectedVersion:-1})).toThrow();
  expect(()=>catalogProposal({...p,expiresAt:'2000-01-01T00:00:00.000Z'})).toThrow();
 });
 it('derives every amount from actual commercial facts and refuses changed or unverified origins',()=>{
  const v=review(),p=buildReviewProposal(source,v);
  expect(p.data).toMatchObject({document_kind:'nfce',recipient_ref:null,lines:[{ref,quantity:'2',unit_price:'5.00',discount:'0.00',freight:'0.00',other:'0.00'}],payments:[{method:'pix',amount:'10.00'}]});
  expect(p.action).toBe('propose');expect(p.data.issued_at).toBe(v.issuedAt);
  expect(()=>buildReviewProposal(source,{...v,issuedAt:new Date(Date.now()+3600000).toISOString()})).toThrow();
  expect(()=>buildReviewProposal(source,{...v,sourceFingerprint:'0'.repeat(64)})).toThrow();
  expect(()=>buildReviewProposal(source,{...v,lineMappings:[{...v.lineMappings[0],discountMinor:1}]})).toThrow();
  expect(()=>buildReviewProposal(source,{...v,documentKind:'nfe'})).toThrow();
  expect(()=>buildReviewProposal(source,{...v,amountMinor:1})).toThrow();
  expect(()=>buildReviewProposal({...source,facts:{...source.facts!,method:'CASH'}},v)).toThrow();
  expect(()=>buildReviewProposal({...source,snapshot:{...source.snapshot,settlement:'OPERATOR_RECORDED'}},v)).toThrow();
 });
 it('classifies completed services with verified price without declaring deposit as settlement',()=>{
  const s:FiscalReviewSource={snapshot:{...source.snapshot,domain:'SERVICE_BOOKING',eligibleKinds:['nfse'],state:'SERVICE_CONTRACT_REQUIRED',settlement:'DEPOSIT_ONLY'},facts:null,serviceId:'service-item'};
  const v={...review(),documentKind:'nfse',recipientRef:{...ref,external_id:'recipient'},lineMappings:[{sourceItemId:'service-item',ref:{...ref,external_id:'service'}}]};
  expect(buildReviewProposal(s,v).data).toMatchObject({document_kind:'nfse',payments:[],change_amount:'0.00',lines:[{gross_amount:'10.00',ref:{external_id:'service'}}]});
  expect(()=>buildReviewProposal({...s,snapshot:{...s.snapshot,amountMinor:null}},v)).toThrow();
  expect(()=>buildReviewProposal(s,{...v,lineMappings:[{...v.lineMappings[0],gross_amount:'0.01'}]})).toThrow();
 });
 it('blocks UI response scope and fabricated preparation statuses',()=>{
  expect(sourceView(source,scope,'FOOD_ORDER')).toEqual(source);
  expect(()=>sourceView(source,{...scope,unitId:'foreign'},'FOOD_ORDER')).toThrow();
  expect(()=>recordView({kind:'review',external_id:source.snapshot.id},'review',source.snapshot.id)).toThrow();
  expect(()=>policyView({kind:'policy',document_kind:'nfce'},'nfce')).toThrow();
  expect(()=>preparationView({phase:'PREPARED',sourceSnapshotId:source.snapshot.id,sourceFingerprint:source.snapshot.sourceFingerprint,documentKind:'nfce',status:'authorized',preparedDocumentId:'native-sale-'+'a'.repeat(40),automaticIssuanceAuthorized:false,transmitted:false},source)).toThrow();
 });
});
