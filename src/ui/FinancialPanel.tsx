import {useEffect,useRef,useState,type FormEvent} from 'react';
import {BarChart3,LockKeyhole,CalendarDays,RefreshCw,Send,Wallet} from 'lucide-react';
import {financeFailureMessage} from './commercialWorkspaceApi';
import {CohortFinancialPanel} from './CohortFinancialPanel';
import {financialScopeMessage,parseFinanceProfile,parseFoodLedgerAccess,readFinanceSource,type FinanceProfile} from './financeWorkspace';
type Period='day'|'week'|'month';
interface FinanceData {
 tenantId:string;unitId:string;generatedAt:string;
 coverage:string;source:string;
 window:{period:Period;timezone:string;startLocalDate:string;endLocalDate:string;startInclusive:string;endExclusive:string;asOf:string};
 metrics:{
  orderCount:number;grossSalesMinor:number;discountsMinor:number;netSalesMinor:number;
  confirmedReceiptsMinor:number;refundsMinor:number;netReceiptsMinor:number;
  pendingReceivablesMinor:number;averageTicketMinor:number;
  processingFeesMinor:number|null;feeCoverage:string;platformAICostsIncluded:boolean;
  ranking:Array<{catalogItemId:string;name:string;quantity:number;grossItemSalesMinor:number}>;
 };
 reconciliation:{orders:number;events:number;distinctPayments:number;verifiedEvents:number;errors:number};
}
interface Answer {answer:string;source:'DETERMINISTIC_LEDGER';metric:string;snapshot:FinanceData;}
interface FinancePrefs {tenantId:string;unitId:string;version:number;weekStartsOn:number;}
const money=(minor:number)=>new Intl.NumberFormat('pt-BR',{
 style:'currency',currency:'BRL',
}).format(minor/100);
function validUnit(unit:string):boolean{return /^[A-Za-z0-9_-]{1,96}$/.test(unit);}
function api(tenantId:string,unitId:string,suffix:string,init?:RequestInit){
 return fetch('/api/finance/units/'+encodeURIComponent(unitId)+suffix,{
  ...init,credentials:'same-origin',
  headers:{'x-tenant-id':tenantId,...(init?.headers??{})},
 });
}
function FoodLedgerPanel({tenantId,unitId,role}:{tenantId:string;unitId:string;role:string}){
 const [period,setPeriod]=useState<Period>('day');
 const [snapshot,setSnapshot]=useState<FinanceData|null>(null);
 const [prefs,setPrefs]=useState<FinancePrefs|null>(null);
 const [question,setQuestion]=useState('');
 const [answer,setAnswer]=useState<Answer|null>(null);
 const [pending,setPending]=useState(false);
 const [queryPending,setQueryPending]=useState(false);
 const [settingsPending,setSettingsPending]=useState(false),[reload,setReload]=useState(0);
 const queryEpoch=useRef(0),questionController=useRef<AbortController|null>(null),settingsController=useRef<AbortController|null>(null);
 useEffect(()=>()=>{questionController.current?.abort();settingsController.current?.abort();},[]);
 const [error,setError]=useState<string|null>(null);
 const admin=role==='OWNER'||role==='ADMIN';
 useEffect(()=>{
  queryEpoch.current++;
  questionController.current?.abort();setQueryPending(false);
  if(!admin||!validUnit(unitId))return;
  const ctrl=new AbortController();
  setSnapshot(null);setPrefs(null);setAnswer(null);setError(null);setPending(true);
  Promise.all([
   api(tenantId,unitId,'/snapshot?period='+period,{signal:ctrl.signal}),
   api(tenantId,unitId,'/settings',{signal:ctrl.signal}),
  ]).then(async([report,settings])=>{
   const rp=await report.json() as {ok:boolean;data:FinanceData;error?:{code?:string}};
   const sp=await settings.json() as {ok:boolean;data:FinancePrefs;error?:{code?:string}};
   if(!report.ok||!rp.ok)throw new Error(financeFailureMessage(rp.error?.code));
   if(!settings.ok||!sp.ok)throw new Error(financeFailureMessage(sp.error?.code));
   if(rp.data?.tenantId!==tenantId||rp.data.unitId!==unitId||rp.data.source!=='CANONICAL_ORDERS_AND_TRANSACTIONAL_PAYMENT_OUTBOX'||rp.data.coverage!=='T03_T04_ORDER_PAYMENTS_ONLY'||rp.data.window?.period!==period||
      sp.data?.tenantId!==tenantId||sp.data.unitId!==unitId||!Number.isSafeInteger(sp.data.version)||sp.data.version<0||!Number.isInteger(sp.data.weekStartsOn)||sp.data.weekStartsOn<0||sp.data.weekStartsOn>6)
    throw new Error(financeFailureMessage('FINANCE_SCOPE_VIOLATION'));
   if(ctrl.signal.aborted)return;
   setSnapshot(rp.data);setPrefs(sp.data);
  }).catch((e:unknown)=>{
   if(!ctrl.signal.aborted){
    const safeCodes=['CAPABILITY_EXECUTION_NOT_AUTHORIZED','FINANCE_BUSINESS_PROFILE_REQUIRED','FINANCE_SOURCE_LIMIT_EXCEEDED','FINANCE_SCOPE_VIOLATION','TENANT_ACCESS_DENIED'];
    const safeMessages=safeCodes.map(financeFailureMessage);
    setError(e instanceof Error&&safeMessages.includes(e.message)?e.message:financeFailureMessage(undefined));
   }
  }).finally(()=>{if(!ctrl.signal.aborted)setPending(false);});
  return ()=>ctrl.abort();
 },[admin,tenantId,unitId,period,reload]);
 if(!admin)return null;
 async function sendQuestion(e:FormEvent){
  e.preventDefault();
  if(!validUnit(unitId)||!snapshot||pending||settingsPending||question.trim().length<4||queryPending||questionController.current)return;
  const epoch=++queryEpoch.current,ctrl=new AbortController();questionController.current=ctrl;
  setAnswer(null);setQueryPending(true);setError(null);
  try{
   const response=await api(tenantId,unitId,'/ask',{
    method:'POST',signal:ctrl.signal,headers:{'content-type':'application/json'},
    body:JSON.stringify({question,period}),
   });
   if(!response.ok)throw new Error('Consulta indisponível.');
   const result=await response.json() as {ok:boolean;data:Answer};
   if(!result.ok||result.data?.source!=='DETERMINISTIC_LEDGER'||result.data.snapshot?.tenantId!==tenantId||result.data.snapshot.unitId!==unitId||result.data.snapshot.source!=='CANONICAL_ORDERS_AND_TRANSACTIONAL_PAYMENT_OUTBOX'||result.data.snapshot.coverage!=='T03_T04_ORDER_PAYMENTS_ONLY')
    throw new Error('Resultado sem evidência financeira.');
   if(!ctrl.signal.aborted&&queryEpoch.current===epoch)setAnswer(result.data);
  }catch{
   if(!ctrl.signal.aborted&&queryEpoch.current===epoch)setError('Não foi possível responder com dados financeiros verificados.');
  }finally{
   if(questionController.current===ctrl)questionController.current=null;
   if(!ctrl.signal.aborted&&queryEpoch.current===epoch)setQueryPending(false);
  }
 }
 async function setWeekStart(value:number){
  if(!prefs||pending||settingsController.current||settingsPending)return;
  const ctrl=new AbortController();settingsController.current=ctrl;setSettingsPending(true);
  queryEpoch.current++;questionController.current?.abort();setQueryPending(false);
  setAnswer(null);setSnapshot(null);setError(null);
  try{
   const response=await api(tenantId,unitId,'/settings',{
    method:'PUT',signal:ctrl.signal,headers:{'content-type':'application/json'},
    body:JSON.stringify({expectedVersion:prefs.version,weekStartsOn:value}),
   });
   if(!response.ok)throw new Error('Falha ao atualizar.');
   const data=await response.json() as {ok:boolean;data:FinancePrefs};
   if(!data.ok||data.data?.tenantId!==tenantId||data.data.unitId!==unitId||data.data.version!==prefs.version+1||data.data.weekStartsOn!==value)throw new Error('Falha ao atualizar.');
   if(!ctrl.signal.aborted){setPrefs(data.data);setReload(n=>n+1);}
  }catch{if(!ctrl.signal.aborted){setPrefs(null);setError('A preferência não pôde ser confirmada. Atualize antes de consultar novamente.');}}
  finally{if(settingsController.current===ctrl)settingsController.current=null;if(!ctrl.signal.aborted)setSettingsPending(false);}
 }
 return (
  <section className="mt-6 rounded-3xl border border-slate-700/80 bg-slate-900/70 p-5 sm:p-6" aria-label="Painel financeiro administrativo">
   <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
    <div>
     <div className="flex items-center gap-2 text-emerald-300 text-xs font-semibold uppercase tracking-widest">
      <LockKeyhole className="h-4 w-4"/> Acesso financeiro restrito
     </div>
     <h2 className="mt-2 flex items-center gap-2 text-xl font-semibold text-white">
      <BarChart3 className="h-5 w-5 text-emerald-400"/> Pedidos e recebimentos — alimentação
     </h2>
     <p className="mt-1 max-w-xl text-sm text-slate-400">
      Indicadores de pedidos e pagamentos confirmados, calculados no servidor. Valores não são lucro nem extrato bancário.
     </p>
    </div>

   </header>
   <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
    <div className="flex gap-2">
     {(['day','week','month'] as Period[]).map(p=>
      <button type="button" key={p} disabled={settingsPending} onClick={()=>{if(period!==p){setSnapshot(null);setPrefs(null);setAnswer(null);setPeriod(p);}else{setSnapshot(null);setReload(n=>n+1);}}}
       aria-pressed={p===period}
       className={'rounded-lg px-3 py-2 text-sm '+(p===period?
        'bg-emerald-500 text-slate-950 font-semibold':'bg-slate-800 text-slate-300')}>
       {p==='day'?'Hoje':p==='week'?'Semana':'Mês'}
      </button>)}
    </div>
    {prefs&&<label className="text-xs text-slate-400 flex items-center gap-2">
     <CalendarDays className="h-4 w-4"/> Início da semana
     <select value={prefs.weekStartsOn} disabled={pending||settingsPending} onChange={e=>void setWeekStart(Number(e.target.value))}
      className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-white">
      <option value={1}>Segunda-feira</option><option value={0}>Domingo</option>
     </select>
    </label>}
   </div>
   {(pending||settingsPending)&&<p className="mt-4 flex items-center gap-2 text-sm text-slate-400">
    <RefreshCw className="h-4 w-4 animate-spin"/> Consultando fonte financeira...
   </p>}
   {error&&<p className="mt-4 rounded-lg border border-rose-700/40 bg-rose-950/30 p-3 text-sm text-rose-300">
    {error}
   </p>}
   {snapshot&&snapshot.window.period===period&&!settingsPending&&<>
    <p className="mt-4 text-xs text-slate-500">
     {snapshot.window.timezone} · {snapshot.window.startLocalDate} a {snapshot.window.endLocalDate} (fim exclusivo).
    </p>
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
     {[
      ['Vendas brutas',money(snapshot.metrics.grossSalesMinor)],
      ['Vendas após descontos',money(snapshot.metrics.netSalesMinor)],
      ['Recebimentos confirmados',money(snapshot.metrics.confirmedReceiptsMinor)],
      ['Recebimentos após estornos',money(snapshot.metrics.netReceiptsMinor)],
      ['Estornos',money(snapshot.metrics.refundsMinor)],
      ['A receber nos pedidos',money(snapshot.metrics.pendingReceivablesMinor)],
      ['Ticket médio',money(snapshot.metrics.averageTicketMinor)],
      ['Pedidos confirmados',String(snapshot.metrics.orderCount)],
     ].map(([name,value])=><article key={name}
      className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
      <div className="text-lg font-bold text-slate-100">{value}</div>
      <div className="mt-1 text-xs text-slate-500">{name}</div>
     </article>)}
    </div>
    <div className="mt-4 grid gap-4 md:grid-cols-2">
     <article className="rounded-xl border border-slate-800 p-4">
      <h3 className="font-medium text-white">Produtos mais vendidos</h3>
      {snapshot.metrics.ranking.length===0?
       <p className="mt-2 text-sm text-slate-500">Sem produtos no período.</p>:
       <ol className="mt-2 space-y-2">
        {snapshot.metrics.ranking.slice(0,5).map(item=>
         <li key={item.catalogItemId} className="flex justify-between gap-3 text-sm text-slate-300">
          <span className="truncate">{item.name}</span>
          <span className="shrink-0">{item.quantity} un.</span>
         </li>)}
       </ol>}
     </article>
     <article className="rounded-xl border border-slate-800 p-4">
      <h3 className="flex items-center gap-2 font-medium text-white"><Wallet className="h-4 w-4"/> Qualidade dos números</h3>
      <p className="mt-2 text-sm text-slate-400">Reconciliação de {snapshot.reconciliation.orders} pedidos e {snapshot.reconciliation.events} eventos transacionais.</p>
      <p className="mt-2 text-sm text-amber-300">Taxas bancárias não verificadas: valor indisponível, não zero.</p>
      <p className="mt-2 text-xs text-slate-500">Custos de IA da FM Tecnologia não são custos do estabelecimento.</p>
      <p className="mt-2 text-xs text-slate-500">Cobertura atual: pedidos do Order Engine T03/T04. Cotações legadas sem unidade financeira atribuível não integram estes totais.</p>
     </article>
    </div>
   </>}
   <form onSubmit={e=>void sendQuestion(e)} className="mt-5 rounded-xl border border-slate-700 bg-slate-950/40 p-4">
    <label className="block text-sm font-medium text-white" htmlFor="finance-question">
     Pergunte sobre suas vendas
    </label>
    <p className="mt-1 text-xs text-slate-500">
     Ex.: Quanto vendi hoje? Quanto recebi este mês? Qual o ticket médio? Quais produtos mais vendidos?
    </p>
    <div className="mt-3 flex gap-2">
     <input id="finance-question" value={question} onChange={e=>setQuestion(e.target.value)}
      maxLength={260} className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
      placeholder="Digite sua pergunta" />
     <button disabled={!snapshot||pending||settingsPending||queryPending||question.trim().length<4} type="submit"
      className="rounded-lg bg-emerald-500 px-4 text-slate-950 disabled:opacity-40">
      <Send className="h-4 w-4"/>
     </button>
    </div>
    {answer&&<p role="status" className="mt-3 rounded-lg bg-slate-900 p-3 text-sm text-slate-200">
     {answer.answer}
    </p>}
   </form>
  </section>
 );
}

const sectors:Record<FinanceProfile['vertical'],string>={FOOD_SERVICE:'Alimentação',RETAIL:'Varejo',SERVICES:'Serviços',BEAUTY:'Beleza',HEALTH_SERVICE:'Saúde',OTHER:'Outros segmentos'};
function FinancialUnit({tenantId,unitId,role}:{tenantId:string;unitId:string;role:string}){
 const [profile,setProfile]=useState<FinanceProfile|null>(null),[foodAccess,setFoodAccess]=useState(false),[pending,setPending]=useState(true),[error,setError]=useState(''),[reload,setReload]=useState(0);
 useEffect(()=>{
  const controller=new AbortController(),scope={tenantId,unitId};
  setProfile(null);setFoodAccess(false);setPending(true);setError('');
  (async()=>{
   const verified=parseFinanceProfile(await readFinanceSource(scope,'profile',controller.signal),scope);
   if(!verified){if(!controller.signal.aborted)setError('Cadastre um perfil vigente para esta unidade em Empresa e módulos.');return;}
   const allowed=verified.vertical==='FOOD_SERVICE'?
    parseFoodLedgerAccess(await readFinanceSource(scope,'foodAccess',controller.signal),scope):false;
   if(!controller.signal.aborted){setProfile(verified);setFoodAccess(allowed);}
  })().catch(e=>{if(!controller.signal.aborted)setError(financialScopeMessage(e));})
   .finally(()=>{if(!controller.signal.aborted)setPending(false);});
  return()=>controller.abort();
 },[tenantId,unitId,reload]);
 return <div className="mt-4 space-y-4">
  <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={pending} className="min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm text-white disabled:opacity-50" onClick={()=>{setProfile(null);setFoodAccess(false);setReload(n=>n+1);}}>Atualizar unidade</button>
   {profile&&<p className="text-sm text-slate-300">Segmento: {sectors[profile.vertical]} · {profile.mode==='NATIVE_OPERATIONS'?'Operação nativa':'Operação integrada'}</p>}</div>
  {pending&&<p role="status" className="text-sm text-slate-300">Verificando perfil e permissões da unidade...</p>}
  {error&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{error}</p>}
  {profile&&<>{profile.vertical==='FOOD_SERVICE'&&(foodAccess?<FoodLedgerPanel tenantId={tenantId} unitId={unitId} role={role}/>:<p className="rounded-lg border border-amber-700 p-3 text-sm text-amber-200">O ledger T05 não está autorizado para esta unidade. Confira os módulos e a assinatura. Os indicadores T12 abaixo não substituem o ledger de recebimentos.</p>)}
   <CohortFinancialPanel profile={profile}/></>}
 </div>;
}
export function FinancialPanel({tenantId,role}:{tenantId:string;role:string}){
 const [unitDraft,setUnitDraft]=useState('main'),[unitId,setUnitId]=useState('main'),[notice,setNotice]=useState('');
 if(role!=='OWNER'&&role!=='ADMIN')return null;
 return <section className="mt-6 rounded-3xl border border-slate-700 bg-slate-900/70 p-5 sm:p-6" aria-label="Painel financeiro administrativo">
  <header className="flex flex-wrap items-start justify-between gap-4">
   <div><div className="flex items-center gap-2 text-sm font-semibold text-emerald-300"><LockKeyhole className="h-4 w-4"/> Acesso financeiro restrito</div>
   <h2 className="mt-2 text-xl font-semibold text-white">Gestão financeira comercial</h2>
   <p className="mt-1 max-w-xl text-sm text-slate-300">Fontes verificadas por empresa, unidade e segmento. Recebimentos, vendas e valores de serviços não são somados indiscriminadamente.</p></div>
   <form className="flex items-end gap-2" onSubmit={e=>{e.preventDefault();const next=unitDraft.trim();if(!validUnit(next)){setNotice('Unidade inválida.');return;}setNotice('');setUnitId(next);}}>
    <label className="text-sm text-slate-300">Unidade<input value={unitDraft} maxLength={96} onChange={e=>setUnitDraft(e.target.value)} className="mt-1 block w-32 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-white"/></label>
    <button type="submit" className="min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm text-white">Selecionar</button></form>
  </header>
  {notice&&<p role="alert" className="mt-2 text-sm text-rose-200">{notice}</p>}
  <FinancialUnit key={JSON.stringify([tenantId,unitId,role])} tenantId={tenantId} unitId={unitId} role={role}/>
 </section>;
}
