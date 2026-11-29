import {BUSINESS_VERTICALS,type BusinessVertical,type OperationMode} from '../business/model';
import type {FinancePeriod,FinancialWindow} from '../finance/model';
import type {MultiSectorMetrics} from '../onboarding/report';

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
 const row=scoped(value,profile),window=object(row.window),metrics=object(row.metrics);
 if(row.source!=='CANONICAL_CURRENT_STATE_COHORT'||row.vertical!==profile.vertical||row.profileVersion!==profile.version||
  row.mode!==profile.mode||row.commercialGoLiveAuthorized!==false||window.period!==period||window.timezone!==profile.timezone||
  !['startLocalDate','endLocalDate','startInclusive','endExclusive','asOf'].every(k=>typeof window[k]==='string'))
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
 if(!response.ok||body?.ok!==true)throw Error(body?.error?.code==='REPORT_CAPACITY_SELECT_SHORTER_PERIOD'?'REPORT_CAPACITY_SELECT_SHORTER_PERIOD':body?.error?.code==='REPORT_PROFILE_REQUIRED'?'REPORT_PROFILE_REQUIRED':'FINANCE_RESPONSE_INVALID');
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
