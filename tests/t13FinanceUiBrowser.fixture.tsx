import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {FinancialPanel} from '../src/ui/FinancialPanel';
import {runCrmBrowserFixture} from './t13CrmUiBrowser.fixture';
import {runActivityBrowserFixture} from './t13ActivityUiBrowser.fixture';
import {runCommercialOperationsBrowserFixture} from './t13CommercialOperationsUiBrowser.fixture';
import {BUSINESS_VERTICALS,type BusinessVertical} from '../src/business/model';
import {resolveWindow} from '../src/finance/calendar';
import type {FinancePeriod} from '../src/finance/model';

const root=createRoot(document.getElementById('app')!);
const calls:Array<{url:string;tenant:string;signal?:AbortSignal}>=[]; 
let sector:BusinessVertical='OTHER',allowFood=false;
let horizontalFault:'rollback'|'capacity'|null=null;
let fault:'scope'|'profile'|'denied'|null=null,hold=false;
let held:{resolve:(r:Response)=>void;response:Response;signal?:AbortSignal}|undefined;
const timezone='America/Sao_Paulo';
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const ok=(data:unknown)=>json({ok:true,data});
const now=new Date('2026-11-29T12:00:00.000Z');
window.fetch=async(input,init)=>{
 const url=String(input),tenant=new Headers(init?.headers).get('x-tenant-id')??'';
 const match=/\/units\/([A-Za-z0-9_-]+)\//.exec(url);
 if(!match||!tenant||init?.credentials!=='same-origin')throw Error('invalid fixture request');
 const unit=match[1],scope={tenantId:tenant,unitId:unit},period=(new URL(url,'https://fixture.invalid').searchParams.get('period')??'day') as FinancePeriod;
 calls.push({url,tenant,signal:init?.signal??undefined});
 if(url.endsWith('/active'))return ok({...scope,version:1,capabilityRegistry:{vertical:sector,operationMode:'NATIVE_OPERATIONS'},policy:{timezone}});
 if(url.endsWith('/resolve/FOOD_FINANCE'))return ok({...scope,capability:'FOOD_FINANCE',authorized:allowFood,status:allowFood?'ALLOWED_INTERNAL':'NOT_ENABLED',commercialGoLiveAuthorized:false});
 const window=resolveWindow({period,timezone,weekStartsOn:1,now});
 if(url.startsWith('/api/finance-horizontal/')){
  if(horizontalFault==='rollback')return json({ok:false,error:{code:'HORIZONTAL_FINANCE_READ_DISABLED'}},503);
  if(horizontalFault==='capacity')return json({ok:false,error:{code:'FINANCE_SOURCE_LIMIT_EXCEEDED'}},409);
  const amount={pspReceiptsMinor:1700,manualReceiptsMinor:300,refundsMinor:200,netReceiptsMinor:1800};
  const report={...scope,profileVersion:1,vertical:sector,mode:'NATIVE_OPERATIONS',source:'HORIZONTAL_CANONICAL_RECONSTRUCTION',authority:'PARALLEL_INTERNAL_NOT_CUTOVER',externalCoverage:'NOT_VERIFIED',legacyAttribution:'EXCLUDED_UNTIL_PROVEN',commercialGoLiveAuthorized:false,currency:'BRL',window,domains:['ORDER_PAYMENT','QUOTE_PAYMENT','RETAIL','BOOKING_DEPOSIT'].map(domain=>domain==='QUOTE_PAYMENT'?{domain,status:'VERIFIED_INTERNAL',amounts:amount,eventCount:3}:{domain,status:'NOT_ENABLED',amounts:null,eventCount:null}),totals:amount,legacyPaymentsExcluded:1,unitReviewCount:0,processingFeesMinor:null,foodParity:'NOT_APPLICABLE',foodParityDetail:{reason:'NOT_ENABLED',differenceMinor:null}};
  return ok(report);
 }
 if(url.includes('/onboarding/')&&url.includes('/report?')){
  const error=fault;fault=null;
  if(error==='denied')return json({ok:false,error:{code:'FORBIDDEN',message:'untrusted internal detail'}},403);
  const v=sector,retailValue=tenant==='tenant-b'?2900:1800;
  const response=ok({...scope,...(error==='scope'?{tenantId:'foreign'}:{}),vertical:v,profileVersion:error==='profile'?2:1,
   mode:'NATIVE_OPERATIONS',source:'CANONICAL_CURRENT_STATE_COHORT',commercialGoLiveAuthorized:false,window,plan:{code:'BASIC',features:['MULTISECTOR_OPERATIONS']},
   metrics:{food:{orders:v==='FOOD_SERVICE'?1:0,confirmed:v==='FOOD_SERVICE'?1:0,cancelled:0,confirmedOrderValueMinor:v==='FOOD_SERVICE'?3000:0},
    retail:{orders:v==='RETAIL'?2:0,carts:0,completed:v==='RETAIL'?2:0,cancelled:0,completedValueMinor:v==='RETAIL'?retailValue:0,verifiedCompletedMinor:v==='RETAIL'?1000:0,manuallyRecordedCompletedMinor:v==='RETAIL'?retailValue-1000:0,reviewRequired:0},
    services:{appointments:['SERVICES','BEAUTY','HEALTH_SERVICE'].includes(v)?1:0,confirmed:0,completed:['SERVICES','BEAUTY','HEALTH_SERVICE'].includes(v)?1:0,noShows:0,cancelled:0,completedPricedValueMinor:['SERVICES','BEAUTY','HEALTH_SERVICE'].includes(v)?2000:0,completedWithoutPrice:0}}});
  if(hold){hold=false;return new Promise<Response>(resolve=>{held={resolve,response,signal:init?.signal??undefined};});}
  return response;
 }
 if(url.includes('/finance/')&&url.endsWith('/settings'))return ok({...scope,version:0,weekStartsOn:1});
 if(url.includes('/finance/')&&url.includes('/snapshot?'))return ok({...scope,generatedAt:now.toISOString(),window,
  coverage:'T03_T04_ORDER_PAYMENTS_ONLY',source:'CANONICAL_ORDERS_AND_TRANSACTIONAL_PAYMENT_OUTBOX',
  metrics:{currency:'BRL',orderCount:1,grossSalesMinor:3000,discountsMinor:0,netSalesMinor:3000,confirmedReceiptsMinor:3000,refundsMinor:0,netReceiptsMinor:3000,pendingReceivablesMinor:0,averageTicketMinor:3000,processingFeesMinor:null,netAfterProcessingFeesMinor:null,feeCoverage:'NOT_REPORTED_BY_VERIFIED_PSP_FEED',platformAICostsIncluded:false,ranking:[]},
  reconciliation:{orders:1,events:2,distinctPayments:1,verifiedEvents:1,errors:0}});
 throw Error('unexpected fixture endpoint');
};
function check(v:unknown,msg:string):asserts v{if(!v)throw Error(msg);}
const panel=()=>document.querySelector<HTMLElement>('section[aria-label="Painel financeiro administrativo"]');
const cohort=()=>document.querySelector<HTMLElement>('section[aria-label="Relatório financeiro por segmento"]');
const text=()=>panel()?.textContent??'';
function button(label:string,scope:ParentNode=document){const found=Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(x=>x.textContent?.trim()===label);check(found&&!found.disabled,'button unavailable: '+label);return found;}
async function until(fn:()=>unknown,msg:string){for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error(msg+'; '+text());}
function mount(tenantId:string,role:string,key='finance'){flushSync(()=>root.render(<FinancialPanel key={key} tenantId={tenantId} role={role}/>));}
const fresh=(v:BusinessVertical,role='OWNER')=>{sector=v;allowFood=false;mount('tenant-a',role,'fresh-'+v+'-'+calls.length);};
async function ready(){await until(()=>cohort()?.textContent?.includes('Plano: BASIC'),'cohort not committed');}
async function refresh(){flushSync(()=>button('Atualizar',cohort()!).click());}
async function run(){
 mount('tenant-a','STAFF');
 check(!panel()&&calls.length===0,'unauthorized finance rendered or requested');
 for(const v of BUSINESS_VERTICALS){
  const start=calls.length;
  fresh(v,v==='RETAIL'?'ADMIN':'OWNER');await ready();
  const selected=calls.slice(start);
  check(selected.every(c=>c.tenant==='tenant-a'&&c.url.includes('/units/main/')),'scope lost');
  check(selected.some(c=>c.url.includes('/onboarding/')&&c.url.endsWith('period=day')),'T12 not requested');
  check(!selected.some(c=>c.url.startsWith('/api/finance/')),'T05 requested without grant');
  if(v==='FOOD_SERVICE')check(text().includes('ledger T05 não está autorizado')&&selected.some(c=>c.url.endsWith('/resolve/FOOD_FINANCE')),'food deny not respected');
  else check(!selected.some(c=>c.url.endsWith('/resolve/FOOD_FINANCE')),'food guard requested for other sector');
  if(v==='OTHER')check(text().includes('isso não significa saldo zero')&&!cohort()?.querySelector('article'),'general showed fictitious ledger');
  if(v==='RETAIL')check(text().includes('pagamento PSP verificado')&&text().includes('registrado manualmente')&&text().includes('18,00'),'retail sources missing');
  if(['SERVICES','BEAUTY','HEALTH_SERVICE'].includes(v))check(text().includes('Preço do serviço não comprova recebimento')&&text().includes('20,00'),'service price mislabeled');
 }
 sector='FOOD_SERVICE';allowFood=true;mount('tenant-a','OWNER','food-allowed');await ready();
 await until(()=>text().includes('Recebimentos confirmados')&&text().includes('30,00'),'authorized T05 ledger absent');
 check(calls.some(c=>c.url==='/api/finance/units/main/snapshot?period=day'),'T05 source absent');
 fresh('RETAIL');await ready();
 flushSync(()=>button('Mês',cohort()!).click());
 await until(()=>calls.at(-1)?.url.endsWith('period=month')&&cohort()?.textContent?.includes('Plano: BASIC'),'month selection failed');
 for(const issue of ['scope','profile','denied'] as const){
  fault=issue;await refresh();await until(()=>!!cohort()?.querySelector('[role=alert]'),'missing fail-closed error '+issue);
  check(!cohort()?.querySelector('article')&&!text().includes('untrusted internal detail'),'invalid report exposed');
  await refresh();await ready();
 }
 // Preserve the same root component while switching tenant; invalidate the pending old scope.
 mount('tenant-a','OWNER','shared');await ready();
 hold=true;await refresh();await until(()=>!!held,'shared old report not pending');
 mount('tenant-b','OWNER','shared');await ready();
 const previous=held;check(previous?.signal?.aborted,'shared scope request not aborted');
 previous.resolve(previous.response);await new Promise(r=>setTimeout(r,80));
 check(text().includes('29,00')&&!text().includes('18,00'),'shared tenant scope leaked');
 const input=panel()?.querySelector<HTMLInputElement>('form input');check(input,'unit input missing');
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;check(setter,'native input setter');
 flushSync(()=>{setter.call(input,'filial');input.dispatchEvent(new Event('input',{bubbles:true}));});
 flushSync(()=>button('Selecionar',panel()!).click());
 await until(()=>calls.at(-1)?.url.includes('/units/filial/')&&cohort()?.textContent?.includes('Plano: BASIC'),'unit selection failed');
 const horizontal=()=>document.querySelector<HTMLElement>('section[aria-label="Ledger financeiro horizontal"]');
 flushSync(()=>button('Consultar ledger horizontal',horizontal()!).click());
 await until(()=>horizontal()?.textContent?.includes('18,00')&&horizontal()?.textContent?.includes('pagamento(s) legado(s)'),'horizontal verified totals absent');
 check(calls.some(c=>c.url.startsWith('/api/finance-horizontal/units/filial/report')&&c.tenant==='tenant-b'),'horizontal scope not propagated');
 for(const fault of ['rollback','capacity'] as const){
  horizontalFault=fault;
  flushSync(()=>button('Reconciliar',horizontal()!).click());
  await until(()=>!!horizontal()?.querySelector('[role=alert]'),'horizontal failure hidden');
  check(!horizontal()?.textContent?.includes('18,00'),'stale horizontal amount visible after '+fault);
  check(cohort()?.textContent?.includes('29,00'),'rollback/capacity affected the existing T12 report');
  horizontalFault=null;
  flushSync(()=>button('Reconciliar',horizontal()!).click());
  await until(()=>horizontal()?.textContent?.includes('18,00'),'horizontal recovery failed');
 }
 flushSync(()=>button('Fechar consulta',horizontal()!).click());
 check(!horizontal()?.textContent?.includes('18,00'),'closed report remains visible');
 const count=calls.length;
 mount('tenant-b','STAFF','shared');check(!panel(),'role downgrade exposes panel');
 await new Promise(r=>setTimeout(r,30));check(calls.length===count,'role downgrade requested finance');
}
run().then(()=>runCrmBrowserFixture(root)).then(()=>runActivityBrowserFixture(root)).then(()=>runCommercialOperationsBrowserFixture(root)).then(()=>{document.body.dataset.financeUi='PASS';}).catch(e=>{document.body.dataset.financeUi='FAIL';const out=document.createElement('pre');out.textContent=String(e);document.body.append(out);});
