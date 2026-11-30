import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useWorkspacePending,type WorkspacePendingRequests} from './workspacePending';
import {commercialError,isActivityRequestRejected} from './commercialWorkspaceApi';
import {changeActivityHandling,createActivityFollowup,detectActivityRecovery,followupSchedule,prepareActivityRecovery,readActivity,readActivityConversation,readActivityMedia,readActivityMessages,sendActivityMessage,updateActivityFollowup,type ActivityKind,type ActivityMedia,type ActivityMessage,type ActivityPage,type ActivityRow,type HandlingMode} from './activityWorkspace';

const panel='rounded-2xl border border-slate-700 bg-slate-900/70 p-4 sm:p-5 space-y-4';
const button='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-emerald-400';
const field='mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-white disabled:opacity-50';
const labels:Record<ActivityKind,string>={conversations:'Conversas',followups:'Retornos programados',recovery:'Recuperação de vendas'};
const date=(value:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
type State<T>={kind:'loading'}|{kind:'error';message:string}|{kind:'ready';data:ActivityPage<T>};
function errorMessage(e:unknown){return commercialError(e instanceof Error?e.message:undefined);}
function Alert({children}:{children:string}){return <p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{children}</p>;}
function useOperation(onSettled:()=>void){
 const active=useRef<AbortController|null>(null),errorCode=useRef<unknown>(undefined);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(action:(signal:AbortSignal)=>Promise<string|void>,success:string):Promise<boolean>{
  if(active.current)return false;
  const c=new AbortController();active.current=c;errorCode.current=undefined;setBusy(true);setError('');setNotice('');
  try{
   const result=await action(c.signal);if(c.signal.aborted)return false;
   setNotice(result??success);return true;
  }catch(e){if(!c.signal.aborted){errorCode.current=e instanceof Error?e.message:undefined;setError(errorMessage(e));}return false;}
  finally{if(!c.signal.aborted){active.current=null;setBusy(false);onSettled();}}
 }
 return {busy,error,notice,run,definiteRejection:()=>isActivityRequestRejected(errorCode.current)};
}
function Pager({index,hasNext,onPrevious,onNext,history=false,disabled=false}:{index:number;hasNext:boolean;onPrevious:()=>void;onNext:()=>void;history?:boolean;disabled?:boolean}){
 if(index===0&&!hasNext)return null;
 return <nav className="flex flex-wrap items-center gap-2" aria-label={history?'Páginas do histórico':'Páginas dos registros'}>
  <button type="button" className={button} disabled={disabled||index===0} onClick={onPrevious}>{history?'Mais recentes':'Página anterior'}</button>
  <span className="text-sm text-slate-300">Página {index+1}</span>
  <button type="button" className={button} disabled={disabled||!hasNext} onClick={onNext}>{history?'Mensagens anteriores':'Próxima página'}</button>
 </nav>;
}
function Media({tenantId,conversationId,message}:{tenantId:string;conversationId:string;message:ActivityMessage}){
 const active=useRef<AbortController|null>(null),urlRef=useRef<string|null>(null);
 const [state,setState]=useState<{kind:'idle'|'loading'}|{kind:'error';message:string}|{kind:'ready';media:ActivityMedia;url:string}>({kind:'idle'});
 useEffect(()=>()=>{active.current?.abort();if(urlRef.current)URL.revokeObjectURL(urlRef.current);},[]);
 async function open(){
  if(active.current)return;
  const c=new AbortController();active.current=c;setState({kind:'loading'});
  try{
   const media=await readActivityMedia(tenantId,conversationId,message.id,c.signal);if(c.signal.aborted)return;
   const url=URL.createObjectURL(new Blob([media.bytes as BlobPart],{type:media.contentType}));urlRef.current=url;setState({kind:'ready',media,url});
  }catch(e){if(!c.signal.aborted)setState({kind:'error',message:errorMessage(e)});}
  finally{if(!c.signal.aborted)active.current=null;}
 }
 return <div className="mt-3 space-y-2">
  {state.kind!=='ready'&&<button type="button" className={button} disabled={state.kind==='loading'} onClick={()=>void open()}>{state.kind==='loading'?'Consultando anexo...':'Abrir anexo'}</button>}
  {state.kind==='error'&&<Alert>{state.message}</Alert>}
  {state.kind==='ready'&&<>
   {state.media.contentType.startsWith('image/')&&<img className="max-h-96 max-w-full rounded-lg object-contain" src={state.url} alt={'Anexo de '+message.sender.toLocaleLowerCase('pt-BR')}/>}
   {state.media.contentType.startsWith('audio/')&&<audio className="w-full" controls preload="none" src={state.url} aria-label="Áudio da mensagem"/>}
   {state.media.contentType.startsWith('video/')&&<video className="max-h-96 w-full" controls preload="none" src={state.url} aria-label="Vídeo da mensagem"/>}
   <a className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm text-emerald-300 underline focus-visible:outline-2 focus-visible:outline-emerald-400" href={state.url} download={state.media.fileName}>Baixar {state.media.contentType==='application/pdf'?'documento':'anexo'}</a>
  </>}
 </div>;
}
type WorkspaceProps={tenantId:string;membershipId:string;pendingRequests:WorkspacePendingRequests};
function History({tenantId,conversation,membershipId,pendingRequests}:WorkspaceProps&{conversation:ActivityRow}){
 const [pendingSend,setPendingSend]=useWorkspacePending<{text:string;idempotencyKey:string}>(pendingRequests,{tenantId,membershipId,conversationId:conversation.id,journey:'conversation-send'});
 const [pendingFollowup,setPendingFollowup]=useWorkspacePending<{reason:string;scheduledAt:string;idempotencyKey:string}>(pendingRequests,{tenantId,membershipId,conversationId:conversation.id,journey:'followup-create'});
 const [state,setState]=useState<State<ActivityMessage>>({kind:'loading'}),[current,setCurrent]=useState(conversation),[reload,setReload]=useState(0),[cursors,setCursors]=useState<Array<string|null>>([null]);
 const [draft,setDraft]=useState(pendingSend?.text??'');
 const [reason,setReason]=useState(pendingFollowup?.reason??''),[schedule,setSchedule]=useState(pendingFollowup?.scheduledAt??''),[formError,setFormError]=useState('');
 const cursor=cursors.at(-1)??null;
 const refresh=()=>{setState({kind:'loading'});setReload(n=>n+1);};
 const operation=useOperation(refresh);
 useEffect(()=>{
  const c=new AbortController();setState({kind:'loading'});
  Promise.all([readActivityConversation(tenantId,conversation,c.signal),readActivityMessages(tenantId,conversation,c.signal,cursor)]).then(([record,data])=>{
   if(!c.signal.aborted){setCurrent(record);setState({kind:'ready',data});}
  }).catch(e=>{if(!c.signal.aborted)setState({kind:'error',message:errorMessage(e)});});
  return()=>c.abort();
 },[tenantId,conversation.id,conversation.customerId,conversation.customerName,reload,cursor]);
 const ready=state.kind==='ready'&&!operation.busy;
 async function handling(mode:HandlingMode){await operation.run(signal=>changeActivityHandling(tenantId,current,mode,signal),'Modo de atendimento atualizado.');}
 async function send(e:FormEvent){
  e.preventDefault();if(!ready)return;
  const input=pendingSend??{text:draft.trim(),idempotencyKey:crypto.randomUUID()};if(!input.text)return;
  setPendingSend(input);
  if(await operation.run(signal=>sendActivityMessage(tenantId,current,input.text,input.idempotencyKey,signal),'Mensagem enviada e registrada.')){setPendingSend(null);setDraft('');setCursors([null]);}
  else if(operation.definiteRejection())setPendingSend(null);
 }
 async function scheduleFollowup(e:FormEvent){
  e.preventDefault();if(!ready)return;setFormError('');
  let input=pendingFollowup;
  if(!input){try{input={reason:reason.trim(),scheduledAt:followupSchedule(schedule),idempotencyKey:crypto.randomUUID()};}catch(e){setFormError(errorMessage(e));return;}}
  if(!input.reason)return;setPendingFollowup(input);
  const request=input;
  if(await operation.run(signal=>createActivityFollowup(tenantId,current,request,signal),'Retorno agendado. Consulte a aba Retornos programados.')){setPendingFollowup(null);setReason('');setSchedule('');}
  else if(operation.definiteRejection())setPendingFollowup(null);
 }
 return <section className={panel} aria-label="Histórico de mensagens">
  <header className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="break-words text-lg font-semibold text-white">{current.customerName}</h3><p className="text-sm text-slate-300">{current.summary} · {current.status}</p></div><button type="button" className={button} disabled={state.kind==='loading'||operation.busy} onClick={refresh}>Atualizar histórico</button></header>
  {operation.error&&<Alert>{operation.error}</Alert>}
  {operation.notice&&<p role="status" className="text-sm text-emerald-200">{operation.notice}</p>}
  {operation.busy&&<p role="status" className="text-sm text-slate-300">Confirmando operação...</p>}
  {state.kind==='loading'&&<p role="status" className="text-sm text-slate-300">Consultando mensagens...</p>}
  {state.kind==='error'&&<Alert>{state.message}</Alert>}
  {state.kind==='ready'&&<>
   <p className="text-sm text-slate-300">{state.data.rows.length} mensagem(ns) nesta página. Horários locais do dispositivo.</p>
   {state.data.rows.length===0?<p className="text-sm text-slate-300">Nenhuma mensagem registrada nesta página.</p>:<div className="space-y-2">{state.data.rows.map(m=><article key={m.id} className={'rounded-xl border border-slate-700 p-3 '+(m.direction==='INBOUND'?'bg-slate-950':'bg-emerald-950/30')}>
    <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-300"><span>{m.direction==='INBOUND'?'Recebida':'Enviada'} · {m.sender} · {m.type}</span><time dateTime={m.occurredAt}>{date(m.occurredAt)}</time></div>
    {m.text&&<p className="mt-2 whitespace-pre-wrap break-words text-sm text-white">{m.text}</p>}
    {m.hasMedia&&<Media key={JSON.stringify([tenantId,current.id,m.id])} tenantId={tenantId} conversationId={current.id} message={m}/>}
    {m.type!=='Texto'&&!m.hasMedia&&<p className="mt-2 text-sm text-slate-400">O registro não contém um anexo disponível para consulta.</p>}
   </article>)}</div>}
   <Pager history index={cursors.length-1} hasNext={!!state.data.nextCursor} disabled={operation.busy} onPrevious={()=>{setState({kind:'loading'});setCursors(v=>v.slice(0,-1));}} onNext={()=>{setState({kind:'loading'});setCursors(v=>[...v,state.data.nextCursor]);}}/>
  </>}
  <section className="space-y-3 border-t border-slate-700 pt-4" aria-label="Controle de atendimento">
   <h4 className="font-semibold text-white">Responsabilidade pelo atendimento</h4>
   <div className="flex flex-wrap gap-2">
    <button type="button" className={button} disabled={!ready||current.rawStatus!=='OPEN'||current.handlingMode==='HUMAN'||!!pendingSend} onClick={()=>void handling('HUMAN')}>Assumir atendimento humano</button>
    <button type="button" className={button} disabled={!ready||current.rawStatus!=='OPEN'||current.handlingMode==='HANDOFF'||!!pendingSend} onClick={()=>void handling('HANDOFF')}>Solicitar atendimento humano</button>
    <button type="button" className={button} disabled={!ready||current.rawStatus!=='OPEN'||current.handlingMode==='AI'||!!pendingSend} onClick={()=>void handling('AI')}>Retornar ao atendimento IA</button>
   </div>
   <p className="text-sm text-slate-300">O retorno à IA respeita as permissões e as condições vigentes do canal.</p>
  </section>
  <form className="space-y-3 border-t border-slate-700 pt-4" aria-label="Enviar mensagem humana" onSubmit={e=>void send(e)}>
   <label className="block text-sm text-slate-300">Mensagem<textarea className={field} rows={3} value={draft} required maxLength={4000} disabled={!ready||!!pendingSend||current.handlingMode!=='HUMAN'||current.rawStatus!=='OPEN'} onChange={e=>setDraft(e.target.value)}/></label>
   <button type="submit" className={button} disabled={!ready||(!pendingSend&&(!draft.trim()||current.handlingMode!=='HUMAN'||current.rawStatus!=='OPEN'))}>{pendingSend?'Reconsultar envio':'Enviar mensagem'}</button>
   {pendingSend&&<p className="text-sm text-amber-200">A confirmação do envio está pendente. A reconsulta preserva a mesma solicitação para evitar duplicidade.</p>}
   {!pendingSend&&current.handlingMode!=='HUMAN'&&<p className="text-sm text-slate-300">Assuma o atendimento humano para responder nesta conversa.</p>}
  </form>
  <form className="space-y-3 border-t border-slate-700 pt-4" aria-label="Agendar retorno" onSubmit={e=>void scheduleFollowup(e)}>
   <h4 className="font-semibold text-white">Agendar retorno para este cliente</h4>
   {formError&&<Alert>{formError}</Alert>}
   <label className="block text-sm text-slate-300">Motivo do retorno<input className={field} value={reason} required maxLength={1000} disabled={!ready||!!pendingFollowup} onChange={e=>setReason(e.target.value)}/></label>
   <label className="block text-sm text-slate-300">Data do retorno (com fuso)<input className={field} value={schedule} required placeholder="2026-12-01T14:00-03:00" disabled={!ready||!!pendingFollowup} onChange={e=>setSchedule(e.target.value)}/></label>
   <button type="submit" className={button} disabled={!ready||(!pendingFollowup&&(!reason.trim()||!schedule))}>{pendingFollowup?'Reconsultar agendamento':'Agendar retorno'}</button>
   <p className="text-sm text-slate-300">O agendamento registra o acompanhamento comercial. Nenhuma mensagem é enviada por esta ação.</p>
  </form>
 </section>;
}
function FollowupActions({row,disabled,onAction}:{row:ActivityRow;disabled:boolean;onAction:(action:'cancel'|'execute',outcome:'COMPLETED'|'RETRY'|'FAILED')=>void}){
 const [outcome,setOutcome]=useState<'COMPLETED'|'RETRY'|'FAILED'>('COMPLETED');
 if(!['SCHEDULED','RETRY'].includes(row.rawStatus))return null;
 return <div className="mt-3 space-y-2">
  <label className="block text-sm text-slate-300">Resultado do retorno<select className={field} value={outcome} disabled={disabled} onChange={e=>setOutcome(e.target.value as typeof outcome)}><option value="COMPLETED">Concluído</option><option value="RETRY">Requer nova tentativa</option><option value="FAILED">Falhou</option></select></label>
  <div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={disabled} onClick={()=>onAction('execute',outcome)}>Registrar resultado</button><button type="button" className={button} disabled={disabled} onClick={()=>onAction('cancel',outcome)}>Cancelar retorno</button></div>
 </div>;
}
function ActivityList({tenantId,kind,membershipId,pendingRequests}:WorkspaceProps&{kind:ActivityKind}){
 const [state,setState]=useState<State<ActivityRow>>({kind:'loading'}),[reload,setReload]=useState(0),[selected,setSelected]=useState<string|null>(null),[search,setSearch]=useState(''),[cursors,setCursors]=useState<Array<string|null>>([null]);
 const cursor=cursors.at(-1)??null;
 const refresh=()=>{setState({kind:'loading'});setSelected(null);setReload(n=>n+1);};
 const operation=useOperation(refresh);
 useEffect(()=>{
  const c=new AbortController();setState({kind:'loading'});setSelected(null);
  readActivity(kind,tenantId,c.signal,cursor).then(data=>{if(!c.signal.aborted)setState({kind:'ready',data});})
   .catch(e=>{if(!c.signal.aborted)setState({kind:'error',message:errorMessage(e)});});
  return()=>c.abort();
 },[tenantId,kind,reload,cursor]);
 const rows=state.kind==='ready'?state.data.rows:[],filtered=rows.filter(r=>r.customerName.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')));
 const conversation=kind==='conversations'?rows.find(r=>r.id===selected):undefined;
 const ready=state.kind==='ready'&&!operation.busy;
 async function detect(){await operation.run(async signal=>{const count=await detectActivityRecovery(tenantId,signal);setCursors([null]);return count+' oportunidade(s) identificada(s) para recuperação.';},'Detecção concluída.');}
 return <div className="space-y-4">
  <section className={panel} aria-label={labels[kind]}>
   <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold text-white">{labels[kind]}</h3><button className={button} type="button" disabled={state.kind==='loading'||operation.busy} onClick={refresh}>Atualizar registros</button></header>
   {kind==='followups'&&<p className="text-sm text-slate-300">Agende novos retornos ao abrir uma conversa. Registre aqui o resultado do acompanhamento realizado; estas ações não enviam mensagens.</p>}
   {kind==='recovery'&&<div className="space-y-2"><p className="text-sm text-slate-300">Identifique oportunidades existentes e prepare ações conforme a política da empresa. A preparação não envia mensagens.</p><button type="button" className={button} disabled={!ready} onClick={()=>void detect()}>Identificar oportunidades de recuperação</button></div>}
   {operation.error&&<Alert>{operation.error}</Alert>}
   {operation.notice&&<p role="status" className="text-sm text-emerald-200">{operation.notice}</p>}
   {operation.busy&&<p role="status" className="text-sm text-slate-300">Confirmando operação...</p>}
   {state.kind==='loading'&&<p role="status" className="text-sm text-slate-300">Consultando registros da empresa...</p>}
   {state.kind==='error'&&<Alert>{state.message}</Alert>}
   {state.kind==='ready'&&<>
    <p className="text-sm text-slate-300">{rows.length} registro(s) nesta página.</p>
    <label className="block text-sm text-slate-300">Buscar cliente nesta página<input className={field} value={search} onChange={e=>{setSearch(e.target.value);setSelected(null);}}/></label>
    {filtered.length===0?<p className="text-sm text-slate-300">{rows.length===0?'Nenhum registro encontrado nesta página.':'Nenhum resultado nesta página para esta busca.'}</p>:<div className="space-y-2">
     {filtered.map(r=><article key={r.id} className="rounded-xl border border-slate-700 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 flex-1"><h4 className="break-words font-semibold text-white">{r.customerName}</h4><p className="mt-1 text-sm text-slate-300">{r.status} · <time dateTime={r.date}>{date(r.date)}</time></p></div>
       {kind==='conversations'&&<button type="button" className={button} disabled={!ready} aria-pressed={selected===r.id} onClick={()=>setSelected(r.id)}>Ver conversa</button>}</div>
      <p className="mt-2 break-words text-sm text-slate-200">{r.summary}</p>
      {kind==='conversations'&&pendingRequests.scopes(tenantId,membershipId).some(s=>s.conversationId===r.id)&&<p className="mt-2 text-sm text-amber-200">Há uma solicitação aguardando confirmação nesta conversa.</p>}
      {kind==='followups'&&<FollowupActions key={r.id+':'+r.updatedAt} row={r} disabled={!ready} onAction={(action,outcome)=>void operation.run(signal=>updateActivityFollowup(tenantId,r,action,outcome,signal),action==='cancel'?'Retorno cancelado.':'Resultado registrado.')}/>}
      {kind==='recovery'&&['OPEN','ACTION_PREPARED'].includes(r.rawStatus)&&<button type="button" className={button+' mt-3'} disabled={!ready} onClick={()=>void operation.run(signal=>prepareActivityRecovery(tenantId,r,signal),'Ação preparada.')}>{r.rawStatus==='ACTION_PREPARED'?'Consultar ação preparada':'Preparar ação de recuperação'}</button>}
     </article>)}</div>}
    <Pager index={cursors.length-1} hasNext={!!state.data.nextCursor} disabled={operation.busy} onPrevious={()=>{setState({kind:'loading'});setSelected(null);setCursors(v=>v.slice(0,-1));}} onNext={()=>{setState({kind:'loading'});setSelected(null);setCursors(v=>[...v,state.data.nextCursor]);}}/>
   </>}
  </section>
  {conversation&&<History key={JSON.stringify([tenantId,conversation.id,conversation.customerId])} tenantId={tenantId} conversation={conversation} membershipId={membershipId} pendingRequests={pendingRequests}/>}
 </div>;
}
function ScopedActivity({tenantId,membershipId,pendingRequests}:WorkspaceProps){
 const [kind,setKind]=useState<ActivityKind>('conversations');
 return <section className="space-y-4" aria-label="Central de atendimentos">
  <header className={panel}><h2 className="text-xl font-bold text-white">Atendimentos e retornos</h2>
   <p className="text-sm text-slate-300">Converse com os clientes e acompanhe os retornos da empresa selecionada. O histórico permanece vinculado à empresa; o servidor verifica a unidade do canal quando ela for necessária.</p>
   <div className="flex flex-wrap gap-2" aria-label="Tipo de acompanhamento">
    {(Object.keys(labels) as ActivityKind[]).map(k=><button key={k} type="button" className={button+(kind===k?' bg-emerald-700':'')} aria-pressed={kind===k} onClick={()=>setKind(k)}>{labels[k]}</button>)}
   </div>
  </header>
  <ActivityList key={kind} tenantId={tenantId} kind={kind} membershipId={membershipId} pendingRequests={pendingRequests}/>
 </section>;
}
export function CommercialActivityPanel({tenantId,role,membershipId,pendingRequests}:WorkspaceProps&{role:string}){
 if(!tenantId||!membershipId||(role!=='OWNER'&&role!=='ADMIN'))return null;
 return <ScopedActivity key={JSON.stringify([tenantId,role,membershipId])} tenantId={tenantId} membershipId={membershipId} pendingRequests={pendingRequests}/>;
}
