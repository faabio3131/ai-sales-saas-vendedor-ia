import {describe,it,expect,vi,afterEach} from 'vitest';
import {BUSINESS_VERTICALS} from '../src/business/model';
import {cohortSections,parseCohortReport,parseFinanceProfile,parseFoodLedgerAccess,readFinanceSource,type FinanceProfile} from '../src/ui/financeWorkspace';
const scope={tenantId:'tenant-a',unitId:'main'};
function profile(vertical:FinanceProfile['vertical']):FinanceProfile{return {...scope,vertical,version:1,mode:'NATIVE_OPERATIONS',timezone:'America/Sao_Paulo'};}
function report(p:FinanceProfile){return {...scope,vertical:p.vertical,profileVersion:p.version,mode:p.mode,source:'CANONICAL_CURRENT_STATE_COHORT',commercialGoLiveAuthorized:false,plan:{code:'BASIC',features:['MULTISECTOR_OPERATIONS']},window:{period:'day',timezone:p.timezone,startLocalDate:'2026-11-29',endLocalDate:'2026-11-30',startInclusive:'2026-11-29T03:00:00.000Z',endExclusive:'2026-11-30T03:00:00.000Z',asOf:'2026-11-29T12:00:00.000Z'},metrics:{
 food:{orders:0,confirmed:0,cancelled:0,confirmedOrderValueMinor:0},
 retail:{orders:0,carts:0,completed:0,cancelled:0,completedValueMinor:0,verifiedCompletedMinor:0,manuallyRecordedCompletedMinor:0,reviewRequired:0},
 services:{appointments:0,confirmed:0,completed:0,noShows:0,cancelled:0,completedPricedValueMinor:0,completedWithoutPrice:0}
}};}
describe('Finance workspace selects existing authoritative sources, not fabricated totals',()=>{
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
