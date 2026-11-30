import {useEffect,useRef,useState,type FormEvent} from 'react';
import type {Customer,CustomerStatus} from '../customers/model';
import {FUNNEL_STAGES,type Lead,type Opportunity,type FunnelStage} from '../leads/model';
import {commercialError,commercialRequest,scopedList,scopedRecord} from './commercialWorkspaceApi';

const field='block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-sm text-white';
const button='min-h-11 rounded-lg border border-slate-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const primary=button+' bg-emerald-600';
const panel='rounded-2xl border border-slate-700 bg-slate-900/70 p-5 space-y-4';
const stageLabels:Record<FunnelStage,string>={NOVO:'Novo',CONVERSANDO:'Em conversa',QUALIFICADO:'Qualificado',PROPOSTA:'Proposta',AGUARDANDO_CLIENTE:'Aguardando cliente',FECHADO:'Fechado',RECUPERACAO:'Recuperação',PERDIDO:'Perdido'};
type Draft={name:string;phone:string;email:string;status:CustomerStatus};
const blank=():Draft=>({name:'',phone:'',email:'',status:'ACTIVE'});
type Data={customers:Customer[];leads:Lead[];opportunities:Opportunity[]};
const empty=():Data=>({customers:[],leads:[],opportunities:[]});
const money=(value:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(value/100);
function stageLabel(stage:FunnelStage){return stageLabels[stage]??'Etapa não reconhecida';}

export function CommercialCrmPanel({tenantId,role}:{tenantId:string;role:string}){
 const allowed=role==='OWNER'||role==='ADMIN';
 const [data,setData]=useState<Data>(empty);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[ready,setReady]=useState(false);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
 const [search,setSearch]=useState(''),[page,setPage]=useState(0);
 const [editId,setEditId]=useState<string|null>(null),[draft,setDraft]=useState<Draft>(blank);
 const [customerId,setCustomerId]=useState(''),[leadId,setLeadId]=useState('');
 const [title,setTitle]=useState(''),[value,setValue]=useState('');
 const [leadStage,setLeadStage]=useState<FunnelStage>('NOVO');
 const [selectedLead,setSelectedLead]=useState('');
 const [selectedOpportunity,setSelectedOpportunity]=useState('');
 const [opportunityStage,setOpportunityStage]=useState<FunnelStage>('NOVO');
 const active=useRef<AbortController|null>(null),writing=useRef(false);
 useEffect(()=>{
  if(!allowed)return;
  const ctrl=new AbortController();
  setLoading(true);setReady(false);setData(empty());setError('');
  // Never reuse a draft or stage selection after a fresh server snapshot.
  setEditId(null);setDraft(blank());setSelectedLead('');setSelectedOpportunity('');
  Promise.all([
   commercialRequest(tenantId,'/api/customers',ctrl.signal),
   commercialRequest(tenantId,'/api/leads',ctrl.signal),
   commercialRequest(tenantId,'/api/leads/opportunities/list',ctrl.signal),
  ]).then(([customers,leads,opportunities])=>{
   const next={customers:scopedList<Customer>(customers,tenantId),leads:scopedList<Lead>(leads,tenantId),opportunities:scopedList<Opportunity>(opportunities,tenantId)};
   if(!ctrl.signal.aborted){setData(next);setReady(true);setPage(0);}
  }).catch(e=>{if(!ctrl.signal.aborted)setError(commercialError(e instanceof Error?e.message:undefined));})
  .finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
  return ()=>ctrl.abort();
 },[tenantId,allowed,reload]);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function save<T extends {tenantId:string;id:string}>(path:string,method:'POST'|'PATCH',body:unknown,expectedId:string|undefined,onSuccess:(record:T)=>void){
  if(!allowed||!ready||writing.current)return;
  writing.current=true;setBusy(true);setError('');setNotice('');
  const ctrl=new AbortController();active.current=ctrl;
  try{
   const record=scopedRecord<T>(await commercialRequest(tenantId,path,ctrl.signal,method,body),tenantId,expectedId);
   if(!ctrl.signal.aborted){onSuccess(record);setNotice('Operação confirmada pelo servidor. Atualizando os registros.');setReload(n=>n+1);}
  }catch(e){if(!ctrl.signal.aborted)setError(commercialError(e instanceof Error?e.message:undefined));}
  finally{if(active.current===ctrl){active.current=null;writing.current=false;if(!ctrl.signal.aborted)setBusy(false);}}
 }
 const locked=busy||loading||!ready;
 const boundCustomer=editId!==null&&data.customers.some(c=>c.id===editId&&(c.id.startsWith('evo_')||c.externalIdentities.some(x=>x.source.toLowerCase()==='evolution')));
 const activeCustomers=data.customers.filter(c=>c.status==='ACTIVE');
 const customerName=(id:string)=>data.customers.find(c=>c.id===id)?.name??'Cliente não encontrado no cadastro';
 const filtered=data.customers.filter(c=>c.name.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')));
 const pageCount=Math.max(1,Math.ceil(filtered.length/25));
 function edit(c:Customer){setEditId(c.id);setDraft({name:c.name,phone:c.phone??'',email:c.email??'',status:c.status});setNotice('');setError('');}
 function cancelEdit(){setEditId(null);setDraft(blank());}
 function saveCustomer(e:FormEvent){e.preventDefault();
  const body={name:draft.name.trim(),phone:draft.phone.trim()||null,email:draft.email.trim()||null,status:draft.status};
  if(!body.name||locked)return;
  if(editId){const current=data.customers.find(c=>c.id===editId);if(!current)return;const patch=boundCustomer?{name:body.name,email:body.email,status:body.status}:body;void save<Customer>('/api/customers/'+encodeURIComponent(editId),'PATCH',{...patch,expectedUpdatedAt:current.updatedAt},editId,cancelEdit);}
  else void save<Customer>('/api/customers','POST',{name:body.name,...(body.phone?{phone:body.phone}:{}),...(body.email?{email:body.email}:{}),status:body.status},undefined,cancelEdit);
 }
 function createLead(e:FormEvent){e.preventDefault();if(!activeCustomers.some(c=>c.id===customerId))return;
  void save<Lead>('/api/leads','POST',{customerId,stage:'NOVO'},undefined,()=>setCustomerId(''));
 }
 function createOpportunity(e:FormEvent){e.preventDefault();
  if(!data.leads.some(l=>l.id===leadId))return;
  // Existing contract accepts integer BRL cents. Reject precision and overflow.
  const v=value.trim().replace(',','.');
  if(v&&!/^\d+(\.\d{1,2})?$/.test(v)){setError('Informe um valor em reais com até duas casas decimais.');return;}
  const parts=v.split('.');
  const minor=v?Number(parts[0])*100+Number((parts[1]??'').padEnd(2,'0')):undefined;
  if(minor!==undefined&&!Number.isSafeInteger(minor)){setError('Valor fora do intervalo permitido.');return;}
  void save<Opportunity>('/api/leads/opportunities','POST',{leadId,...(title.trim()?{title:title.trim()}:{}),...(minor===undefined?{}:{estimatedValueMinor:minor})},undefined,()=>{setLeadId('');setTitle('');setValue('');});
 }
 function updateLead(e:FormEvent){e.preventDefault();const row=data.leads.find(l=>l.id===selectedLead);if(!row)return;
  void save<Lead>('/api/leads/'+encodeURIComponent(row.id),'PATCH',{stage:leadStage,expectedUpdatedAt:row.updatedAt},row.id,()=>setSelectedLead(''));
 }
 function updateOpportunity(e:FormEvent){e.preventDefault();const row=data.opportunities.find(o=>o.id===selectedOpportunity);if(!row)return;
  void save<Opportunity>('/api/leads/opportunities/'+encodeURIComponent(row.id),'PATCH',{stage:opportunityStage,expectedUpdatedAt:row.updatedAt},row.id,()=>setSelectedOpportunity(''));
 }
 if(!allowed)return null;
 return <section className="space-y-5" aria-label="Clientes e CRM">
  <header className={panel}><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-white">Clientes e CRM</h2><p className="mt-1 text-sm text-slate-300">Cadastro, leads e oportunidades da empresa selecionada. Este painel não envia mensagens, realiza cobranças ou habilita atendimento automático.</p></div><button className={button} disabled={busy||loading} onClick={()=>setReload(n=>n+1)}>Atualizar registros</button></div>
  {loading&&<p role="status" className="text-slate-300">Consultando registros...</p>}
  {error&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{error}</p>}
  {notice&&<p role="status" className="rounded-lg border border-emerald-700 p-3 text-sm text-emerald-200">{notice}</p>}
  {!ready&&!loading&&<p className="text-sm text-amber-200">Registros não verificados. Atualize antes de editar.</p>}</header>
  {ready&&<>
  <section className={panel}><h3 className="text-lg font-semibold text-white">Cadastro de clientes ({data.customers.length})</h3>
   <form onSubmit={saveCustomer} className="space-y-3" aria-label={editId?'Editar cliente':'Novo cliente'}>
    <h4 className="font-semibold text-white">{editId?'Editar cliente selecionado':'Novo cliente'}</h4>
    {boundCustomer&&<p className="text-sm text-slate-300">O telefone deste contato está vinculado à identidade autenticada do WhatsApp e não pode ser alterado pelo CRM.</p>}
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="text-sm text-slate-300">Nome<input className={field} required maxLength={160} value={draft.name} disabled={locked} onChange={e=>setDraft(d=>({...d,name:e.target.value}))}/></label>
     <label className="text-sm text-slate-300">Telefone<input className={field} type="tel" maxLength={30} value={draft.phone} disabled={locked||boundCustomer} onChange={e=>setDraft(d=>({...d,phone:e.target.value}))}/></label>
     <label className="text-sm text-slate-300">E-mail<input className={field} type="email" maxLength={254} value={draft.email} disabled={locked} onChange={e=>setDraft(d=>({...d,email:e.target.value}))}/></label>
     <label className="text-sm text-slate-300">Situação<select className={field} value={draft.status} disabled={locked} onChange={e=>setDraft(d=>({...d,status:e.target.value as CustomerStatus}))}><option value="ACTIVE">Ativo</option><option value="INACTIVE">Inativo</option></select></label>
    </div><div className="flex flex-wrap gap-2"><button className={primary} disabled={locked||!draft.name.trim()}>{editId?'Salvar alterações':'Cadastrar cliente'}</button>{editId&&<button type="button" className={button} disabled={busy} onClick={cancelEdit}>Cancelar edição</button>}</div>
   </form>
   <label className="block text-sm text-slate-300">Buscar pelo nome<input className={field} value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/></label>
   {filtered.length===0?<p className="text-sm text-slate-300">Nenhum cliente encontrado.</p>:<div className="space-y-2">{filtered.slice(page*25,page*25+25).map(c=><div key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 p-3"><div><strong className="text-white">{c.name}</strong><p className="text-sm text-slate-300">{c.status==='ACTIVE'?'Ativo':'Inativo'}{c.phone?' · '+c.phone:''}{c.email?' · '+c.email:''}</p></div><button className={button} disabled={locked} onClick={()=>edit(c)}>Editar</button></div>)}</div>}
   {pageCount>1&&<div className="flex items-center gap-3"><button className={button} disabled={page===0} onClick={()=>setPage(p=>p-1)}>Anterior</button><span className="text-sm text-slate-300">{page+1} de {pageCount}</span><button className={button} disabled={page+1>=pageCount} onClick={()=>setPage(p=>p+1)}>Próxima</button></div>}
  </section>
  <section className={panel}><h3 className="text-lg font-semibold text-white">Leads ({data.leads.length})</h3>
   <form onSubmit={createLead} className="space-y-2"><label className="text-sm text-slate-300">Cliente ativo<select className={field} value={customerId} onChange={e=>setCustomerId(e.target.value)} required><option value="">Selecione</option>{activeCustomers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><button className={primary} disabled={locked||!customerId}>Criar lead</button></form>
   {data.leads.length===0?<p className="text-sm text-slate-300">Nenhum lead registrado.</p>:<form onSubmit={updateLead} className="space-y-2"><label className="text-sm text-slate-300">Lead<select className={field} value={selectedLead} onChange={e=>{setSelectedLead(e.target.value);setLeadStage(data.leads.find(l=>l.id===e.target.value)?.stage??'NOVO');}} required><option value="">Selecione</option>{data.leads.map(l=><option key={l.id} value={l.id}>{customerName(l.customerId)} · {stageLabel(l.stage)}{l.interest?' · '+l.interest:''}</option>)}</select></label><label className="text-sm text-slate-300">Etapa<select className={field} value={leadStage} onChange={e=>setLeadStage(e.target.value as FunnelStage)}>{FUNNEL_STAGES.map(s=><option key={s} value={s}>{stageLabel(s)}</option>)}</select></label><button className={button} disabled={locked||!selectedLead}>Salvar etapa do lead</button></form>}
  </section>
  <section className={panel}><h3 className="text-lg font-semibold text-white">Oportunidades ({data.opportunities.length})</h3>
   <form onSubmit={createOpportunity} className="space-y-3"><label className="text-sm text-slate-300">Lead de origem<select className={field} value={leadId} onChange={e=>setLeadId(e.target.value)} required><option value="">Selecione</option>{data.leads.map(l=><option key={l.id} value={l.id}>{customerName(l.customerId)} · {stageLabel(l.stage)}</option>)}</select></label><label className="text-sm text-slate-300">Título<input className={field} value={title} maxLength={160} onChange={e=>setTitle(e.target.value)}/></label><label className="text-sm text-slate-300">Valor estimado (R$; opcional)<input className={field} inputMode="decimal" value={value} onChange={e=>setValue(e.target.value)}/></label><button className={primary} disabled={locked||!leadId}>Criar oportunidade</button></form>
   {data.opportunities.length===0?<p className="text-sm text-slate-300">Nenhuma oportunidade registrada.</p>:<><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{FUNNEL_STAGES.map(stage=><div key={stage} className="rounded-lg border border-slate-700 p-3"><p className="font-semibold text-white">{stageLabel(stage)}</p>{data.opportunities.filter(o=>o.stage===stage).map(o=><button key={o.id} type="button" className={button+' mt-2 block w-full text-left'} disabled={locked} onClick={()=>{setSelectedOpportunity(o.id);setOpportunityStage(o.stage);}}><span className="block">{o.title??customerName(o.customerId)}</span><span className="block text-xs text-slate-300">{o.estimatedValueMinor===undefined?'Valor não informado':money(o.estimatedValueMinor)}</span></button>)}</div>)}</div>
   {selectedOpportunity&&data.opportunities.some(o=>o.id===selectedOpportunity)&&<form onSubmit={updateOpportunity} className="space-y-2"><p className="text-sm text-slate-300">Oportunidade selecionada: {data.opportunities.find(o=>o.id===selectedOpportunity)?.title??customerName(data.opportunities.find(o=>o.id===selectedOpportunity)!.customerId)}</p><label className="text-sm text-slate-300">Nova etapa<select className={field} value={opportunityStage} onChange={e=>setOpportunityStage(e.target.value as FunnelStage)}>{FUNNEL_STAGES.map(s=><option key={s} value={s}>{stageLabel(s)}</option>)}</select></label><button className={button} disabled={locked}>Salvar etapa da oportunidade</button></form>}</>}
  </section></>}
 </section>;
}
