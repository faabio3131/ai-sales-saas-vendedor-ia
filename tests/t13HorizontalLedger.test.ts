import {describe,it,expect,vi} from 'vitest';
import {projectHorizontal,reconstructFoodFacts,sectorLedgerFact} from '../src/finance/horizontalLedger';
import {reconcileInventory,type InventorySource} from '../src/finance/reconciliationInventory';
import {reconstructSectorEvidence} from '../src/finance/sectorEvidence';
import {resolveWindow} from '../src/finance/calendar';
import {askHorizontal} from '../src/finance/horizontalService';
import {parseHorizontalReport,parseHorizontalAnswer,type FinanceProfile} from '../src/ui/financeWorkspace';
import {providerIdentityKey} from '../src/payments/providerIdentity';
import {scope,at,food,reserved,pending,confirmed,event,history,retailPsp,booking} from './t13FinanceIntegritySupport';
import type {HorizontalDomain} from '../src/finance/horizontalModel';
const q=food(),p1=reserved(q),p2=pending(p1),p3=confirmed(p2);
const sources={orders:[{...q,paymentState:'CONFIRMED' as const,updatedAt:at(3)}],payments:[p3],events:[event(p1,'PAYMENT_INTENT_RESERVED'),event(p2,'PAYMENT_AWAITING_VERIFICATION'),event(p3,'PAYMENT_CONFIRMED')]};
const profile:FinanceProfile={...scope,version:1,vertical:'FOOD_SERVICE',mode:'NATIVE_OPERATIONS',timezone:'America/Sao_Paulo'};
const window=resolveWindow({period:'day',timezone:profile.timezone,weekStartsOn:1,now:new Date(at(10))});
const owner=(domain:HorizontalDomain,sourceId:string,unitId:string|null=scope.unitId)=>({tenantId:scope.tenantId,unitId,domain,sourceId});
const foodSource:InventorySource={owner:owner('ORDER_PAYMENT',p3.id),status:'CONFIRMED',version:3,provider:p3.provider,providerPaymentId:p3.providerPaymentId};
const inv=(rows:InventorySource[])=>reconcileInventory(scope.tenantId,rows,[]);
const seed=()=>{const {facts,reference}=reconstructFoodFacts(scope,sources,window);return {scope,window,profileVersion:1,vertical:profile.vertical,mode:profile.mode,
 enabled:['ORDER_PAYMENT','QUOTE_PAYMENT'] as HorizontalDomain[],inventory:inv([foodSource]),facts,review:[] as HorizontalDomain[],foodReference:reference};};
describe('FH-03 deterministic horizontal ledger',()=>{
 it('matches food reference exactly, leaves unenabled sources unavailable, and preserves manual/PSP separation',()=>{
  const r=projectHorizontal(seed());
  expect(r).toMatchObject({authority:'PARALLEL_INTERNAL_NOT_CUTOVER',foodParity:'MATCH',totals:{pspReceiptsMinor:5000,manualReceiptsMinor:0,refundsMinor:0,netReceiptsMinor:5000},processingFeesMinor:null});
  expect(r.domains.find(d=>d.domain==='BOOKING_DEPOSIT')).toMatchObject({status:'NOT_ENABLED',amounts:null});
  expect(parseHorizontalReport(r,profile,'day')).toEqual(r);
 });
 it('does not attribute old records and rejects global identity collisions, missing facts and parity differences',()=>{
  const s=seed(),legacy={...foodSource,owner:owner('QUOTE_PAYMENT','legacy',null),providerPaymentId:'legacy-ref'};
  expect(projectHorizontal({...s,inventory:inv([foodSource,legacy])}).legacyPaymentsExcluded).toBe(1);
  const collision={...legacy,providerPaymentId:foodSource.providerPaymentId};
  expect(projectHorizontal({...s,inventory:inv([foodSource,collision])})).toMatchObject({totals:null,foodParity:'REVIEW_REQUIRED'});
  expect(projectHorizontal({...s,facts:[]})).toMatchObject({totals:null,foodParity:'REVIEW_REQUIRED'});
  expect(projectHorizontal({...s,foodReference:{...s.foodReference,metrics:{...s.foodReference.metrics,netReceiptsMinor:99}}})).toMatchObject({totals:null,foodParity:'REVIEW_REQUIRED'});
  expect(()=>projectHorizontal({...s,facts:[...s.facts,...s.facts]})).toThrow();
 });
 it('records exact signed parity differences, refuses a foreign or differently dated comparison',()=>{
  const s=seed(),reference=s.foodReference;
  const r=projectHorizontal({...s,foodReference:{...reference,metrics:{...reference.metrics,confirmedReceiptsMinor:5100,netReceiptsMinor:5100}}});
  expect(r).toMatchObject({totals:null,foodParity:'REVIEW_REQUIRED',foodParityDetail:{reason:'AMOUNTS_MISMATCH',differenceMinor:{confirmedReceiptsMinor:-100,refundsMinor:0,netReceiptsMinor:-100}}});
  expect(parseHorizontalReport(r,profile,'day')).toEqual(r);
  expect(projectHorizontal({...s,foodReference:{...reference,tenantId:'foreign'}})).toMatchObject({totals:null,foodParityDetail:{reason:'REFERENCE_SCOPE_OR_WINDOW_MISMATCH',differenceMinor:null}});
  expect(projectHorizontal({...s,foodReference:{...reference,window:{...window,asOf:at(9)}}})).toMatchObject({totals:null,foodParityDetail:{reason:'REFERENCE_SCOPE_OR_WINDOW_MISMATCH'}});
  expect(projectHorizontal({...s,foodReference:undefined})).toMatchObject({totals:null,foodParityDetail:{reason:'REFERENCE_UNAVAILABLE'}});
  expect(()=>parseHorizontalReport({...r,foodParityDetail:{reason:'MATCH',differenceMinor:{confirmedReceiptsMinor:0,refundsMinor:0,netReceiptsMinor:0}}},profile,'day')).toThrow();
 });
 it('uses actual observation dates; later refunds do not rewrite earlier periods or count service price',()=>{
  const r=history(retailPsp()),b=history(booking()),raw=reconstructSectorEvidence(scope,[r],[b],[]);
  const facts=raw.facts.map(f=>sectorLedgerFact(scope,f,f.source==='RETAIL'?r.current.confirmedAt!:b.current.createdAt));
  const rows:InventorySource[]=[
   {owner:owner('RETAIL',r.current.id),status:'REFUNDED',version:r.current.version,provider:'ASAAS',providerPaymentId:'retail-psp'},
   {owner:owner('BOOKING_DEPOSIT',b.current.id),status:'CONFIRMED',version:b.current.version,provider:'ASAAS',providerPaymentId:'booking-psp'}];
  const x={...seed(),enabled:['RETAIL','BOOKING_DEPOSIT'] as HorizontalDomain[],inventory:inv(rows),facts,foodReference:undefined};
  expect(projectHorizontal(x).totals).toEqual({pspReceiptsMinor:6000,manualReceiptsMinor:0,refundsMinor:5000,netReceiptsMinor:1000});
  expect(projectHorizontal({...x,window:{...window,asOf:at(5)}}).totals).toMatchObject({pspReceiptsMinor:6000,refundsMinor:0,netReceiptsMinor:6000});
  expect(projectHorizontal({...x,window:{...window,startInclusive:at(5)}}).totals).toMatchObject({pspReceiptsMinor:0,refundsMinor:5000,netReceiptsMinor:-5000});
  expect(projectHorizontal({...x,review:['RETAIL']})).toMatchObject({totals:null});
 });
 it('rejects tampered amounts and foreign scope before rendering',()=>{
  const r=projectHorizontal(seed());
  expect(()=>parseHorizontalReport({...r,tenantId:'foreign'},profile,'day')).toThrow();
  expect(()=>parseHorizontalReport({...r,totals:{...r.totals,netReceiptsMinor:42}},profile,'day')).toThrow();
  expect(()=>parseHorizontalReport({...r,processingFeesMinor:0},profile,'day')).toThrow();
  expect(()=>parseHorizontalReport({...r,domains:[r.domains[0],r.domains[0],...r.domains.slice(2)]},profile,'day')).toThrow();
  expect(()=>parseHorizontalReport({...r,domains:r.domains.map(d=>d.domain==='ORDER_PAYMENT'?{...d,status:'REVIEW_REQUIRED',amounts:null,eventCount:null}:d),foodParity:'REVIEW_REQUIRED'},profile,'day')).toThrow();
 });
 it('answers only allowed metrics, no external AI, and never invents fees or profit',async()=>{
  const r=projectHorizontal(seed()),svc={report:vi.fn(async()=>r)},ctx={tenantId:scope.tenantId,userId:'owner',role:'OWNER',requestId:'test'};
  const answer=await askHorizontal(svc,ctx,scope.unitId,{question:'Quanto recebi via PSP?'});
  expect(answer).toMatchObject({metric:'pspReceipts',valueMinor:5000});
  expect(parseHorizontalAnswer(answer,profile,answer.question)).toEqual(answer);
  expect(()=>parseHorizontalAnswer({...answer,valueMinor:999},profile,answer.question)).toThrow();
  expect(await askHorizontal(svc,ctx,scope.unitId,{question:'Qual a taxa bancária?'})).toMatchObject({valueMinor:null});
  await expect(askHorizontal(svc,ctx,scope.unitId,{question:'Qual foi o lucro?'})).rejects.toMatchObject({code:'FINANCE_METRIC_NOT_AVAILABLE'});
  await expect(askHorizontal(svc,{...ctx,role:'STAFF'},scope.unitId,{question:'Quanto recebi?'})).rejects.toMatchObject({code:'FINANCE_ADMIN_ACCESS_DENIED'});
  expect(svc.report).toHaveBeenCalledTimes(2);
 });
 it('ties each PSP fact to the inventory identity and rejects mismatches',()=>{
  const s=seed(),wrong=providerIdentityKey(scope.tenantId,'ASAAS','wrong');
  expect(projectHorizontal({...s,facts:s.facts.map(f=>({...f,providerIdentity:wrong}))})).toMatchObject({totals:null,foodParity:'REVIEW_REQUIRED'});
 });
});
