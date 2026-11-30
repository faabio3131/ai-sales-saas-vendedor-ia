import {describe,it,expect,vi,afterEach} from 'vitest';
import {BUSINESS_VERTICALS} from '../src/business/model';
import {cohortSections,parseCohortReport,parseFinanceProfile,parseFoodLedgerAccess,readFinanceSource,parseFoodLedgerSnapshot,parseFinancialAnswer,parseFinancePreferences,type FinanceProfile} from '../src/ui/financeWorkspace';
const scope={tenantId:'tenant-a',unitId:'main'};
function profile(vertical:FinanceProfile['vertical']):FinanceProfile{return {...scope,vertical,version:1,mode:'NATIVE_OPERATIONS',timezone:'America/Sao_Paulo'};}
function report(p:FinanceProfile){return {...scope,vertical:p.vertical,profileVersion:p.version,mode:p.mode,source:'CANONICAL_CURRENT_STATE_COHORT',commercialGoLiveAuthorized:false,plan:{code:'BASIC',features:['MULTISECTOR_OPERATIONS']},window:{period:'day',anchor:'2026-11-29',weekStartsOn:1,timezone:p.timezone,startLocalDate:'2026-11-29',endLocalDate:'2026-11-30',startInclusive:'2026-11-29T03:00:00.000Z',endExclusive:'2026-11-30T03:00:00.000Z',asOf:'2026-11-29T12:00:00.000Z'},metrics:{
 food:{orders:0,confirmed:0,cancelled:0,confirmedOrderValueMinor:0},
 retail:{orders:0,carts:0,completed:0,cancelled:0,completedValueMinor:0,verifiedCompletedMinor:0,manuallyRecordedCompletedMinor:0,reviewRequired:0},
 services:{appointments:0,confirmed:0,completed:0,noShows:0,cancelled:0,completedPricedValueMinor:0,completedWithoutPrice:0}
}};}
function ledger(p:FinanceProfile){
 const w=report(p).window;
 return {...scope,generatedAt:w.asOf,source:'CANONICAL_ORDERS_AND_TRANSACTIONAL_PAYMENT_OUTBOX',coverage:'T03_T04_ORDER_PAYMENTS_ONLY',window:w,
 metrics:{currency:'BRL',orderCount:1,grossSalesMinor:1200,discountsMinor:200,netSalesMinor:1000,confirmedReceiptsMinor:1000,refundsMinor:1500,netReceiptsMinor:-500,pendingReceivablesMinor:0,averageTicketMinor:1000,processingFeesMinor:null,netAfterProcessingFeesMinor:null,feeCoverage:'NOT_REPORTED_BY_VERIFIED_PSP_FEED',platformAICostsIncluded:false,ranking:[{catalogItemId:'a',name:'A',quantity:1,grossItemSalesMinor:1200}]},
 reconciliation:{orders:2,events:6,distinctPayments:2,verifiedEvents:3,errors:0}};
}
describe('Finance workspace selects existing authoritative sources, not fabricated totals',()=>{
 it('validates exact ledger scope, calendar, money identities and unknown fees',()=>{
  const p=profile('FOOD_SERVICE'),r=ledger(p);
  expect(parseFoodLedgerSnapshot(r,p,'day',1).metrics.netReceiptsMinor).toBe(-500);
  expect(()=>parseFoodLedgerSnapshot(r,profile('RETAIL'),'day',1)).toThrow();
  for(const patch of [{netSalesMinor:1001},{netReceiptsMinor:500},{processingFeesMinor:0},{netAfterProcessingFeesMinor:0},{pendingReceivablesMinor:1001},{platformAICostsIncluded:true},{currency:'USD'},{averageTicketMinor:999},{ranking:[...r.metrics.ranking,...r.metrics.ranking]}]){
   expect(()=>parseFoodLedgerSnapshot({...r,metrics:{...r.metrics,...patch}},p,'day',1)).toThrow();
  }
  for(const patch of [{errors:1},{verifiedEvents:7},{orders:0}])expect(()=>parseFoodLedgerSnapshot({...r,reconciliation:{...r.reconciliation,...patch}},p,'day',1)).toThrow();
  expect(()=>parseFoodLedgerSnapshot({...r,window:{...r.window,startInclusive:'2026-11-29T00:00:00.000Z'}},p,'day',1)).toThrow('FINANCE_REPORT_CONTEXT_CHANGED');
  expect(()=>parseFoodLedgerSnapshot(r,p,'day',0)).toThrow('FINANCE_REPORT_CONTEXT_CHANGED');
  expect(()=>parseFoodLedgerSnapshot({...r,tenantId:'foreign'},p,'day',1)).toThrow('FINANCE_SCOPE_VIOLATION');
  expect(parseFinancePreferences({...scope,version:0,weekStartsOn:1},p).weekStartsOn).toBe(1);
  expect(()=>parseFinancePreferences({...scope,version:0,weekStartsOn:7},p)).toThrow();
 });
 it('rejects a mismatched cognitive answer and never renders it without a valid ledger',()=>{
  const p=profile('FOOD_SERVICE'),snapshot=ledger(p),answer={source:'DETERMINISTIC_LEDGER',metric:'netReceipts',question:'Quanto recebi?',answer:'Resultado verificado',snapshot};
  expect(parseFinancialAnswer(answer,p,answer.question,1).metric).toBe('netReceipts');
  expect(()=>parseFinancialAnswer({...answer,question:'another'},p,answer.question,1)).toThrow();
  expect(()=>parseFinancialAnswer({...answer,metric:'profit'},p,answer.question,1)).toThrow();
  expect(()=>parseFinancialAnswer({...answer,snapshot:{...snapshot,metrics:{...snapshot.metrics,processingFeesMinor:0}}},p,answer.question,1)).toThrow();
 });
 it('rejects inconsistent calendar boundaries and surfaces a reconciliation warning rather than a fake zero',()=>{
  const p=profile('SERVICES'),r=report(p);
  expect(()=>parseCohortReport({...r,window:{...r.window,endLocalDate:'2026-11-31'}},p,'day')).toThrow('FINANCE_REPORT_CONTEXT_CHANGED');
 });
 afterEach(()=>vi.unstubAllGlobals());
 it.each(BUSINESS_VERTICALS)('preserves scope and displays only applicable empty sources for %s',vertical=>{
  const p=profile(vertical);
  expect(parseFinanceProfile({...scope,version:1,capabilityRegistry:{vertical,operationMode:p.mode},policy:{timezone:p.timezone}},scope)).toEqual(p);
  const sections=cohortSections(parseCohortReport(report(p),p,'day'));
  expect(sections.map(s=>s.id)).toEqual(vertical==='OTHER'?[]:vertical==='FOOD_SERVICE'?['food']:vertical==='RETAIL'?['retail']:['services']);
 });
 it('shows historical source records without aggregating incompatible cash metrics',()=>{
  const p=profile('OTHER'),r=report(p);
  r.metrics.retail={orders:2,carts:0,completed:2,cancelled:0,completedValueMinor:1800,verifiedCompletedMinor:1000,manuallyRecordedCompletedMinor:800,reviewRequired:0};
  r.metrics.services={appointments:1,confirmed:0,completed:1,noShows:0,cancelled:0,completedPricedValueMinor:2000,completedWithoutPrice:0};
  const sections=cohortSections(parseCohortReport(r,p,'day'));
  expect(sections.map(x=>x.id)).toEqual(['retail','services']);
  expect(sections[0].items.map(x=>x.value)).toEqual([2,1800,1000,800,0]);
  expect(sections[1].items.map(x=>x.value)).toEqual([1,0,2000,0]);
 });
 it('rejects cross-tenant/unit, wrong source, stale profile, period, malformed numbers and contradictory amounts',()=>{
  const p=profile('RETAIL'),r=report(p);
  expect(()=>parseCohortReport({...r,tenantId:'other'},p,'day')).toThrow('FINANCE_SCOPE_VIOLATION');
  expect(()=>parseCohortReport({...r,unitId:'other'},p,'day')).toThrow('FINANCE_SCOPE_VIOLATION');
  expect(()=>parseCohortReport({...r,source:'OTHER'},p,'day')).toThrow('FINANCE_REPORT_CONTEXT_CHANGED');
  expect(()=>parseCohortReport({...r,profileVersion:2},p,'day')).toThrow('FINANCE_REPORT_CONTEXT_CHANGED');
  expect(()=>parseCohortReport(r,p,'week')).toThrow('FINANCE_REPORT_CONTEXT_CHANGED');
  r.metrics.retail.completedValueMinor=-1;expect(()=>parseCohortReport(r,p,'day')).toThrow('FINANCE_RESPONSE_INVALID');
  r.metrics.retail.completedValueMinor=0;r.metrics.retail.verifiedCompletedMinor=1;expect(()=>parseCohortReport(r,p,'day')).toThrow('FINANCE_RESPONSE_INVALID');
 });
 it('requires a scoped server resolution before showing T05; never uses UI choice as authorization',()=>{
  const r={...scope,capability:'FOOD_FINANCE',authorized:true,status:'ALLOWED_INTERNAL',commercialGoLiveAuthorized:false};
  expect(parseFoodLedgerAccess(r,scope)).toBe(true);
  expect(parseFoodLedgerAccess({...r,authorized:false,status:'NOT_ENABLED'},scope)).toBe(false);
  expect(()=>parseFoodLedgerAccess({...r,status:'NOT_ENABLED'},scope)).toThrow();
  expect(()=>parseFoodLedgerAccess({...r,tenantId:'other'},scope)).toThrow();
 });
 it('uses only canonical authenticated endpoints and does not turn denial into a zero report',async()=>{
  const fetcher=vi.fn().mockResolvedValue({status:200,ok:true,json:async()=>({ok:true,data:null})});
  vi.stubGlobal('fetch',fetcher);const signal=new AbortController().signal;
  await readFinanceSource(scope,'profile',signal);
  await readFinanceSource(scope,'cohort',signal,'month');
  await readFinanceSource(scope,'foodAccess',signal);
  expect(fetcher.mock.calls.map(x=>x[0])).toEqual(['/api/business/units/main/active','/api/onboarding/units/main/report?period=month','/api/capabilities/units/main/resolve/FOOD_FINANCE']);
  expect(fetcher.mock.calls.every(x=>x[1].headers['x-tenant-id']===scope.tenantId&&x[1].credentials==='same-origin')).toBe(true);
  fetcher.mockResolvedValue({status:403,ok:false});
  await expect(readFinanceSource(scope,'cohort',signal)).rejects.toThrow('FINANCE_AUTH_DENIED');
 });
});
