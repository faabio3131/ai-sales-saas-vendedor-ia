import {useEffect,useState,type FormEvent} from 'react';
import type {FinancePeriod} from '../finance/model';
import type {HorizontalReport,HorizontalAnswer,HorizontalDomain} from '../finance/horizontalModel';
import {parseHorizontalReport,parseHorizontalAnswer,readHorizontal,type FinanceProfile} from './financeWorkspace';
const names:Record<HorizontalDomain,string>={ORDER_PAYMENT:'Pedidos de alimentação',QUOTE_PAYMENT:'Pagamentos de cotações',RETAIL:'Varejo',BOOKING_DEPOSIT:'Depósitos de serviços'};
const money=(v:number|null)=>v===null?'Indisponível':new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(v/100);
const button='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm text-white disabled:opacity-50';
export function HorizontalFinancialPanel({profile}:{profile:FinanceProfile}){
 const [open,setOpen]=useState(false),[period,setPeriod]=useState<FinancePeriod>('day'),[reload,setReload]=useState(0);
 const [report,setReport]=useState<HorizontalReport|null>(null),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const [question,setQuestion]=useState(''),[submitted,setSubmitted]=useState<string|null>(null),[answer,setAnswer]=useState<HorizontalAnswer|null>(null);
 const [queryPending,setQueryPending]=useState(false);
 useEffect(()=>{
  if(!open)return;
  const c=new AbortController();setPending(true);setReport(null);setAnswer(null);setSubmitted(null);setError('');
  readHorizontal(profile,c.signal,period).then(v=>parseHorizontalReport(v,profile,period))
   .then(v=>{if(!c.signal.aborted)setReport(v);})
   .catch((e:unknown)=>{if(!c.signal.aborted)setError(e instanceof Error&&e.message==='HORIZONTAL_FINANCE_READ_DISABLED'?'Consulta horizontal suspensa. Os relatórios autorizados anteriores continuam disponíveis.':e instanceof Error&&e.message==='HORIZONTAL_FINANCE_CAPACITY'?'A reconstrução ultrapassou o limite seguro. Nenhum total parcial foi exibido.':'Ledger horizontal indisponível. Confira as permissões e a reconciliação das fontes.');})
   .finally(()=>{if(!c.signal.aborted)setPending(false);});
  return()=>c.abort();
 },[profile,open,period,reload]);
 useEffect(()=>{
  if(!open||!submitted||!report)return;
  const c=new AbortController();setQueryPending(true);setAnswer(null);
  readHorizontal(profile,c.signal,period,submitted).then(v=>parseHorizontalAnswer(v,profile,submitted))
   .then(v=>{if(!c.signal.aborted)setAnswer(v);})
   .catch((e:unknown)=>{if(!c.signal.aborted){
    if(e instanceof Error&&['HORIZONTAL_FINANCE_READ_DISABLED','HORIZONTAL_FINANCE_CAPACITY','FINANCE_AUTH_DENIED'].includes(e.message)){
     setReport(null);setSubmitted(null);setError('Consulta horizontal indisponível. Nenhum valor anterior será reapresentado como resultado atual.');
    }else setError('Consulta indisponível. Use uma pergunta sobre recebimentos, registros manuais, estornos ou taxas.');
   }})
   .finally(()=>{if(!c.signal.aborted){setQueryPending(false);}});
  return()=>{c.abort();setQueryPending(false);};
 },[profile,open,period,submitted,report]);
 const refresh=(p:FinancePeriod)=>{setReport(null);setAnswer(null);setSubmitted(null);setError('');if(period===p)setReload(n=>n+1);else setPeriod(p);};
 function ask(e:FormEvent){e.preventDefault();if(!report||queryPending||pending||question.trim().length<4)return;setError('');setAnswer(null);setSubmitted(question);}
 return <section aria-label="Ledger financeiro horizontal" className="rounded-2xl border border-slate-700 bg-slate-950/40 p-4 space-y-4">
  <header><h3 className="text-lg font-semibold text-white">Ledger financeiro horizontal</h3>
   <p className="mt-1 text-sm text-slate-300">Leitura paralela das fontes internas da unidade. Não substitui o T05 nem representa extrato bancário ou lucro.</p></header>
  {!open?<button type="button" className={button} onClick={()=>setOpen(true)}>Consultar ledger horizontal</button>:<>
   <div className="flex flex-wrap gap-2">{(['day','week','month'] as FinancePeriod[]).map(p=><button key={p} type="button" aria-pressed={period===p} className={button+(period===p?' bg-emerald-700':'')} onClick={()=>refresh(p)}>{p==='day'?'Hoje':p==='week'?'Semana':'Mês'}</button>)}
    <button className={button} type="button" disabled={pending} onClick={()=>refresh(period)}>Reconciliar</button>
    <button className={button} type="button" onClick={()=>{setOpen(false);setReport(null);setAnswer(null);setSubmitted(null);setError('');}}>Fechar consulta</button></div>
   {pending&&<p role="status" className="text-sm text-slate-300">Reconstruindo evidências financeiras...</p>}
   {error&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{error}</p>}
   {report&&report.window.period===period&&<>
    <p className="text-sm text-slate-300">{report.window.startLocalDate} a {report.window.endLocalDate} (fim exclusivo) · {report.window.timezone}</p>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[
     ['Recebimentos PSP',report.totals?.pspReceiptsMinor??null],['Registros manuais',report.totals?.manualReceiptsMinor??null],
     ['Estornos PSP',report.totals?.refundsMinor??null],['Recebimentos após estornos',report.totals?.netReceiptsMinor??null]
    ].map(([name,value])=><article key={String(name)} className="rounded-xl bg-slate-900 p-3"><h4 className="text-sm text-slate-300">{name}</h4><p className="mt-1 text-lg font-semibold text-white">{money(value as number|null)}</p></article>)}</div>
    <p className="text-xs text-slate-300">Somente fontes habilitadas e reconciliadas. {report.legacyPaymentsExcluded} pagamento(s) legado(s) sem unidade atribuída na empresa; {report.unitReviewCount} apontamento(s) de revisão nesta unidade. Taxas e dados externos: indisponíveis.</p>
    <div className="space-y-2">{report.domains.map(d=><article key={d.domain} className="rounded-lg border border-slate-700 p-3">
     <h4 className="font-medium text-white">{names[d.domain]}</h4>
     {d.amounts?<p className="text-sm text-slate-300">PSP {money(d.amounts.pspReceiptsMinor)} · Manual {money(d.amounts.manualReceiptsMinor)} · Estornos {money(d.amounts.refundsMinor)} · {d.eventCount} evento(s)</p>:
      <p className="text-sm text-amber-200">{d.status==='NOT_ENABLED'?'Fonte não habilitada':'Requer reconciliação — valores indisponíveis'}</p>}
    </article>)}</div>
    <p className="text-sm text-slate-300">Paridade T05: {report.foodParity==='MATCH'?'Conferida para o período':report.foodParity==='NOT_APPLICABLE'?'Não aplicável':'Revisão necessária'}.</p>
    {report.foodParityDetail.reason==='AMOUNTS_MISMATCH'&&report.foodParityDetail.differenceMinor&&<p role="alert" className="text-sm text-amber-200">Diferenças de reconciliação (horizontal menos T05, não são saldo): recebimentos {money(report.foodParityDetail.differenceMinor.confirmedReceiptsMinor)}, estornos {money(report.foodParityDetail.differenceMinor.refundsMinor)}, líquido {money(report.foodParityDetail.differenceMinor.netReceiptsMinor)}.</p>}
    {report.foodParity==='REVIEW_REQUIRED'&&report.foodParityDetail.reason!=='AMOUNTS_MISMATCH'&&<p className="text-sm text-amber-200">Não foi possível comprovar a equivalência de escopo, período e evidências. Consolidação indisponível.</p>}
    <form onSubmit={ask} className="space-y-2"><label className="block text-sm text-white" htmlFor="horizontal-question">Consulta financeira determinística</label>
     <div className="flex gap-2"><input id="horizontal-question" value={question} onChange={e=>{setQuestion(e.target.value);setSubmitted(null);setAnswer(null);}} maxLength={260} className="min-w-0 flex-1 rounded-lg border border-slate-600 bg-slate-900 p-3 text-white" placeholder="Quanto recebi este mês?"/>
      <button type="submit" className={button} disabled={pending||queryPending||question.trim().length<4||submitted===question}>Consultar</button></div>
     {queryPending&&<p role="status" className="text-sm text-slate-300">Consultando evidências...</p>}
     {answer&&<p role="status" className="text-sm text-white">Resultado ({answer.report.window.startLocalDate} a {answer.report.window.endLocalDate}, fim exclusivo): {money(answer.valueMinor)}. Cobertura interna, sem taxas bancárias verificadas.</p>}
    </form>
   </>}
  </>}
 </section>;
}
