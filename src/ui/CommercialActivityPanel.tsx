import {useEffect,useState} from 'react';
import {commercialError} from './commercialWorkspaceApi';
import {readActivity,readActivityMessages,type ActivityKind,type ActivityMessage,type ActivityRow} from './activityWorkspace';

const panel='rounded-2xl border border-slate-700 bg-slate-900/70 p-4 sm:p-5 space-y-4';
const button='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-emerald-400';
const labels:Record<ActivityKind,string>={conversations:'Conversas',followups:'Retornos programados',recovery:'Recuperação de vendas'};
const date=(value:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
const pageSize=25;
type State<T>={kind:'loading'}|{kind:'error';message:string}|{kind:'ready';rows:T[]};
function errorMessage(e:unknown){return commercialError(e instanceof Error?e.message:undefined);}
function History({tenantId,conversation}:{tenantId:string;conversation:ActivityRow}){
 const [state,setState]=useState<State<ActivityMessage>>({kind:'loading'}),[reload,setReload]=useState(0),[page,setPage]=useState(0);
 useEffect(()=>{
  const c=new AbortController();setState({kind:'loading'});setPage(0);
  readActivityMessages(tenantId,conversation,c.signal).then(rows=>{
   if(!c.signal.aborted){setState({kind:'ready',rows});setPage(Math.max(0,Math.ceil(rows.length/pageSize)-1));}
  }).catch(e=>{if(!c.signal.aborted)setState({kind:'error',message:errorMessage(e)});});
  return()=>c.abort();
 },[tenantId,conversation.id,conversation.customerId,reload]);
 return <section className={panel} aria-label="Histórico de mensagens">
  <header className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="text-lg font-semibold text-white">{conversation.customerName}</h3><p className="text-sm text-slate-300">{conversation.summary} · {conversation.status}</p></div><button type="button" className={button} disabled={state.kind==='loading'} onClick={()=>{setState({kind:'loading'});setReload(n=>n+1);}}>Atualizar histórico</button></header>
  {state.kind==='loading'&&<p role="status" className="text-sm text-slate-300">Consultando mensagens...</p>}
  {state.kind==='error'&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{state.message}</p>}
  {state.kind==='ready'&&<>
   {state.rows.length===0?<p className="text-sm text-slate-300">Nenhuma mensagem registrada nesta conversa.</p>:<>
    <p className="text-sm text-slate-300">{state.rows.length} mensagens registradas. Horários locais do dispositivo.</p>
    <div className="space-y-2">{state.rows.slice(page*pageSize,(page+1)*pageSize).map(m=><article key={m.id} className={'rounded-xl border border-slate-700 p-3 '+(m.direction==='INBOUND'?'bg-slate-950':'bg-emerald-950/30')}>
     <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-300"><span>{m.direction==='INBOUND'?'Recebida':'Enviada'} · {m.sender} · {m.type}</span><time dateTime={m.occurredAt}>{date(m.occurredAt)}</time></div>
     {m.text&&<p className="mt-2 whitespace-pre-wrap break-words text-sm text-white">{m.text}</p>}
     {m.type!=='Texto'&&<p className="mt-2 text-sm text-slate-400">Anexo registrado. Visualização de mídia ainda não disponibilizada.</p>}
    </article>)}</div>
    <Pager page={page} count={state.rows.length} onChange={setPage}/>
   </>}
  </>}
  <p className="text-sm text-amber-200">Consulta de histórico. O envio de mensagens e a transferência operacional ainda não estão liberados neste painel.</p>
 </section>;
}
function Pager({page,count,onChange}:{page:number;count:number;onChange:(page:number)=>void}){
 const pages=Math.ceil(count/pageSize);
 if(pages<=1)return null;
 return <div className="flex flex-wrap items-center gap-2"><button type="button" className={button} disabled={page<=0} onClick={()=>onChange(page-1)}>Anterior</button><span className="text-sm text-slate-300">Página {page+1} de {pages}</span><button type="button" className={button} disabled={page+1>=pages} onClick={()=>onChange(page+1)}>Próxima</button></div>;
}
function ActivityList({tenantId,kind}:{tenantId:string;kind:ActivityKind}){
 const [state,setState]=useState<State<ActivityRow>>({kind:'loading'}),[reload,setReload]=useState(0),[selected,setSelected]=useState<string|null>(null),[search,setSearch]=useState(''),[page,setPage]=useState(0);
 useEffect(()=>{
  const c=new AbortController();setState({kind:'loading'});setSelected(null);setPage(0);
  readActivity(kind,tenantId,c.signal).then(rows=>{if(!c.signal.aborted)setState({kind:'ready',rows});})
   .catch(e=>{if(!c.signal.aborted)setState({kind:'error',message:errorMessage(e)});});
  return()=>c.abort();
 },[tenantId,kind,reload]);
 const rows=state.kind==='ready'?state.rows:[],filtered=rows.filter(r=>r.customerName.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')));
 const conversation=kind==='conversations'?rows.find(r=>r.id===selected):undefined;
 return <div className="space-y-4">
  <section className={panel} aria-label={labels[kind]}>
   <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold text-white">{labels[kind]}</h3><button className={button} type="button" disabled={state.kind==='loading'} onClick={()=>{setState({kind:'loading'});setSelected(null);setReload(n=>n+1);}}>Atualizar registros</button></header>
   {state.kind==='loading'&&<p role="status" className="text-sm text-slate-300">Consultando registros da empresa...</p>}
   {state.kind==='error'&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{state.message}</p>}
   {state.kind==='ready'&&<>
    <p className="text-sm text-slate-300">{rows.length} registros na empresa.</p>
    <label className="block text-sm text-slate-300">Buscar pelo nome do cliente<input className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-white" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);setSelected(null);}}/></label>
    {filtered.length===0?<p className="text-sm text-slate-300">{rows.length===0?'Nenhum registro encontrado nesta fonte.':'Nenhum resultado para esta busca.'}</p>:<div className="space-y-2">
     {filtered.slice(page*pageSize,(page+1)*pageSize).map(r=><article key={r.id} className="rounded-xl border border-slate-700 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><h4 className="font-semibold text-white">{r.customerName}</h4><p className="mt-1 text-sm text-slate-300">{r.status} · <time dateTime={r.date}>{date(r.date)}</time></p></div>
       {kind==='conversations'&&<button type="button" className={button} aria-pressed={selected===r.id} onClick={()=>setSelected(r.id)}>Ver conversa</button>}</div>
      <p className="mt-2 break-words text-sm text-slate-200">{r.summary}</p>
     </article>)}</div>}
    <Pager page={page} count={filtered.length} onChange={p=>{setPage(p);setSelected(null);}}/>
   </>}
  </section>
  {conversation&&<History key={JSON.stringify([tenantId,conversation.id,conversation.customerId])} tenantId={tenantId} conversation={conversation}/>}
 </div>;
}
function ScopedActivity({tenantId}:{tenantId:string}){
 const [kind,setKind]=useState<ActivityKind>('conversations');
 return <section className="space-y-4" aria-label="Central de atendimentos">
  <header className={panel}><h2 className="text-xl font-bold text-white">Atendimentos e retornos</h2>
   <p className="text-sm text-slate-300">Histórico e acompanhamento comercial da empresa selecionada. Os contratos atuais são por empresa, não por unidade.</p>
   <p className="text-sm text-amber-200">Nesta versão, a consulta não cria ações, envia mensagens ou aciona atendimento automático.</p>
   <div className="flex flex-wrap gap-2" aria-label="Tipo de acompanhamento">
    {(Object.keys(labels) as ActivityKind[]).map(k=><button key={k} type="button" className={button+(kind===k?' bg-emerald-700':'')} aria-pressed={kind===k} onClick={()=>setKind(k)}>{labels[k]}</button>)}
   </div>
  </header>
  <ActivityList key={kind} tenantId={tenantId} kind={kind}/>
 </section>;
}
export function CommercialActivityPanel({tenantId,role}:{tenantId:string;role:string}){
 if(!tenantId||(role!=='OWNER'&&role!=='ADMIN'))return null;
 return <ScopedActivity key={JSON.stringify([tenantId,role])} tenantId={tenantId}/>;
}
