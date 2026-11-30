import {describe,it,expect} from 'vitest';
import {assertFinanceSourceCompleteness} from '../src/finance/firestoreRepository';
import {reconstructSectorEvidence} from '../src/finance/sectorEvidence';
import {computeCommercialSnapshot} from '../src/finance/metrics';
import {resolveWindow} from '../src/finance/calendar';
import type {Order} from '../src/orders/model';
import type {RetailOrder} from '../src/retail/model';
import {scope,at,food,reserved,pending,confirmed,event,history,retail,retailPsp,booking} from './t13FinanceIntegritySupport';
const base=food(),p1=reserved(base),p2=pending(p1),p3=confirmed(p2);
const order:Order={...base,paymentState:'CONFIRMED',updatedAt:at(3)};
const events=[event(p1,'PAYMENT_INTENT_RESERVED'),event(p2,'PAYMENT_AWAITING_VERIFICATION'),event(p3,'PAYMENT_CONFIRMED')];
const check=(orders=[order],outbox=events,payments=[p3])=>assertFinanceSourceCompleteness(scope.tenantId,scope.unitId,orders,outbox,payments);
describe('T13.7 canonical financial source integrity',()=>{
 it('corroborates complete chain and does not add payment documents to the amount',()=>{
  expect(()=>check()).not.toThrow();
  const window=resolveWindow({period:'day',timezone:'America/Sao_Paulo',weekStartsOn:1,now:new Date(at(10))});
  expect(computeCommercialSnapshot({...scope,window,sources:{orders:[order],events}}).metrics).toMatchObject({confirmedReceiptsMinor:5000,netSalesMinor:5000,netReceiptsMinor:5000});
 });
 it('rejects missing tail, gap, orphan and duplicates',()=>{
  for(const e of [events.slice(0,2),[events[0],events[2]],[],[...events,events[2]]])expect(()=>check([order],e)).toThrow();
  expect(()=>check([order],events,[])).toThrow();
  expect(()=>check([order],events,[p3,p3])).toThrow();
 });
 it('rejects cross-scope, stale projection, mismatched event and evidence',()=>{
  expect(()=>check([{...order,paymentState:'PENDING'}])).toThrow();
  expect(()=>check([order],[...events.slice(0,2),{...events[2],provider:'EFÍ'}])).toThrow();
  expect(()=>check([order],events,[{...p3,unitId:'other'}])).toThrow();
  expect(()=>check([order],events,[{...p3,updatedAt:at(4)}])).toThrow();
  expect(()=>check([order],events,[{...p3,verificationSource:undefined}])).toThrow();
  expect(()=>check([base],[],[])).not.toThrow();
 });
 it('requires operator evidence for offline receipts',()=>{
  const offline=events.map(x=>({...x,provider:'OFFLINE',method:'CASH_ON_DELIVERY' as const}));
  const window=resolveWindow({period:'day',timezone:'America/Sao_Paulo',weekStartsOn:1,now:new Date(at(10))});
  const invalid=[...offline.slice(0,2),{...offline[2],verificationSource:'OPERATOR_COD' as const}];
  expect(()=>computeCommercialSnapshot({...scope,window,sources:{orders:[order],events:invalid}})).toThrow();
  const valid=[...invalid.slice(0,2),{...invalid[2],verifiedBy:'owner',receiptRef:'cash-proof'}];
  expect(computeCommercialSnapshot({...scope,window,sources:{orders:[order],events:valid}}).metrics.confirmedReceiptsMinor).toBe(5000);
 });
});
describe('T13.7 historical evidence candidate, not an official ledger',()=>{
 it('reconstructs a single receipt and later refund with stable identifiers and no raw PSP id',()=>{
  const h=history(retailPsp()),b=history(booking());
  const result=reconstructSectorEvidence(scope,[h],[b],[]);
  expect(result).toMatchObject({officialLedger:false,legacyAttribution:'NOT_AVAILABLE',externalCoverage:'NOT_VERIFIED',review:[]});
  expect(result.facts).toHaveLength(3);
  expect(result.facts).toEqual(expect.arrayContaining([
   expect.objectContaining({source:'RETAIL',kind:'PSP_SETTLEMENT_RECORDED',amountMinor:5000,occurredAt:at(4),sourceVersion:5}),
   expect.objectContaining({source:'RETAIL',kind:'PSP_REFUND_RECORDED',amountMinor:5000,occurredAt:at(6),sourceVersion:7}),
   expect.objectContaining({source:'BOOKING_DEPOSIT',kind:'PSP_SETTLEMENT_RECORDED',amountMinor:1000,occurredAt:at(3),sourceVersion:4})]));
  expect(JSON.stringify(result)).not.toContain('retail-psp');
  expect(reconstructSectorEvidence(scope,[h],[b],[])).toEqual(result);
 });
 it('separates manual payment from PSP and does not count a service price',()=>{
  const [a,b]=retail();const c:RetailOrder={...b,version:3,updatedAt:at(2),payment:{state:'MANUAL_RECORDED',method:'CASH',recordedBy:'owner',evidenceRef:'cash-proof'}};
  const x=reconstructSectorEvidence(scope,[history([a,b,c])],[history(booking().slice(0,1))],[]);
  expect(x.facts).toEqual([expect.objectContaining({kind:'MANUAL_RECEIPT_RECORDED',amountMinor:5000})]);
  expect(x.review).toEqual([]);
 });
 it('requires scope, continuous immutable revisions and identical current snapshot',()=>{
  const h=history(retailPsp());
  expect(()=>reconstructSectorEvidence(scope,[{...h,versions:h.versions.slice(1)}],[],[])).toThrow();
  expect(()=>reconstructSectorEvidence(scope,[{...h,current:{...h.current,totalMinor:1}}],[],[])).toThrow();
  expect(()=>reconstructSectorEvidence({...scope,unitId:'other'},[h],[],[])).toThrow();
  expect(()=>reconstructSectorEvidence(scope,[h,h],[],[])).toThrow();
 });
 it('marks missing binding and ambiguous state for review without a financial fact',()=>{
  const rows=retailPsp().slice(0,5).map(x=>({...x,payment:{...x.payment,merchantBindingHash:undefined}}));
  expect(reconstructSectorEvidence(scope,[history(rows)],[],[])).toMatchObject({facts:[],review:[{reason:'PSP_PROOF_MISSING'}]});
  const c=retailPsp().slice(0,3);
  expect(reconstructSectorEvidence(scope,[history(c)],[],[])).toMatchObject({facts:[],review:[{reason:'CURRENT_STATE_UNCERTAIN'}]});
 });
 it('rejects duplicate provider identity across food, retail and deposit',()=>{
  const h=history(retailPsp());
  expect(()=>reconstructSectorEvidence(scope,[h],[],[{...p3,providerPaymentId:'retail-psp'}])).toThrow();
  const b=history(booking().map(x=>({...x,deposit:{...x.deposit,...(x.deposit.providerPaymentId?{providerPaymentId:'retail-psp'}:{})}})));
  expect(()=>reconstructSectorEvidence(scope,[h],[b],[])).toThrow();
 });
});
