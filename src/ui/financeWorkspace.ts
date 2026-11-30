import {BUSINESS_VERTICALS,type BusinessVertical,type OperationMode} from '../business/model';
import type {FinancePeriod,FinancialWindow,FinanceSnapshot,FinancialAnswer,FinanceUnitSettings} from '../finance/model';
import {resolveWindow} from '../finance/calendar';
import type {MultiSectorMetrics} from '../onboarding/report';
import {HORIZONTAL_DOMAINS,HORIZONTAL_METRICS,type HorizontalReport,type LedgerAmounts,type HorizontalAnswer} from '../finance/horizontalModel';

export interface FinanceScope{tenantId:string;unitId:string}
export interface FinanceProfile extends FinanceScope{version:number;vertical:BusinessVertical;mode:OperationMode;timezone:string}
export interface CohortReport extends FinanceScope{
 vertical:BusinessVertical;profileVersion:number;source:'CANONICAL_CURRENT_STATE_COHORT';
 window:FinancialWindow;metrics:MultiSectorMetrics;plan:{code:string;features:string[]}|null;
 mode:OperationMode;commercialGoLiveAuthorized:false;
}
function object(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('FINANCE_RESPONSE_INVALID');
 return value as Record<string,unknown>;
}
function scoped(value:unknown,scope:FinanceScope){
 const row=object(value);
 if(row.tenantId!==scope.tenantId||row.unitId!==scope.unitId)throw Error('FINANCE_SCOPE_VIOLATION');
 return row;
}
function nonnegative(value:unknown){return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
function instant(v:unknown):v is string{return typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;}
function signed(v:unknown):v is number{return typeof v==='number'&&Number.isSafeInteger(v);}
function windowMatches(value:unknown,profile:FinanceProfile,period:FinancePeriod,weekStartsOn?:number):FinancialWindow{
 const w=object(value);
 if(w.period!==period||w.timezone!==profile.timezone||!instant(w.asOf)||typeof w.anchor!=='string'||
    typeof w.weekStartsOn!=='number'||!Number.isInteger(w.weekStartsOn)||w.weekStartsOn<0||w.weekStartsOn>6||
    weekStartsOn!==undefined&&w.weekStartsOn!==weekStartsOn)throw Error('FINANCE_REPORT_CONTEXT_CHANGED');
 let expected:FinancialWindow;
 try{expected=resolveWindow({period,anchor:w.anchor,timezone:profile.timezone,weekStartsOn:w.weekStartsOn,now:new Date(w.asOf)});}
 catch{throw Error('FINANCE_REPORT_CONTEXT_CHANGED');}
 if(Object.keys(expected).some(k=>w[k]!==expected[k as keyof FinancialWindow]))throw Error('FINANCE_REPORT_CONTEXT_CHANGED');
 return expected;
}
export function parseFinancePreferences(value:unknown,scope:FinanceScope):FinanceUnitSettings{
 const row=scoped(value,scope);
 if(!nonnegative(row.version)||!nonnegative(row.weekStartsOn)||Number(row.weekStartsOn)>6)throw Error('FINANCE_RESPONSE_INVALID');
 return value as FinanceUnitSettings;
}
const foodMetricKeys=['orderCount','grossSalesMinor','discountsMinor','netSalesMinor','confirmedReceiptsMinor','refundsMinor','pendingReceivablesMinor','averageTicketMinor'] as const;
export function parseFoodLedgerSnapshot(value:unknown,profile:FinanceProfile,period:FinancePeriod,weekStartsOn?:number):FinanceSnapshot{
 const row=scoped(value,profile),m=object(row.metrics),rec=object(row.reconciliation),w=windowMatches(row.window,profile,period,weekStartsOn);
 if(profile.vertical!=='FOOD_SERVICE'||row.source!=='CANONICAL_ORDERS_AND_TRANSACTIONAL_PAYMENT_OUTBOX'||row.coverage!=='T03_T04_ORDER_PAYMENTS_ONLY'||row.generatedAt!==w.asOf||
  m.currency!=='BRL'||!foodMetricKeys.every(k=>nonnegative(m[k]))||!signed(m.netReceiptsMinor)||m.processingFeesMinor!==null||
  m.netAfterProcessingFeesMinor!==null||m.feeCoverage!=='NOT_REPORTED_BY_VERIFIED_PSP_FEED'||m.platformAICostsIncluded!==false||
  !['orders','events','distinctPayments','verifiedEvents','errors'].every(k=>nonnegative(rec[k]))||rec.errors!==0||!Array.isArray(m.ranking)||m.ranking.length>20)
   throw Error('FINANCE_RESPONSE_INVALID');
 const snap=value as FinanceSnapshot,v=snap.metrics,n=snap.reconciliation;
 if(v.discountsMinor>v.grossSalesMinor||v.netSalesMinor!==v.grossSalesMinor-v.discountsMinor||v.netReceiptsMinor!==v.confirmedReceiptsMinor-v.refundsMinor||
  v.pendingReceivablesMinor>v.netSalesMinor||v.averageTicketMinor!==(v.orderCount?Math.round(v.netSalesMinor/v.orderCount):0)||
  !v.orderCount&&(v.netSalesMinor!==0||v.grossSalesMinor!==0||v.ranking.length!==0)||
  n.orders<v.orderCount||n.distinctPayments>n.orders||n.distinctPayments>n.events||n.verifiedEvents>n.events)
   throw Error('FINANCE_RESPONSE_INVALID');
 const ids=new Set<string>();
 for(const raw of m.ranking){const item=object(raw);if(typeof item.catalogItemId!=='string'||!item.catalogItemId||ids.has(item.catalogItemId)||
  typeof item.name!=='string'||!item.name.trim()||!nonnegative(item.quantity)||Number(item.quantity)<1||!nonnegative(item.grossItemSalesMinor))
   throw Error('FINANCE_RESPONSE_INVALID');ids.add(item.catalogItemId);}
 return snap;
}
export function parseFinancialAnswer(value:unknown,profile:FinanceProfile,question:string,weekStartsOn:number):FinancialAnswer{
 const row=object(value),snapshot=object(row.snapshot),window=object(snapshot.window);
 if(row.source!=='DETERMINISTIC_LEDGER'||row.question!==question||typeof row.answer!=='string'||!row.answer.trim()||
  !['grossSales','netSales','confirmedReceipts','netReceipts','refunds','discounts','pendingReceivables','averageTicket','orderCount','topProducts','processingFees'].includes(String(row.metric))||
  !['day','week','month'].includes(String(window.period)))throw Error('FINANCE_RESPONSE_INVALID');
 parseFoodLedgerSnapshot(snapshot,profile,window.period as FinancePeriod,weekStartsOn);
 return value as FinancialAnswer;
}
function vertical(value:unknown):value is BusinessVertical{return BUSINESS_VERTICALS.some(v=>v===value);}
function mode(value:unknown):value is OperationMode{return value==='NATIVE_OPERATIONS'||value==='INTEGRATED_OPERATIONS';}
export function parseFinanceProfile(value:unknown,scope:FinanceScope):FinanceProfile|null{
 if(value===null)return null;
 const row=scoped(value,scope),registry=object(row.capabilityRegistry),policy=object(row.policy);
 if(!nonnegative(row.version)||Number(row.version)<1||!vertical(registry.vertical)||!mode(registry.operationMode)||typeof policy.timezone!=='string'||!policy.timezone)
  throw Error('FINANCE_RESPONSE_INVALID');
 return {...scope,version:Number(row.version),vertical:registry.vertical,mode:registry.operationMode,timezone:policy.timezone};
}
export function parseFoodLedgerAccess(value:unknown,scope:FinanceScope):boolean{
 const row=scoped(value,scope);
 if(row.capability!=='FOOD_FINANCE'||row.commercialGoLiveAuthorized!==false||typeof row.authorized!=='boolean')
  throw Error('FINANCE_RESPONSE_INVALID');
 if(row.authorized&&row.status==='ALLOWED_INTERNAL')return true;
 if(!row.authorized&&['NOT_CONFIGURED','DISABLED','NOT_ENABLED','FUTURE_IMPLEMENTATION','TEMPLATE_MISMATCH','PROFILE_UNAVAILABLE','PLAN_INACTIVE'].includes(String(row.status)))return false;
 throw Error('FINANCE_RESPONSE_INVALID');
}
const metricFields={
 food:['orders','confirmed','cancelled','confirmedOrderValueMinor'],
 retail:['orders','carts','completed','cancelled','completedValueMinor','verifiedCompletedMinor','manuallyRecordedCompletedMinor','reviewRequired'],
 services:['appointments','confirmed','completed','noShows','cancelled','completedPricedValueMinor','completedWithoutPrice'],
} as const;
export function parseCohortReport(value:unknown,profile:FinanceProfile,period:FinancePeriod):CohortReport{
 const row=scoped(value,profile),metrics=object(row.metrics);
 windowMatches(row.window,profile,period,1);
 if(row.source!=='CANONICAL_CURRENT_STATE_COHORT'||row.vertical!==profile.vertical||row.profileVersion!==profile.version||
  row.mode!==profile.mode||row.commercialGoLiveAuthorized!==false)
  throw Error('FINANCE_REPORT_CONTEXT_CHANGED');
 const plan=row.plan;
 if(plan!==null){const p=object(plan);if(!['BASIC','STANDARD','PRO','PREMIUM'].includes(String(p.code))||!Array.isArray(p.features)||!p.features.every(x=>typeof x==='string'))throw Error('FINANCE_RESPONSE_INVALID');}
 for(const [source,fields] of Object.entries(metricFields)){
  const section=object(metrics[source]);
  if(!fields.every(k=>nonnegative(section[k])))throw Error('FINANCE_RESPONSE_INVALID');
 }
 const result=value as CohortReport,m=result.metrics;
 if(m.food.confirmed+m.food.cancelled>m.food.orders||m.retail.completed+m.retail.cancelled+m.retail.carts>m.retail.orders||
  m.retail.verifiedCompletedMinor+m.retail.manuallyRecordedCompletedMinor>m.retail.completedValueMinor||
  m.retail.reviewRequired>m.retail.orders||m.services.confirmed+m.services.completed+m.services.noShows+m.services.cancelled>m.services.appointments||
  m.services.completedWithoutPrice>m.services.completed)throw Error('FINANCE_RESPONSE_INVALID');
 return result;
}
export function financialScopeMessage(error:unknown):string{
 const code=error instanceof Error?error.message:'';
 if(code==='FINANCE_SCOPE_VIOLATION')return 'O escopo da resposta não foi validado. Os dados foram bloqueados.';
 if(code==='FINANCE_REPORT_CONTEXT_CHANGED')return 'O contexto do relatório mudou. Atualize a unidade antes de consultar novamente.';
 if(code==='REPORT_CAPACITY_SELECT_SHORTER_PERIOD')return 'O limite seguro de registros foi excedido. Selecione um período menor.';
 if(code==='REPORT_PROFILE_REQUIRED')return 'Cadastre um perfil vigente antes de consultar o relatório.';
 if(code==='REPORT_SOURCE_VERSION_MISMATCH'||code==='REPORT_FINANCIAL_INTEGRITY'||code==='REPORT_SCOPE_CORRUPT')return 'Os registros da unidade precisam de reconciliação. Nenhum total foi apresentado.';
 if(code==='FINANCE_AUTH_DENIED')return 'Acesso não autorizado para esta unidade.';
 return 'Não foi possível verificar a fonte financeira. Nenhum total será estimado.';
}
export async function readFinanceSource(scope:FinanceScope,source:'profile'|'foodAccess'|'cohort',signal:AbortSignal,period:FinancePeriod='day'):Promise<unknown>{
 if(!scope.tenantId||!(/^[A-Za-z0-9_-]{1,96}$/).test(scope.unitId))throw Error('FINANCE_SCOPE_VIOLATION');
 const unit=encodeURIComponent(scope.unitId);
 const url=source==='profile'?'/api/business/units/'+unit+'/active':
  source==='foodAccess'?'/api/capabilities/units/'+unit+'/resolve/FOOD_FINANCE':
  '/api/onboarding/units/'+unit+'/report?period='+period;
 const response=await fetch(url,{credentials:'same-origin',signal,headers:{'x-tenant-id':scope.tenantId}});
 if(response.status===401||response.status===403)throw Error('FINANCE_AUTH_DENIED');
 const body=await response.json() as {ok?:boolean;data?:unknown;error?:{code?:string}};
 if(!response.ok||body?.ok!==true){
  const code=body?.error?.code;
  throw Error(typeof code==='string'&&['REPORT_CAPACITY_SELECT_SHORTER_PERIOD','REPORT_PROFILE_REQUIRED','REPORT_SOURCE_VERSION_MISMATCH','REPORT_FINANCIAL_INTEGRITY','REPORT_SCOPE_CORRUPT'].includes(code)?code:'FINANCE_RESPONSE_INVALID');
 }
 return body.data;
}
interface MetricItem{label:string;value:number;kind:'money'|'count'}
export interface CohortSection{id:string;title:string;description:string;items:MetricItem[]}
const amount=(label:string,value:number):MetricItem=>({label,value,kind:'money'});
const count=(label:string,value:number):MetricItem=>({label,value,kind:'count'});
/** T12 current-state cohorts: never combine sources into a universal cash total. */
export function cohortSections(report:CohortReport):CohortSection[]{
 const {food,retail,services}=report.metrics,v=report.vertical;
 const sections:CohortSection[]=[];
 if(v==='FOOD_SERVICE'||food.orders>0)sections.push({id:'food',title:'Alimentação — pedidos',description:'Pedidos criados no período e ainda confirmados. Não são recebimentos.',
  items:[count('Pedidos confirmados',food.confirmed),amount('Valor de pedidos confirmados',food.confirmedOrderValueMinor),count('Cancelados',food.cancelled)]});
 if(v==='RETAIL'||retail.orders>0)sections.push({id:'retail',title:'Varejo — vendas concluídas',description:'Pedidos criados no período, no estado atual. Registros manuais e confirmações PSP permanecem separados; não é extrato bancário.',
  items:[count('Vendas concluídas',retail.completed),amount('Valor de vendas concluídas',retail.completedValueMinor),amount('Valor com pagamento PSP verificado',retail.verifiedCompletedMinor),amount('Valor com pagamento registrado manualmente',retail.manuallyRecordedCompletedMinor),count('Pagamentos em revisão',retail.reviewRequired)]});
 if(['SERVICES','BEAUTY','HEALTH_SERVICE'].includes(v)||services.appointments>0)sections.push({id:'services',title:'Serviços — atendimentos',description:'Agendamentos cujo início está no período, no estado atual. Preço do serviço não comprova recebimento.',
  items:[count('Atendimentos concluídos',services.completed),count('Faltas',services.noShows),amount('Valor dos atendimentos precificados',services.completedPricedValueMinor),count('Concluídos sem preço registrado',services.completedWithoutPrice)]});
 return sections;
}

const ledgerKeys=['pspReceiptsMinor','manualReceiptsMinor','refundsMinor','netReceiptsMinor'] as const;
function validLedgerAmounts(value:unknown):LedgerAmounts{
 const v=object(value);
 if(!['pspReceiptsMinor','manualReceiptsMinor','refundsMinor'].every(k=>nonnegative(v[k]))||!signed(v.netReceiptsMinor)||
  !Number.isSafeInteger(Number(v.pspReceiptsMinor)+Number(v.manualReceiptsMinor))||
  Number(v.pspReceiptsMinor)+Number(v.manualReceiptsMinor)-Number(v.refundsMinor)!==v.netReceiptsMinor)throw Error('FINANCE_RESPONSE_INVALID');
 return value as LedgerAmounts;
}
export function parseHorizontalReport(value:unknown,profile:FinanceProfile,period:FinancePeriod):HorizontalReport{
 const row=scoped(value,profile);
 windowMatches(row.window,profile,period);
 if(row.source!=='HORIZONTAL_CANONICAL_RECONSTRUCTION'||row.authority!=='PARALLEL_INTERNAL_NOT_CUTOVER'||
  row.externalCoverage!=='NOT_VERIFIED'||row.legacyAttribution!=='EXCLUDED_UNTIL_PROVEN'||row.commercialGoLiveAuthorized!==false||
  row.currency!=='BRL'||row.profileVersion!==profile.version||row.vertical!==profile.vertical||row.mode!==profile.mode||
  !nonnegative(row.legacyPaymentsExcluded)||!nonnegative(row.unitReviewCount)||row.processingFeesMinor!==null||
  !['MATCH','NOT_APPLICABLE','REVIEW_REQUIRED'].includes(String(row.foodParity))||!Array.isArray(row.domains)||row.domains.length!==HORIZONTAL_DOMAINS.length)
  throw Error('FINANCE_RESPONSE_INVALID');
 const parity=object(row.foodParityDetail),reason=String(parity.reason);
 if(row.foodParity==='MATCH'?reason!=='MATCH':row.foodParity==='NOT_APPLICABLE'?reason!=='NOT_ENABLED':
  !['REFERENCE_UNAVAILABLE','SOURCE_REVIEW_REQUIRED','REFERENCE_SCOPE_OR_WINDOW_MISMATCH','REFERENCE_METRICS_INVALID','AMOUNTS_MISMATCH'].includes(reason))throw Error('FINANCE_RESPONSE_INVALID');
 if(reason==='MATCH'||reason==='AMOUNTS_MISMATCH'){
  const d=object(parity.differenceMinor),keys=['confirmedReceiptsMinor','refundsMinor','netReceiptsMinor'];
  if(!keys.every(k=>signed(d[k]))||Number(d.confirmedReceiptsMinor)-Number(d.refundsMinor)!==d.netReceiptsMinor||
   (reason==='MATCH')!==keys.every(k=>d[k]===0))throw Error('FINANCE_RESPONSE_INVALID');
 }else if(parity.differenceMinor!==null)throw Error('FINANCE_RESPONSE_INVALID');
 const seen=new Set<string>(),sum:LedgerAmounts={pspReceiptsMinor:0,manualReceiptsMinor:0,refundsMinor:0,netReceiptsMinor:0};
 let verified=0,review=false;
 for(const value of row.domains){
  const d=object(value),domain=String(d.domain);
  if(!HORIZONTAL_DOMAINS.some(k=>k===domain)||seen.has(domain)||!['VERIFIED_INTERNAL','REVIEW_REQUIRED','NOT_ENABLED'].includes(String(d.status)))throw Error('FINANCE_RESPONSE_INVALID');
  seen.add(domain);
  if(d.status==='VERIFIED_INTERNAL'){
   const a=validLedgerAmounts(d.amounts);
   if(!nonnegative(d.eventCount)||domain==='ORDER_PAYMENT'&&row.foodParity!=='MATCH'||!d.eventCount&&ledgerKeys.some(k=>a[k]!==0))throw Error('FINANCE_RESPONSE_INVALID');
   verified++;
   for(const k of ledgerKeys){sum[k]+=a[k];if(!Number.isSafeInteger(sum[k]))throw Error('FINANCE_RESPONSE_INVALID');}
  }else{
   if(d.amounts!==null||d.eventCount!==null)throw Error('FINANCE_RESPONSE_INVALID');
   if(d.status==='REVIEW_REQUIRED')review=true;
   if(domain==='ORDER_PAYMENT'&&row.foodParity!==(d.status==='REVIEW_REQUIRED'?'REVIEW_REQUIRED':'NOT_APPLICABLE'))throw Error('FINANCE_RESPONSE_INVALID');
  }
 }
 if(row.totals!==null){
  const a=validLedgerAmounts(row.totals);
  if(!verified||review||ledgerKeys.some(k=>a[k]!==sum[k]))throw Error('FINANCE_RESPONSE_INVALID');
 }
 return value as HorizontalReport;
}
export function parseHorizontalAnswer(value:unknown,profile:FinanceProfile,question:string):HorizontalAnswer{
 const row=object(value),report=object(row.report),window=object(report.window);
 if(row.question!==question||!HORIZONTAL_METRICS.some(m=>m===row.metric)||!['day','week','month'].includes(String(window.period)))throw Error('FINANCE_RESPONSE_INVALID');
 const verified=parseHorizontalReport(report,profile,window.period as FinancePeriod);
 const metric=row.metric;
 const expected=metric==='processingFees'||!verified.totals?null:verified.totals[metric==='pspReceipts'?'pspReceiptsMinor':metric==='manualReceipts'?'manualReceiptsMinor':metric==='refunds'?'refundsMinor':'netReceiptsMinor'];
 if(row.valueMinor!==expected)throw Error('FINANCE_RESPONSE_INVALID');
 return value as HorizontalAnswer;
}
export async function readHorizontal(scope:FinanceScope,signal:AbortSignal,period:FinancePeriod,question?:string){
 const url='/api/finance-horizontal/units/'+encodeURIComponent(scope.unitId)+(question===undefined?'/report?period='+period:'/ask');
 const response=await fetch(url,{credentials:'same-origin',signal,headers:{'x-tenant-id':scope.tenantId,...(question===undefined?{}:{'content-type':'application/json'})},
  ...(question===undefined?{}:{method:'POST',body:JSON.stringify({question,period})})});
 if(response.status===401||response.status===403)throw Error('FINANCE_AUTH_DENIED');
 const body=await response.json() as {ok?:boolean;data?:unknown;error?:{code?:string}};
 if(!response.ok||body?.ok!==true){
  if(body.error?.code==='HORIZONTAL_FINANCE_READ_DISABLED')throw Error('HORIZONTAL_FINANCE_READ_DISABLED');
  if(['FINANCE_SOURCE_LIMIT_EXCEEDED','FINANCE_RECONSTRUCTION_TIME_LIMIT','HORIZONTAL_HISTORY_LIMIT_OR_VERSION'].includes(body.error?.code??''))throw Error('HORIZONTAL_FINANCE_CAPACITY');
  throw Error('FINANCE_RESPONSE_INVALID');
 }
 return body.data;
}
