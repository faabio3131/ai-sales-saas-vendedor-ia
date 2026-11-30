import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {useWorkspacePending,type WorkspacePendingRequests} from './workspacePending';
import {canAdministerCrm} from '../crm/access';
import type {CatalogItem} from '../catalog/model';
import type {RevenueExpansion} from '../revenueExpansion/model';
import {commercialError,isActivityRequestRejected} from './commercialWorkspaceApi';
import {amountInput,catalogFields,changeCommercialExpansion,createCommercialQuote,moneyText,quoteRequest,readCommercialCatalog,readCommercialChoices,readCommercialExpansions,readCommercialQuote,readCommercialQuotes,saveCommercialCatalog,suggestCommercialExpansion,updateCommercialQuote,type CatalogDraft,type CommercialChoices,type QuoteDraft} from './commercialOperationsApi';

const panel='space-y-4 rounded-2xl border border-slate-700 bg-slate-900/70 p-4 sm:p-5';
const field='mt-1 block min-w-0 w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-sm text-white disabled:opacity-50';
const button='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-emerald-400';
const time=(v:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(v));
function Alert({message}:{message:string}){return <p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{message}</p>;}
function Label({text,children}:{text:string;children:ReactNode}){return <label className="block min-w-0 text-sm text-slate-300">{text}{children}</label>;}
function useRemote<T>(key:string,load:(signal:AbortSignal)=>Promise<T>){
 const loader=useRef(load);loader.current=load;
 const [state,setState]=useState<{key:string;loading:boolean;data:T|null;error:string}>({key,loading:true,data:null,error:''}),[revision,setRevision]=useState(0);
 useEffect(()=>{const c=new AbortController();setState({key,loading:true,data:null,error:''});loader.current(c.signal).then(data=>{if(!c.signal.aborted)setState({key,loading:false,data,error:''});}).catch(e=>{if(!c.signal.aborted)setState({key,loading:false,data:null,error:commercialError(e instanceof Error?e.message:undefined)});});return()=>c.abort();},[key,revision]);
 function refresh(){setState({key,loading:true,data:null,error:''});setRevision(n=>n+1);}
 return {...(state.key===key?state:{key,loading:true,data:null,error:''}),refresh};
}
function useWrites(refresh:()=>void){
 const active=useRef<AbortController|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run<T>(work:(signal:AbortSignal)=>Promise<T>,message:string):Promise<{ok:true;value:T}|{ok:false;code?:string}>{
  if(active.current)return {ok:false};const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{const value=await work(c.signal);if(c.signal.aborted)return {ok:false};setNotice(message);return {ok:true,value};}
  catch(e){const code=e instanceof Error?e.message:undefined;if(!c.signal.aborted)setError(commercialError(code));return {ok:false,code};}
  finally{if(!c.signal.aborted){active.current=null;setBusy(false);refresh();}}
 }
 return {busy,error,notice,run,inputError:(e:unknown)=>{setError(commercialError(e instanceof Error?e.message:undefined));setNotice('');}};
}
function Feedback({loading,error,notice}:{loading?:boolean;error?:string;notice?:string}){return <>{loading&&<p role="status" className="text-sm text-slate-300">Consultando registros da empresa...</p>}{error&&<Alert message={error}/>} {notice&&<p role="status" className="text-sm text-emerald-200">{notice}</p>}</>;}
const blankCatalog=():CatalogDraft=>({type:'PRODUCT',name:'',description:'',active:true,price:'',externalRef:''});
type WorkspaceProps={tenantId:string;membershipId:string;pendingRequests:WorkspacePendingRequests};
function Catalog({tenantId,membershipId,pendingRequests}:WorkspaceProps){
 const remote=useRemote(tenantId,s=>readCommercialCatalog(tenantId,s)),write=useWrites(remote.refresh);
 const [pending,setPending]=useWorkspacePending<Record<string,unknown>>(pendingRequests,{tenantId,membershipId,journey:'catalog-create'});
 const [edit,setEdit]=useState<CatalogItem|null>(null),[draft,setDraft]=useState<CatalogDraft>(()=>pending?{type:pending.type as CatalogDraft['type'],name:String(pending.name),description:String(pending.description??''),active:pending.active===true,price:amountInput(pending.priceMinor as number|undefined),externalRef:String(pending.externalRef??'')}:blankCatalog());
 const locked=remote.loading||!remote.data||write.busy,formLocked=locked||!!pending;
 function choose(row:CatalogItem){setEdit(row);setDraft({type:row.type,name:row.name,description:row.description??'',active:row.active,price:amountInput(row.priceMinor),externalRef:row.externalRef??''});}
 async function save(e:FormEvent){
  e.preventDefault();if(locked)return;
  let body:Record<string,unknown>;try{body=pending??catalogFields(draft,edit??undefined);if(!edit&&!pending){body={...body,idempotencyKey:crypto.randomUUID()};setPending(body);}}catch(e){write.inputError(e);return;}
  const result=await write.run(s=>saveCommercialCatalog(tenantId,body,s,edit?.id),edit?'Item atualizado.':'Item cadastrado.');
  if(result.ok){setPending(null);setEdit(null);setDraft(blankCatalog());}
  else if(edit){setEdit(null);setDraft(blankCatalog());}
  else if(isActivityRequestRejected(result.code))setPending(null);
 }
 return <section className={panel} aria-label="Catálogo comercial">
  <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold text-white">Produtos e serviços</h3><button type="button" className={button} disabled={remote.loading||write.busy} onClick={()=>{if(!pending){setEdit(null);setDraft(blankCatalog());}remote.refresh();}}>Atualizar catálogo</button></header>
  <Feedback loading={remote.loading} error={write.error||remote.error} notice={write.notice}/>
  <form className="space-y-3" aria-label={edit?'Editar item do catálogo':'Novo item do catálogo'} onSubmit={e=>void save(e)}>
   <fieldset disabled={formLocked} className="grid gap-3 sm:grid-cols-2">
    <legend className="font-medium text-white">{edit?'Editar produto ou serviço':'Cadastrar produto ou serviço'}</legend>
    <Label text="Tipo"><select className={field} value={draft.type} disabled={!!edit} onChange={e=>setDraft({...draft,type:e.target.value as CatalogDraft['type']})}><option value="PRODUCT">Produto</option><option value="SERVICE">Serviço</option></select></Label>
    <Label text="Nome"><input className={field} required maxLength={160} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></Label>
    <Label text="Descrição"><textarea className={field} maxLength={4000} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/></Label>
    <Label text="Preço (R$)"><input className={field} inputMode="decimal" maxLength={20} value={draft.price} onChange={e=>setDraft({...draft,price:e.target.value})}/></Label>
    <Label text="Referência externa"><input className={field} maxLength={200} value={draft.externalRef} onChange={e=>setDraft({...draft,externalRef:e.target.value})}/></Label>
    <Label text="Disponibilidade"><select className={field} value={draft.active?'active':'inactive'} onChange={e=>setDraft({...draft,active:e.target.value==='active'})}><option value="active">Ativo</option><option value="inactive">Inativo</option></select></Label>
   </fieldset>
   <p className="text-sm text-slate-300">Preço em branco significa preço não cadastrado. Apenas itens ativos com preço podem compor novos orçamentos e ofertas.</p>
   <div className="flex flex-wrap gap-2"><button className={button} type="submit" disabled={locked}>{pending?'Reconsultar cadastro':edit?'Salvar item':'Cadastrar item'}</button>{edit&&<button className={button} type="button" disabled={write.busy} onClick={()=>{setEdit(null);setDraft(blankCatalog());}}>Cancelar edição</button>}</div>
   {pending&&<p className="text-sm text-amber-200">A confirmação deste cadastro está pendente. A reconsulta mantém a mesma solicitação.</p>}
  </form>
  {remote.data&&<div className="space-y-2">{remote.data.length===0?<p className="text-sm text-slate-300">Nenhum produto ou serviço cadastrado.</p>:remote.data.map(row=><article key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 p-3"><div className="min-w-0 flex-1"><h4 className="break-words font-semibold text-white">{row.name}</h4><p className="text-sm text-slate-300">{row.type==='PRODUCT'?'Produto':'Serviço'} · {row.active?'Ativo':'Inativo'} · {row.priceMinor===undefined?'Preço não cadastrado':moneyText(row.priceMinor)}</p>{row.description&&<p className="break-words text-sm text-slate-300">{row.description}</p>}</div><button type="button" className={button} disabled={locked||!!pending} onClick={()=>choose(row)}>Editar item</button></article>)}</div>}
 </section>;
}
function CustomerFields({data,customerId,opportunityId,onChange}:{data:CommercialChoices|null;customerId:string;opportunityId:string;onChange:(customer:string,opportunity:string)=>void}){
 return <>
  <Label text="Cliente"><select className={field} required value={customerId} onChange={e=>onChange(e.target.value,'')}><option value="">Selecione o cliente</option>{data?.customers.filter(c=>c.status==='ACTIVE').map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Label>
  <Label text="Oportunidade (opcional)"><select className={field} value={opportunityId} onChange={e=>onChange(customerId,e.target.value)}><option value="">Sem oportunidade vinculada</option>{data?.opportunities.filter(o=>o.customerId===customerId).map(o=><option key={o.id} value={o.id}>{o.title??'Oportunidade '+o.id}</option>)}</select></Label>
 </>;
}
const quoteStatuses={DRAFT:'Rascunho',SENT:'Apresentado',ACCEPTED:'Aceito',REJECTED:'Recusado',EXPIRED:'Expirado',CANCELLED:'Cancelado'};
const blankQuote=():QuoteDraft=>({customerId:'',opportunityId:'',items:[{catalogItemId:'',quantity:'1'}],discount:'',validUntil:''});
function QuoteDetail({tenantId,unitId,reference,legacy,onChange}:{tenantId:string;unitId:string;reference:string;legacy:boolean;onChange:()=>void}){
 const remote=useRemote(JSON.stringify([tenantId,unitId,reference,legacy]),s=>readCommercialQuote(tenantId,reference,s,legacy?undefined:unitId));
 const write=useWrites(()=>{remote.refresh();onChange();}),[accepted,setAccepted]=useState(false);
 const detail=remote.data,quote=detail?.quote,mutable=!!quote&&quote.unitId===unitId&&!!quote.version&&!write.busy&&!remote.loading;
 async function update(action:'send'|'accept'){if(!quote||!mutable)return;setAccepted(false);await write.run(s=>updateCommercialQuote(tenantId,quote,action,s),action==='send'?'Apresentação do orçamento registrada.':'Aceite do cliente registrado.');}
 return <section className={panel} aria-label="Detalhes do orçamento">
  <h4 className="break-words text-lg font-semibold text-white">Orçamento {reference}</h4>
  <Feedback loading={remote.loading} error={write.error||remote.error} notice={write.notice}/>
  {detail&&quote&&<><p className="text-sm text-slate-300">{quoteStatuses[quote.status]} · Unidade: {quote.unitId??'não atribuída (legado)'} · {time(quote.createdAt)}</p>
   <ul className="space-y-2">{detail.items.map(item=><li key={item.id} className="rounded-lg border border-slate-700 p-3 text-sm text-slate-200">{item.descriptionSnapshot} · {item.quantity} × {moneyText(item.unitPriceMinor)} = {moneyText(item.totalMinor)}</li>)}</ul>
   <dl className="grid grid-cols-2 gap-2 text-sm text-slate-200"><dt>Subtotal</dt><dd>{moneyText(quote.subtotalMinor)}</dd><dt>Desconto</dt><dd>{moneyText(quote.discountMinor)}</dd><dt className="font-semibold">Total confirmado</dt><dd className="font-semibold text-white">{moneyText(quote.totalMinor)}</dd></dl>
   {quote.validUntil&&<p className="text-sm text-slate-300">Válido até {time(quote.validUntil)}</p>}
   {!quote.unitId&&<p className="text-sm text-amber-200">Orçamento legado em consulta. Nenhuma unidade será atribuída por esta tela.</p>}
   {quote.unitId&&quote.unitId!==unitId&&<p className="text-sm text-amber-200">Para operar este orçamento, selecione a unidade indicada acima.</p>}
   {quote.status==='DRAFT'&&<button type="button" className={button} disabled={!mutable} onClick={()=>void update('send')}>Marcar como apresentado</button>}
   {quote.status==='SENT'&&<div className="space-y-3"><label className="flex items-center gap-2 text-sm text-slate-200"><input type="checkbox" checked={accepted} disabled={!mutable} onChange={e=>setAccepted(e.target.checked)}/>O cliente confirmou o aceite deste orçamento</label><button type="button" className={button} disabled={!mutable||!accepted} onClick={()=>void update('accept')}>Registrar aceite do cliente</button></div>}
   <p className="text-sm text-slate-300">A apresentação registra um contato já realizado. O aceite registra a confirmação humana; essas ações não enviam mensagens nem criam cobranças.</p>
  </>}
 </section>;
}
function Quotes({tenantId,unitId,membershipId,pendingRequests}:WorkspaceProps&{unitId:string}){
 const [pending,setPending]=useWorkspacePending<ReturnType<typeof quoteRequest>>(pendingRequests,{tenantId,membershipId,unitId,journey:'quote-create'});
 const choices=useRemote(tenantId,s=>readCommercialChoices(tenantId,s)),[cursors,setCursors]=useState<Array<string|null>>([null]),[draft,setDraft]=useState<QuoteDraft>(()=>pending?{customerId:pending.customerId,opportunityId:pending.opportunityId??'',items:pending.items.map(i=>({catalogItemId:i.catalogItemId,quantity:String(i.quantity)})),discount:amountInput(pending.discountMinor),validUntil:pending.validUntil??''}:blankQuote()),[selected,setSelected]=useState<{id:string;legacy:boolean}|null>(null),[reference,setReference]=useState('');
 const cursor=cursors.at(-1)??null,remote=useRemote(JSON.stringify([tenantId,unitId,cursor]),s=>readCommercialQuotes(tenantId,unitId,s,cursor));
 const refresh=()=>{choices.refresh();remote.refresh();},write=useWrites(refresh);
 const locked=choices.loading||!choices.data||remote.loading||!remote.data||write.busy;
 async function create(e:FormEvent){
  e.preventDefault();if(locked||!choices.data)return;
  let input:ReturnType<typeof quoteRequest>;try{input=pending??quoteRequest(draft,unitId,choices.data,crypto.randomUUID());setPending(input);}catch(e){write.inputError(e);return;}
  const result=await write.run(s=>createCommercialQuote(tenantId,input,s),'Orçamento criado com valores confirmados pelo servidor.');
  if(result.ok){setPending(null);setDraft(blankQuote());setCursors([null]);setSelected({id:result.value.quote.id,legacy:false});}
  else if(isActivityRequestRejected(result.code))setPending(null);
 }
 const eligible=choices.data?.catalog.filter(c=>c.active&&c.priceMinor!==undefined)??[];
 return <div className="space-y-4"><section className={panel} aria-label="Orçamentos comerciais">
  <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold text-white">Orçamentos da unidade {unitId}</h3><button className={button} type="button" disabled={choices.loading||remote.loading||write.busy} onClick={refresh}>Atualizar orçamentos</button></header>
  <Feedback loading={choices.loading||remote.loading} error={write.error||choices.error||remote.error} notice={write.notice}/>
  <form className="space-y-3" aria-label="Novo orçamento" onSubmit={e=>void create(e)}>
   <fieldset className="grid gap-3 sm:grid-cols-2" disabled={locked||!!pending}><legend className="font-medium text-white">Criar orçamento</legend>
    <CustomerFields data={choices.data} customerId={draft.customerId} opportunityId={draft.opportunityId} onChange={(customerId,opportunityId)=>setDraft({...draft,customerId,opportunityId})}/>
    <div className="space-y-3 sm:col-span-2">{draft.items.map((item,index)=><div key={index} className="grid gap-2 rounded-lg border border-slate-700 p-3 sm:grid-cols-[2fr_1fr_auto]">
     <Label text={'Item '+(index+1)}><select className={field} required value={item.catalogItemId} onChange={e=>setDraft({...draft,items:draft.items.map((v,i)=>i===index?{...v,catalogItemId:e.target.value}:v)})}><option value="">Selecione produto ou serviço</option>{eligible.map(c=><option key={c.id} value={c.id}>{c.name} · {moneyText(c.priceMinor!)}</option>)}</select></Label>
     <Label text={'Quantidade '+(index+1)}><input className={field} type="number" min="1" step="1" required value={item.quantity} onChange={e=>setDraft({...draft,items:draft.items.map((v,i)=>i===index?{...v,quantity:e.target.value}:v)})}/></Label>
     <button className={button+' self-end'} type="button" disabled={draft.items.length===1} onClick={()=>setDraft({...draft,items:draft.items.filter((_,i)=>i!==index)})}>Remover item {index+1}</button>
    </div>)}<button type="button" className={button} disabled={draft.items.length>=100} onClick={()=>setDraft({...draft,items:[...draft.items,{catalogItemId:'',quantity:'1'}]})}>Adicionar item</button></div>
    <Label text="Desconto (R$)"><input className={field} inputMode="decimal" value={draft.discount} onChange={e=>setDraft({...draft,discount:e.target.value})}/></Label>
    <Label text="Validade (data, horário e fuso)"><input className={field} placeholder="2026-12-01T14:00-03:00" value={draft.validUntil} onChange={e=>setDraft({...draft,validUntil:e.target.value})}/></Label>
   </fieldset>
   <p className="text-sm text-slate-300">O servidor confirma os preços, calcula o total e preserva uma cópia dos itens e valores no orçamento.</p>
   <button type="submit" className={button} disabled={locked}>{pending?'Reconsultar criação do orçamento':'Criar orçamento'}</button>
   {pending&&<p className="text-sm text-amber-200">A confirmação está pendente. A reconsulta mantém os mesmos itens e a mesma solicitação.</p>}
  </form>
  {remote.data&&<div className="space-y-2">{remote.data.items.length===0?<p className="text-sm text-slate-300">Nenhum orçamento nesta página da unidade.</p>:remote.data.items.map(q=><article key={q.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 p-3"><div className="min-w-0 flex-1"><h4 className="font-semibold text-white">{choices.data?.customers.find(c=>c.id===q.customerId)?.name??'Cliente não localizado'}</h4><p className="text-sm text-slate-300">{quoteStatuses[q.status]} · {moneyText(q.totalMinor)} · {time(q.createdAt)}</p></div><button type="button" className={button} disabled={locked||!!pending} onClick={()=>setSelected({id:q.id,legacy:false})}>Ver orçamento</button></article>)}
   {(cursors.length>1||remote.data.nextCursor)&&<nav aria-label="Páginas dos orçamentos" className="flex flex-wrap items-center gap-2"><button type="button" className={button} disabled={locked||cursors.length===1} onClick={()=>{setSelected(null);setCursors(v=>v.slice(0,-1));}}>Página anterior</button><span className="text-sm text-slate-300">Página {cursors.length}</span><button type="button" className={button} disabled={locked||!remote.data.nextCursor} onClick={()=>{setSelected(null);setCursors(v=>[...v,remote.data!.nextCursor]);}}>Próxima página</button></nav>}
  </div>}
  <form aria-label="Consultar orçamento por referência" className="space-y-2 border-t border-slate-700 pt-3" onSubmit={e=>{e.preventDefault();if(reference.trim())setSelected({id:reference.trim(),legacy:true});}}><Label text="Referência do orçamento"><input className={field} required maxLength={200} pattern="[^/]+" value={reference} onChange={e=>setReference(e.target.value)}/></Label><button className={button} type="submit" disabled={locked||!!pending}>Consultar referência</button><p className="text-sm text-slate-300">Orçamentos antigos sem unidade continuam disponíveis para consulta.</p></form>
 </section>{selected&&<QuoteDetail key={JSON.stringify([tenantId,unitId,selected.id,selected.legacy])} tenantId={tenantId} unitId={unitId} reference={selected.id} legacy={selected.legacy} onChange={remote.refresh}/>}</div>;
}
const expansionStatuses={SUGGESTED:'Sugerida',APPROVAL_REQUIRED:'Aguarda aprovação',APPROVED:'Aprovada',ATTRIBUTED:'Receita atribuída',DISMISSED:'Descartada'};
function Expansions({tenantId,membershipId,pendingRequests}:WorkspaceProps){
 const [pending,setPending]=useWorkspacePending<Parameters<typeof suggestCommercialExpansion>[1]>(pendingRequests,{tenantId,membershipId,journey:'expansion-create'});
 const choices=useRemote(tenantId,s=>readCommercialChoices(tenantId,s)),remote=useRemote(tenantId,s=>readCommercialExpansions(tenantId,s));
 const refresh=()=>{choices.refresh();remote.refresh();},write=useWrites(refresh);
 const blank=()=>({customerId:'',opportunityId:'',catalogItemId:'',type:'UPSELL' as 'UPSELL'|'CROSS_SELL',reason:''});
 const [draft,setDraft]=useState(()=>pending?{customerId:pending.customerId,opportunityId:pending.opportunityId??'',catalogItemId:pending.catalogItemId,type:pending.type,reason:pending.reason}:blank()),[payments,setPayments]=useState<Record<string,string>>({});
 const locked=choices.loading||!choices.data||remote.loading||!remote.data||write.busy;
 const attributed=new Set(remote.data?.expansions.filter(e=>e.status==='ATTRIBUTED').map(e=>e.attributedPaymentId)??[]);
 async function suggest(e:FormEvent){e.preventDefault();if(locked)return;
  const input=pending??{customerId:draft.customerId,...(draft.opportunityId?{opportunityId:draft.opportunityId}:{}),catalogItemId:draft.catalogItemId,type:draft.type,reason:draft.reason.trim(),idempotencyKey:crypto.randomUUID()};
  if(!pending&&(!input.reason||!choices.data?.customers.some(c=>c.id===input.customerId&&c.status==='ACTIVE')||!choices.data.catalog.some(c=>c.id===input.catalogItemId&&c.active&&c.priceMinor!==undefined))){write.inputError(Error('CRM_INPUT_INVALID'));return;}
  setPending(input);const result=await write.run(s=>suggestCommercialExpansion(tenantId,input,s),'Oferta registrada conforme a política da empresa.');
  if(result.ok){setPending(null);setDraft(blank());}else if(isActivityRequestRejected(result.code))setPending(null);
 }
 async function change(row:RevenueExpansion,action:'approve'|'attribute'){if(locked)return;const paymentId=payments[row.id];if(action==='attribute'&&!paymentId)return;await write.run(s=>changeCommercialExpansion(tenantId,row,action,s,paymentId),action==='approve'?'Oferta aprovada para acompanhamento humano.':'Atribuição de receita registrada. Nenhum recebimento novo foi criado.');setPayments({});}
 return <section className={panel} aria-label="Ofertas adicionais">
  <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold text-white">Venda adicional e complementar</h3><button type="button" className={button} disabled={choices.loading||remote.loading||write.busy} onClick={refresh}>Atualizar ofertas</button></header>
  <Feedback loading={choices.loading||remote.loading} error={write.error||choices.error||remote.error} notice={write.notice}/>
  <form className="space-y-3" aria-label="Nova oferta adicional" onSubmit={e=>void suggest(e)}><fieldset className="grid gap-3 sm:grid-cols-2" disabled={locked||!!pending}>
   <legend className="font-medium text-white">Preparar oferta</legend><CustomerFields data={choices.data} customerId={draft.customerId} opportunityId={draft.opportunityId} onChange={(customerId,opportunityId)=>setDraft({...draft,customerId,opportunityId})}/>
   <Label text="Tipo de oferta"><select className={field} value={draft.type} onChange={e=>setDraft({...draft,type:e.target.value as typeof draft.type})}><option value="UPSELL">Venda adicional (upgrade)</option><option value="CROSS_SELL">Venda complementar</option></select></Label>
   <Label text="Produto ou serviço"><select className={field} required value={draft.catalogItemId} onChange={e=>setDraft({...draft,catalogItemId:e.target.value})}><option value="">Selecione o item</option>{choices.data?.catalog.filter(c=>c.active&&c.priceMinor!==undefined).map(c=><option key={c.id} value={c.id}>{c.name} · {moneyText(c.priceMinor!)}</option>)}</select></Label>
   <Label text="Motivo da oferta"><textarea className={field} required maxLength={1000} value={draft.reason} onChange={e=>setDraft({...draft,reason:e.target.value})}/></Label>
  </fieldset><button type="submit" className={button} disabled={locked}>{pending?'Reconsultar oferta':'Preparar oferta'}</button><p className="text-sm text-slate-300">A preparação e a aprovação registram a oferta comercial. Nenhuma mensagem ou cobrança é enviada por estas ações.</p></form>
  {remote.data&&<div className="space-y-3">{remote.data.expansions.length===0?<p className="text-sm text-slate-300">Nenhuma oferta registrada.</p>:remote.data.expansions.map(row=>{
   const eligible=remote.data!.payments.filter(p=>p.customerId===row.customerId&&p.status==='CONFIRMED'&&p.amountMinor>0&&!attributed.has(p.id));
   return <article key={row.id} className="space-y-3 rounded-xl border border-slate-700 p-3"><div className="min-w-0 flex-1"><h4 className="break-words font-semibold text-white">{row.catalogItemName}</h4><p className="text-sm text-slate-300">{choices.data?.customers.find(c=>c.id===row.customerId)?.name??'Cliente não localizado'} · {expansionStatuses[row.status]}</p></div><p className="break-words text-sm text-slate-200">{row.reason}</p><p className="text-sm text-slate-300">Valor sugerido: {moneyText(row.suggestedAmountMinor)}</p>
    {['SUGGESTED','APPROVAL_REQUIRED'].includes(row.status)&&<button type="button" className={button} disabled={locked||!!pending} onClick={()=>void change(row,'approve')}>Aprovar oferta</button>}
    {row.status==='APPROVED'&&<div className="space-y-2"><Label text="Pagamento confirmado para atribuição"><select className={field} value={payments[row.id]??''} disabled={locked||!!pending} onChange={e=>setPayments({...payments,[row.id]:e.target.value})}><option value="">Selecione o pagamento do cliente</option>{eligible.map(p=><option key={p.id} value={p.id}>{moneyText(p.amountMinor)} · {time(p.createdAt)} · {p.id}</option>)}</select></Label><button type="button" className={button} disabled={locked||!!pending||!payments[row.id]} onClick={()=>void change(row,'attribute')}>Registrar atribuição de receita</button>{eligible.length===0&&<p className="text-sm text-slate-300">Nenhum pagamento confirmado elegível deste cliente.</p>}<p className="text-sm text-slate-300">A atribuição classifica a receita já confirmada desse pagamento; não representa um novo recebimento.</p></div>}
    {row.status==='ATTRIBUTED'&&<p className="break-words text-sm text-emerald-200">Receita atribuída: {moneyText(row.attributedRevenueMinor!)} · Pagamento {row.attributedPaymentId}</p>}
   </article>;
  })}</div>}
 </section>;
}
function ScopedOperations({tenantId,membershipId,pendingRequests}:WorkspaceProps){
 const [tab,setTab]=useState<'catalog'|'quotes'|'expansions'>('catalog'),[unitDraft,setUnitDraft]=useState(''),[unit,setUnit]=useState('');
 return <section className="space-y-4" aria-label="Operações comerciais">
  <header className={panel}><h2 className="text-xl font-bold text-white">Catálogo, orçamentos e ofertas</h2><p className="text-sm text-slate-300">Organize os produtos e serviços da empresa, registre propostas por unidade e acompanhe ofertas comerciais.</p><nav className="flex flex-wrap gap-2" aria-label="Jornadas comerciais">{([['catalog','Catálogo'],['quotes','Orçamentos'],['expansions','Ofertas adicionais']] as const).map(([id,label])=><button type="button" key={id} className={button+(tab===id?' bg-emerald-700':'')} aria-pressed={tab===id} onClick={()=>setTab(id)}>{label}</button>)}</nav></header>
  {pendingRequests.scopes(tenantId,membershipId).some(s=>['catalog-create','quote-create','expansion-create'].includes(s.journey))&&<p role="status" className="rounded-lg border border-amber-700 p-3 text-sm text-amber-200">Há solicitações aguardando confirmação nesta sessão. Volte à jornada e à unidade correspondentes para reconsultar a mesma operação.</p>}
  {tab==='catalog'&&<Catalog key={tenantId} tenantId={tenantId} membershipId={membershipId} pendingRequests={pendingRequests}/>}
  {tab==='quotes'&&<><form aria-label="Unidade dos orçamentos" className={panel} onSubmit={e=>{e.preventDefault();if(/^[-A-Za-z0-9_]{1,96}$/.test(unitDraft.trim()))setUnit(unitDraft.trim());}}><Label text="Unidade"><input className={field} required pattern="[-A-Za-z0-9_]{1,96}" maxLength={96} value={unitDraft} onChange={e=>setUnitDraft(e.target.value)}/></Label><button type="submit" className={button}>Selecionar unidade</button><p className="text-sm text-slate-300">Informe a unidade autorizada. O servidor verifica o acesso antes de consultar ou criar orçamentos.</p></form>{unit&&<Quotes key={JSON.stringify([tenantId,unit])} tenantId={tenantId} unitId={unit} membershipId={membershipId} pendingRequests={pendingRequests}/>}</>}
  {tab==='expansions'&&<Expansions key={tenantId} tenantId={tenantId} membershipId={membershipId} pendingRequests={pendingRequests}/>}
 </section>;
}
export function CommercialOperationsPanel({tenantId,role,membershipId,pendingRequests}:WorkspaceProps&{role:string}){
 if(!tenantId||!membershipId||!canAdministerCrm(role))return null;return <ScopedOperations key={JSON.stringify([tenantId,role,membershipId])} tenantId={tenantId} membershipId={membershipId} pendingRequests={pendingRequests}/>;
}
