import {canAdministerCrm} from '../crm/access';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import type {Customer,CustomerStatus} from '../customers/model';
import {FUNNEL_STAGES,type Lead,type Opportunity,type FunnelStage} from '../leads/model';
import {commercialError,commercialRequest} from './commercialWorkspaceApi';
import {parseCrmData,customerRecord,leadRecord,opportunityRecord,LEAD_TEXT_FIELDS,LEAD_LABELS,LEAD_MAX,blankLead,blankOpportunity,leadDraft,opportunityDraft,leadFields,opportunityFields,createFields,stagePatch,type LeadDraft,type OpportunityDraft} from './crmWorkspace';

const field='block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-sm text-white';
const button='min-h-11 rounded-lg border border-slate-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const primary=button+' bg-emerald-600';
const panel='rounded-2xl border border-slate-700 bg-slate-900/70 p-5 space-y-4';
const stageLabels:Record<FunnelStage,string>={NOVO:'Novo',CONVERSANDO:'Em conversa',QUALIFICADO:'Qualificado',PROPOSTA:'Proposta',AGUARDANDO_CLIENTE:'Aguardando cliente',FECHADO:'Fechado',RECUPERACAO:'Recuperação',PERDIDO:'Perdido'};
type Draft={name:string;phone:string;email:string;status:CustomerStatus};
const blank=():Draft=>({name:'',phone:'',email:'',status:'ACTIVE'});
type Data={customers:Customer[];leads:Lead[];opportunities:Opportunity[]};
const empty=():Data=>({customers:[],leads:[],opportunities:[]});
const money=(value:number)=>{
 const cents=BigInt(value),whole=cents/100n;
 return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).formatToParts(whole)
  .map(p=>p.type==='fraction'?(cents%100n).toString().padStart(2,'0'):p.value).join('');
};
function stageLabel(stage:FunnelStage){return stageLabels[stage]??'Etapa não reconhecida';}

function LeadFields({draft,change,disabled}:{draft:LeadDraft;change:(d:LeadDraft)=>void;disabled:boolean}){
 return <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2"><legend className="text-sm text-slate-300">Informações comerciais (opcionais)</legend>
  {LEAD_TEXT_FIELDS.map(k=><label key={k} className="text-sm text-slate-300">{LEAD_LABELS[k]}<input className={field} maxLength={LEAD_MAX[k]} value={draft[k]} onChange={e=>change({...draft,[k]:e.target.value})}/></label>)}
  <label className="text-sm text-slate-300">Orçamento (R$)<input className={field} inputMode="decimal" maxLength={20} value={draft.budget} onChange={e=>change({...draft,budget:e.target.value})}/></label>
 </fieldset>;
}
function OpportunityFields({draft,change,disabled,editing}:{draft:OpportunityDraft;change:(d:OpportunityDraft)=>void;disabled:boolean;editing:boolean}){
 return <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2"><legend className="text-sm text-slate-300">Informações da oportunidade (opcionais)</legend>
  <label className="text-sm text-slate-300">Título<input className={field} maxLength={160} value={draft.title} onChange={e=>change({...draft,title:e.target.value})}/></label>
  <label className="text-sm text-slate-300">Valor estimado (R$)<input className={field} inputMode="decimal" maxLength={20} value={draft.value} onChange={e=>change({...draft,value:e.target.value})}/></label>
  <label className="text-sm text-slate-300">Próxima ação<input className={field} maxLength={500} value={draft.nextAction} onChange={e=>change({...draft,nextAction:e.target.value})}/></label>
  <label className="text-sm text-slate-300">Data da próxima ação (com fuso)<input className={field} placeholder="2026-12-01T14:00-03:00" maxLength={35} value={draft.nextActionAt} onChange={e=>change({...draft,nextActionAt:e.target.value})}/></label>
  {editing&&<label className="text-sm text-slate-300 sm:col-span-2">Motivo da perda<input className={field} maxLength={500} value={draft.lostReason} onChange={e=>change({...draft,lostReason:e.target.value})}/></label>}
 </fieldset>;
}

export function CommercialCrmPanel(props:{tenantId:string;role:string}){
 return <ScopedCrmPanel key={JSON.stringify([props.tenantId,props.role])} {...props}/>;
}
function ScopedCrmPanel({tenantId,role}:{tenantId:string;role:string}){
 const allowed=canAdministerCrm(role);
 const [data,setData]=useState<Data>(empty);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[ready,setReady]=useState(false);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
 const [search,setSearch]=useState(''),[page,setPage]=useState(0);
 const [editId,setEditId]=useState<string|null>(null),[draft,setDraft]=useState<Draft>(blank);
 const [customerId,setCustomerId]=useState(''),[leadId,setLeadId]=useState('');
 const [newLead,setNewLead]=useState<LeadDraft>(blankLead),[editLead,setEditLead]=useState<LeadDraft>(blankLead);
 const [newOpp,setNewOpp]=useState<OpportunityDraft>(blankOpportunity),[editOpp,setEditOpp]=useState<OpportunityDraft>(blankOpportunity);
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
  setEditId(null);setDraft(blank());setSelectedLead('');setSelectedOpportunity('');setCustomerId('');setLeadId('');
  setNewLead(blankLead());setEditLead(blankLead());setNewOpp(blankOpportunity());setEditOpp(blankOpportunity());
  Promise.all([
   commercialRequest(tenantId,'/api/customers',ctrl.signal),
   commercialRequest(tenantId,'/api/leads',ctrl.signal),
   commercialRequest(tenantId,'/api/leads/opportunities/list',ctrl.signal),
  ]).then(([customers,leads,opportunities])=>{
   const next=parseCrmData(customers,leads,opportunities,tenantId);
   if(!ctrl.signal.aborted){setData(next);setReady(true);setPage(0);}
  }).catch(e=>{if(!ctrl.signal.aborted)setError(commercialError(e instanceof Error?e.message:undefined));})
  .finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
  return ()=>ctrl.abort();
 },[tenantId,allowed,reload]);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function save<T extends {tenantId:string;id:string}>(path:string,method:'POST'|'PATCH',body:unknown,expectedId:string|undefined,parse:(v:unknown,t:string,id?:string)=>T,onSuccess:(record:T)=>void){
  if(!allowed||!ready||writing.current)return;
  writing.current=true;setBusy(true);setError('');setNotice('');
  const ctrl=new AbortController();active.current=ctrl;
  try{
   const record=parse(await commercialRequest(tenantId,path,ctrl.signal,method,body),tenantId,expectedId);
   if(!ctrl.signal.aborted){onSuccess(record);setNotice('Operação confirmada pelo servidor. Atualizando os registros.');setReload(n=>n+1);}
  }catch(e){if(!ctrl.signal.aborted){const code=e instanceof Error?e.message:undefined;setError(commercialError(code));
   // No retry of uncertain writes or use of an outdated revision. Reload is
   // explicit; auth/scope failures remove records from the DOM immediately.
   if(!['CRM_CHANNEL_IDENTITY_IMMUTABLE','CRM_INPUT_INVALID','LEAD_AI_OUTPUT_INVALID','OPPORTUNITY_VALUE_INVALID','OPPORTUNITY_NEXT_ACTION_AT_INVALID','CUSTOMER_IDENTITY_ALREADY_EXISTS','CUSTOMER_NAME_INVALID','CUSTOMER_PHONE_INVALID','CUSTOMER_EMAIL_INVALID'].includes(code??'')){
    setReady(false);setData(empty());setEditId(null);setDraft(blank());setSelectedLead('');setSelectedOpportunity('');
   }
  }}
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
  if(editId){const current=data.customers.find(c=>c.id===editId);if(!current)return;const patch=boundCustomer?{name:body.name,email:body.email,status:body.status}:body;void save<Customer>('/api/customers/'+encodeURIComponent(editId),'PATCH',{...patch,expectedUpdatedAt:current.updatedAt},editId,customerRecord,cancelEdit);}
  else void save<Customer>('/api/customers','POST',{name:body.name,...(body.phone?{phone:body.phone}:{}),...(body.email?{email:body.email}:{}),status:body.status},undefined,customerRecord,cancelEdit);
 }
 function formError(e:unknown){setNotice('');setError(commercialError(e instanceof Error?e.message:undefined));}
 function createLead(e:FormEvent){e.preventDefault();if(locked||!activeCustomers.some(c=>c.id===customerId))return;
  try{const candidate=createFields(leadFields(newLead));void save<Lead>('/api/leads','POST',{customerId,stage:'NOVO',candidate},undefined,leadRecord,()=>setCustomerId(''));}catch(e){formError(e);}
 }
 function createOpportunity(e:FormEvent){e.preventDefault();
  if(locked||!data.leads.some(l=>l.id===leadId))return;
  try{const fields=createFields(opportunityFields(newOpp));delete fields.lostReason;
   void save<Opportunity>('/api/leads/opportunities','POST',{leadId,...fields},undefined,opportunityRecord,()=>setLeadId(''));}catch(e){formError(e);}
 }
 function updateLead(e:FormEvent){e.preventDefault();const row=data.leads.find(l=>l.id===selectedLead);if(!row||locked)return;
  try{const patch=stagePatch(leadStage,row,leadFields(editLead,row));
   if(Object.keys(patch).length===1){setNotice('Nenhuma alteração para salvar.');return;}
   void save<Lead>('/api/leads/'+encodeURIComponent(row.id),'PATCH',patch,row.id,leadRecord,()=>setSelectedLead(''));}catch(e){formError(e);}
 }
 function updateOpportunity(e:FormEvent){e.preventDefault();const row=data.opportunities.find(o=>o.id===selectedOpportunity);if(!row||locked)return;
  try{const patch=stagePatch(opportunityStage,row,opportunityFields(editOpp,row));
   if(Object.keys(patch).length===1){setNotice('Nenhuma alteração para salvar.');return;}
   void save<Opportunity>('/api/leads/opportunities/'+encodeURIComponent(row.id),'PATCH',patch,row.id,opportunityRecord,()=>setSelectedOpportunity(''));}catch(e){formError(e);}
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
   <form onSubmit={createLead} className="space-y-2" aria-label="Novo lead"><label className="text-sm text-slate-300">Cliente ativo<select className={field} value={customerId} onChange={e=>setCustomerId(e.target.value)} required><option value="">Selecione</option>{activeCustomers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><LeadFields draft={newLead} change={setNewLead} disabled={locked}/><button className={primary} disabled={locked||!customerId}>Criar lead</button></form>
   {data.leads.length===0?<p className="text-sm text-slate-300">Nenhum lead registrado.</p>:<form onSubmit={updateLead} className="space-y-2" aria-label="Editar lead"><label className="text-sm text-slate-300">Lead<select className={field} value={selectedLead} onChange={e=>{setSelectedLead(e.target.value);const row=data.leads.find(l=>l.id===e.target.value);setLeadStage(row?.stage??'NOVO');setEditLead(row?leadDraft(row):blankLead());}} required><option value="">Selecione</option>{data.leads.map(l=><option key={l.id} value={l.id}>{customerName(l.customerId)} · {stageLabel(l.stage)}{l.interest?' · '+l.interest:''}</option>)}</select></label><label className="text-sm text-slate-300">Etapa<select className={field} value={leadStage} onChange={e=>setLeadStage(e.target.value as FunnelStage)}>{FUNNEL_STAGES.map(s=><option key={s} value={s}>{stageLabel(s)}</option>)}</select></label>{selectedLead&&<><LeadFields draft={editLead} change={setEditLead} disabled={locked}/><p className="text-sm text-slate-300">Confiança da classificação: {data.leads.find(l=>l.id===selectedLead)?.confidence===undefined?'Não informada':Math.round(data.leads.find(l=>l.id===selectedLead)!.confidence!*100)+'%'}. Somente leitura.</p></>}<button className={button} disabled={locked||!selectedLead}>Salvar alterações do lead</button></form>}
  </section>
  <section className={panel}><h3 className="text-lg font-semibold text-white">Oportunidades ({data.opportunities.length})</h3>
   <form onSubmit={createOpportunity} className="space-y-3" aria-label="Nova oportunidade"><label className="text-sm text-slate-300">Lead de origem<select className={field} value={leadId} onChange={e=>setLeadId(e.target.value)} required><option value="">Selecione</option>{data.leads.map(l=><option key={l.id} value={l.id}>{customerName(l.customerId)} · {stageLabel(l.stage)}</option>)}</select></label><OpportunityFields draft={newOpp} change={setNewOpp} disabled={locked} editing={false}/><button className={primary} disabled={locked||!leadId}>Criar oportunidade</button></form>
   {data.opportunities.length===0?<p className="text-sm text-slate-300">Nenhuma oportunidade registrada.</p>:<><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{FUNNEL_STAGES.map(stage=><div key={stage} className="rounded-lg border border-slate-700 p-3"><p className="font-semibold text-white">{stageLabel(stage)}</p>{data.opportunities.filter(o=>o.stage===stage).map(o=><button key={o.id} type="button" className={button+' mt-2 block w-full text-left'} disabled={locked} onClick={()=>{setSelectedOpportunity(o.id);setOpportunityStage(o.stage);setEditOpp(opportunityDraft(o));}}><span className="block">{o.title??customerName(o.customerId)}</span><span className="block text-xs text-slate-300">{o.estimatedValueMinor===undefined?'Valor não informado':money(o.estimatedValueMinor)}</span></button>)}</div>)}</div>
   {selectedOpportunity&&data.opportunities.some(o=>o.id===selectedOpportunity)&&<form onSubmit={updateOpportunity} className="space-y-2" aria-label="Editar oportunidade"><p className="text-sm text-slate-300">Oportunidade selecionada: {data.opportunities.find(o=>o.id===selectedOpportunity)?.title??customerName(data.opportunities.find(o=>o.id===selectedOpportunity)!.customerId)}</p><label className="text-sm text-slate-300">Nova etapa<select className={field} value={opportunityStage} onChange={e=>setOpportunityStage(e.target.value as FunnelStage)}>{FUNNEL_STAGES.map(s=><option key={s} value={s}>{stageLabel(s)}</option>)}</select></label><OpportunityFields draft={editOpp} change={setEditOpp} disabled={locked} editing={true}/><button className={button} disabled={locked}>Salvar alterações da oportunidade</button></form>}</>}
  </section></>}
 </section>;
}
