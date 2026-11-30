import {useEffect,useState} from 'react';
import type {FinancePeriod} from '../finance/model';
import {cohortSections,financialScopeMessage,parseCohortReport,readFinanceSource,type CohortReport,type FinanceProfile} from './financeWorkspace';

const money=(minor:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(minor/100);
const button='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm text-white disabled:opacity-50';
export function CohortFinancialPanel({profile}:{profile:FinanceProfile}){
 const [period,setPeriod]=useState<FinancePeriod>('day'),[report,setReport]=useState<CohortReport|null>(null),[error,setError]=useState(''),[pending,setPending]=useState(true),[reload,setReload]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  setReport(null);setError('');setPending(true);
  readFinanceSource(profile,'cohort',controller.signal,period)
   .then(value=>parseCohortReport(value,profile,period))
   .then(next=>{if(!controller.signal.aborted)setReport(next);})
   .catch(error=>{if(!controller.signal.aborted)setError(financialScopeMessage(error));})
   .finally(()=>{if(!controller.signal.aborted)setPending(false);});
  return()=>controller.abort();
 },[profile,period,reload]);
 const verified=report?.window.period===period?report:null;
 const sections=verified?cohortSections(verified):[];
 return <section className="rounded-2xl border border-slate-700 bg-slate-950/40 p-4 space-y-4" aria-label="Relatório financeiro por segmento">
  <header><h3 className="text-lg font-semibold text-white">Indicadores comerciais por segmento</h3>
   <p className="mt-1 text-sm text-slate-300">Fonte T12: pedidos criados e agendamentos com início no período, avaliados no estado atual. Não é fluxo de caixa histórico, lucro ou informação de sistemas externos.</p></header>
  <div className="flex flex-wrap gap-2">
   {(['day','week','month'] as FinancePeriod[]).map(p=><button key={p} type="button" aria-pressed={period===p} className={button+(period===p?' bg-emerald-700':'')} onClick={()=>{setReport(null);setError('');setPeriod(p);if(period===p)setReload(n=>n+1);}}>{p==='day'?'Hoje':p==='week'?'Semana':'Mês'}</button>)}
   <button type="button" className={button} disabled={pending} onClick={()=>{setReport(null);setReload(n=>n+1);}}>Atualizar</button>
  </div>
  {pending&&<p role="status" className="text-sm text-slate-300">Consultando fontes da unidade...</p>}
  {error&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{error}</p>}
  {verified&&<>
   <p className="text-sm text-slate-300">Plano: {verified.plan?.code??'Sem assinatura ativa'} · {verified.window.startLocalDate} a {verified.window.endLocalDate} (fim exclusivo) · {verified.window.timezone}</p>
   {profile.vertical==='OTHER'&&<p className="rounded-lg border border-amber-700 p-3 text-sm text-amber-200">O segmento geral não possui ledger financeiro por unidade certificado. Cotações e pagamentos legados sem vínculo canônico com a unidade não integram estes números. Não há total geral disponível; isso não significa saldo zero.</p>}
   {sections.map(section=><article key={section.id} className="rounded-xl border border-slate-700 p-4 space-y-3">
    <h4 className="font-semibold text-white">{section.title}</h4><p className="text-sm text-slate-300">{section.description}</p>
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{section.items.map(item=><div key={item.label} className="rounded-lg bg-slate-900 p-3"><div className="text-xl font-bold text-white">{item.kind==='money'?money(item.value):item.value}</div><div className="mt-1 text-sm text-slate-300">{item.label}</div></div>)}</div>
   </article>)}
   {sections.length===0&&<p className="text-sm text-slate-300">Nenhum registro das fontes T12 cobertas neste período. Outros recebimentos permanecem fora desta cobertura.</p>}
   <p className="text-sm text-amber-200">Taxas bancárias e liquidação não comprovadas permanecem indisponíveis. Custos de IA da plataforma não compõem os números do estabelecimento.</p>
  </>}
 </section>;
}
