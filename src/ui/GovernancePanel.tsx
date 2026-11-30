import {useEffect,useRef,useState} from 'react';
import {GOVERNED_TOOLS,type AutonomyPolicy,type GovernedMode,type GovernedTool,type HumanApproval,type PublishAutonomyPolicy,type ToolReceipt,type ToolRequest} from '../governance/model';
import type {Order,OrderLineSelection} from '../orders/model';
import type {UnitCatalogRevision} from '../commerce/model';
import type {UnitFulfillmentSettings} from '../fulfillment/model';
import type {Customer} from '../customers/model';
import {LineEditor,deliveryFor,exactOrderMessage} from './FoodOperationsPanel';
import {commercialRequest,scopedList,commercialError} from './commercialWorkspaceApi';
import {readActivity,readActivityMessages,type ActivityRow,type ActivityMessage} from './activityWorkspace';
import {governanceTools,governanceModes,governanceMoney,governanceError,governanceDefiniteRejection,governanceScoped,governancePolicy,governanceActor,governanceApproval,governanceReceipt,governanceRequest,governanceAmount,governanceNeedsApproval,governanceCommand,governanceHash,readGovernanceHold,writeGovernanceHold,clearGovernanceHold,type GovernanceHold} from './governanceWorkspace';

const BOX='rounded-xl border border-slate-700 bg-slate-950/40 p-4 space-y-3';
const FIELD='block w-full min-w-0 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-white';
const BTN='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40';
const PRIMARY=BTN+' bg-violet-800';
const approvalStatuses={APPROVED:'Aprovada',CONSUMED:'Consumida',REVOKED:'Revogada'};
const orderStatuses={DRAFT:'Rascunho',CONFIRMED:'Confirmado',CANCELLED:'Cancelado'};
const paymentMethods={PIX:'Pix do provedor',PAYMENT_LINK:'Link de pagamento',CHECKOUT:'Checkout do provedor',PIX_MANUAL:'Pix manual',CARD_ON_DELIVERY:'Cartão na entrega',CASH_ON_DELIVERY:'Dinheiro na entrega'};
type Props={tenantId:string;unitId:string;role:string};
type Requester=(path:string,method?:'GET'|'POST'|'PUT',body?:unknown)=>Promise<unknown>;
type Prepared={command:ToolRequest;summary:string[];amountMinor:number;policyVersion:number};
const code=(e:unknown)=>e instanceof Error?e.message:undefined;
function initialHold(t:string,u:string):{pending:GovernanceHold|null;unavailable:boolean}{try{return {pending:readGovernanceHold(t,u),unavailable:false};}catch{return {pending:null,unavailable:true};}}

export function GovernancePanel(props:Props){
 if(!['OWNER','ADMIN'].includes(props.role))return null;
 return <GovernanceSession key={JSON.stringify([props.tenantId,props.unitId,props.role])} {...props}/>;
}
function GovernanceSession({tenantId,unitId}:Props){
 const scopeAbort=useRef<AbortController|null>(null),[signal,setSignal]=useState<AbortSignal|null>(null);
 const [policy,setPolicy]=useState<AutonomyPolicy|null>(null),[actorId,setActorId]=useState('');
 const [loading,setLoading]=useState(true),[error,setError]=useState(''),[reload,setReload]=useState(0);
 const prefix='/api/autonomy/units/'+encodeURIComponent(unitId);
 const request:Requester=(path,method='GET',body)=>{const controller=scopeAbort.current;if(!controller||controller.signal.aborted)throw Error('GOVERNANCE_SCOPE_INVALID');return governanceRequest(tenantId,path,controller.signal,method,body);};
 useEffect(()=>{const controller=new AbortController();scopeAbort.current=controller;setSignal(controller.signal);return()=>{controller.abort();if(scopeAbort.current===controller)scopeAbort.current=null;};},[]);
 useEffect(()=>{
  const c=new AbortController();setLoading(true);setError('');
  Promise.all([governanceRequest(tenantId,prefix+'/policy',c.signal),governanceRequest(tenantId,'/api/tenancy/context',c.signal)])
   .then(([p,a])=>{if(!c.signal.aborted){setPolicy(governancePolicy(p,tenantId,unitId));setActorId(governanceActor(a,tenantId));}})
   .catch(e=>{if(!c.signal.aborted){setPolicy(null);setActorId('');setError(governanceError(code(e)));}})
   .finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 },[tenantId,unitId,prefix,reload]);
 return <section aria-label="Política e operações governadas" className="mt-5 min-w-0 space-y-4 rounded-2xl border border-violet-700/40 bg-slate-900 p-4 sm:p-5">
  <header><h2 className="text-xl font-bold text-white">Política, aprovações e exceções</h2><p className="text-sm text-slate-300">Unidade {unitId}. Defina os limites e acompanhe cada operação aprovada. Pedidos, pagamentos e produção continuam sujeitos às verificações dos respectivos módulos.</p></header>
  <button type="button" className={BTN} disabled={loading} onClick={()=>setReload(n=>n+1)}>Atualizar política</button>
  {loading&&<p role="status" className="text-sm text-slate-300">Consultando política e permissão...</p>}
  {error&&<p role="alert" className="text-sm text-rose-300">{error}</p>}
  {policy&&actorId&&signal&&<>
   <PolicyEditor key={policy.version+':'+reload} policy={policy} request={request} prefix={prefix} signal={signal} onSaved={setPolicy}/>
   <CommandWorkspace tenantId={tenantId} unitId={unitId} policy={policy} actorId={actorId} request={request} prefix={prefix} signal={signal} disabled={loading}/>
  </>}
 </section>;
}
function PolicyEditor({policy,request,prefix,signal,onSaved}:{policy:AutonomyPolicy;request:Requester;prefix:string;signal:AbortSignal;onSaved:(p:AutonomyPolicy)=>void}){
 const [mode,setMode]=useState<GovernedMode>(policy.mode),[tools,setTools]=useState<GovernedTool[]>(policy.allowedTools);
 const [orderLimit,setOrderLimit]=useState((policy.maxOrderMinor/100).toFixed(2)),[paymentLimit,setPaymentLimit]=useState((policy.maxPaymentMinor/100).toFixed(2));
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[refreshNeeded,setRefreshNeeded]=useState(false);
 async function publish(){
  if(busy||!confirmed||refreshNeeded)return;
  setBusy(true);setProblem('');
  try{
   const input:PublishAutonomyPolicy={expectedVersion:policy.version,mode,allowedTools:tools,maxOrderMinor:governanceAmount(orderLimit),maxPaymentMinor:governanceAmount(paymentLimit)};
   if(input.maxPaymentMinor>input.maxOrderMinor)throw Error('AUTONOMY_POLICY_INVALID');
   const next=governancePolicy(await request(prefix+'/policy','PUT',input),policy.tenantId,policy.unitId);
   if(next.version!==policy.version+1||next.mode!==input.mode||next.maxOrderMinor!==input.maxOrderMinor||next.maxPaymentMinor!==input.maxPaymentMinor||next.allowedTools.length!==tools.length||next.allowedTools.some(x=>!tools.includes(x)))throw Error('GOVERNANCE_RESPONSE_INVALID');
   if(!signal.aborted)onSaved(next);
  }catch(e){if(!signal.aborted){setProblem(governanceError(code(e)));setRefreshNeeded(!governanceDefiniteRejection(code(e))||code(e)==='AUTONOMY_POLICY_VERSION_CONFLICT');}}
  finally{if(!signal.aborted)setBusy(false);}
 }
 return <details className={BOX}><summary className="cursor-pointer font-semibold text-white">Política vigente · versão {policy.version} · {governanceModes[policy.mode]}</summary>
  <fieldset disabled={busy||refreshNeeded} className="space-y-3">
   <label className="block text-sm text-slate-300">Modo de autonomia<select className={FIELD} value={mode} onChange={e=>{setMode(e.target.value as GovernedMode);setConfirmed(false);}}>{Object.entries(governanceModes).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-sm font-semibold text-white">Ferramentas autorizadas</legend>{GOVERNED_TOOLS.map(t=><label key={t} className="text-sm text-slate-300"><input type="checkbox" checked={tools.includes(t)} onChange={e=>{setTools(v=>e.target.checked?[...v,t]:v.filter(x=>x!==t));setConfirmed(false);}}/> {governanceTools[t]}</label>)}</fieldset>
   <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm text-slate-300">Limite de pedido (R$)<input className={FIELD} inputMode="decimal" value={orderLimit} onChange={e=>{setOrderLimit(e.target.value);setConfirmed(false);}}/></label><label className="text-sm text-slate-300">Limite de cobrança (R$)<input className={FIELD} inputMode="decimal" value={paymentLimit} onChange={e=>{setPaymentLimit(e.target.value);setConfirmed(false);}}/></label></div>
   <p className="text-sm text-slate-400">Assistência e copiloto exigem aprovação específica para escritas. Na autonomia governada, a política e os limites são revalidados pelo servidor. A política não substitui confirmação do cliente, consentimento, habilitação de provedores ou revisão de risco.</p>
   <label className="block text-sm text-slate-200"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Revisei as ferramentas e autorizo estes limites para a unidade.</label>
   <button type="button" className={PRIMARY} disabled={!confirmed} onClick={()=>void publish()}>Publicar política</button>
  </fieldset>
  {problem&&<p role="alert" className="text-sm text-rose-300">{problem}</p>}{refreshNeeded&&<p className="text-sm text-amber-200">Use “Atualizar política” antes de preparar outra alteração.</p>}
 </details>;
}
function CommandWorkspace({tenantId,unitId,policy,actorId,request,prefix,signal,disabled}:{tenantId:string;unitId:string;policy:AutonomyPolicy;actorId:string;request:Requester;prefix:string;signal:AbortSignal;disabled:boolean}){
 const [initial]=useState(()=>initialHold(tenantId,unitId));
 const [hold,setHold]=useState(initial.pending),[reviewStatus,setReviewStatus]=useState('');
 const [prepared,setPrepared]=useState<Prepared|null>(null),[approval,setApproval]=useState<HumanApproval|null>(null),[receipt,setReceipt]=useState<ToolReceipt|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false),[approvalUnknown,setApprovalUnknown]=useState(false);
 const [approveConfirm,setApproveConfirm]=useState(false),[executeConfirm,setExecuteConfirm]=useState(false),[maxAmount,setMaxAmount]=useState(''),[minutes,setMinutes]=useState('15');
 const lock=useRef(false);
 const needsApproval=!!prepared&&governanceNeedsApproval(policy,prepared.command,prepared.amountMinor);
 const stale=prepared!==null&&prepared.policyVersion!==policy.version;
 const approvalUsable=approval?.status==='APPROVED'&&approval.policyVersion===policy.version&&Date.parse(approval.expiresAt)>Date.now();
 const blocked=initial.unavailable||hold!==null;
 function stage(value:Prepared){setPrepared(value);setMaxAmount(((value.command.tool==='ORDER_DRAFT'?policy.maxOrderMinor:value.amountMinor)/100).toFixed(2));setError('');setApproval(null);setReceipt(null);setApproveConfirm(false);setExecuteConfirm(false);}
 function reset(){if(uncertain||approvalUnknown||busy||approval?.status==='APPROVED')return;setPrepared(null);setApproval(null);setReceipt(null);setError('');setExecuteConfirm(false);setApproveConfirm(false);}
 async function approve(){
  if(lock.current||!prepared||!approveConfirm||stale)return;lock.current=true;setBusy(true);setError('');
  let dispatched=false;
  try{
   const limit=governanceAmount(maxAmount),ttl=Number(minutes);
   if(limit<prepared.amountMinor||!Number.isInteger(ttl)||ttl<1||ttl>60)throw Error('GOVERNANCE_INPUT_INVALID');
   const hash=await governanceHash(tenantId,unitId,prepared.command);
   if(signal.aborted)return;
   const expiresAt=new Date(Date.now()+ttl*60000).toISOString();dispatched=true;
   const next=governanceApproval(await request(prefix+'/approvals','POST',{command:prepared.command,granteeUserId:actorId,maxAmountMinor:limit,expiresAt}),tenantId,unitId);
   if(next.tool!==prepared.command.tool||next.requestHash!==hash||next.policyVersion!==prepared.policyVersion||next.granteeUserId!==actorId||next.maxAmountMinor!==limit||next.expiresAt!==expiresAt||next.status!=='APPROVED')throw Error('GOVERNANCE_SCOPE_INVALID');
   if(!signal.aborted)setApproval(next);
  }catch(e){if(!signal.aborted){setError(governanceError(code(e)));if(dispatched&&!governanceDefiniteRejection(code(e)))setApprovalUnknown(true);}}
  finally{lock.current=false;if(!signal.aborted)setBusy(false);}
 }
 async function revoke(){
  if(lock.current||!approval)return;lock.current=true;setBusy(true);setError('');
  try{const next=governanceApproval(await request(prefix+'/approvals/'+encodeURIComponent(approval.id)+'/revoke','POST',{}),tenantId,unitId,approval.id);if(next.status!=='REVOKED')throw Error('GOVERNANCE_RESPONSE_INVALID');if(!signal.aborted){setApproval(next);setExecuteConfirm(false);}}
  catch(e){if(!signal.aborted)setError(governanceError(code(e)));}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
 }
 async function execute(){
  if(lock.current||!prepared||!executeConfirm||stale||uncertain||approvalUnknown||blocked||receipt||needsApproval&&!approvalUsable)return;
  lock.current=true;setBusy(true);setError('');let dispatched=false;
  try{
   const current=governancePolicy(await request(prefix+'/policy'),tenantId,unitId);
   if(current.version!==prepared.policyVersion)throw Error('AUTONOMY_POLICY_VERSION_CONFLICT');
   if(signal.aborted)return;
   const command={...prepared.command,...(needsApproval&&approval?{approvalId:approval.id}:{})};
   const hash=await governanceHash(tenantId,unitId,command);
   if(signal.aborted)return;
   writeGovernanceHold(tenantId,unitId,command,actorId,hash);dispatched=true;
   const result=governanceReceipt(await request(prefix+'/execute','POST',command),tenantId,unitId,actorId,command);
   if(result.requestHash!==hash)throw Error('GOVERNANCE_SCOPE_INVALID');
   if(result.status==='COMPLETED')clearGovernanceHold(tenantId,unitId);
   if(!signal.aborted){setReceipt(result);setUncertain(result.status!=='COMPLETED');if(result.status==='COMPLETED'&&approval)setApproval({...approval,status:'CONSUMED'});}
  }catch(e){
   const known=governanceDefiniteRejection(code(e));
   if(dispatched&&known)clearGovernanceHold(tenantId,unitId);
   if(!signal.aborted){setError(governanceError(code(e)));if(dispatched&&!known)setUncertain(true);}
  }finally{lock.current=false;if(!signal.aborted)setBusy(false);}
 }
 async function reconcile(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');setReviewStatus('');
  try{
   const pending=readGovernanceHold(tenantId,unitId);
   if(!pending||pending.actorId!==actorId||prepared&&prepared.command.idempotencyKey!==pending.key)throw Error('GOVERNANCE_SCOPE_INVALID');
   const command={tool:pending.tool,idempotencyKey:pending.key,...(pending.approvalId?{approvalId:pending.approvalId}:{})};
   const result=governanceReceipt(await request(prefix+'/receipts/'+encodeURIComponent(pending.key)),tenantId,unitId,actorId,command);
   if(result.requestHash!==pending.hash)throw Error('GOVERNANCE_SCOPE_INVALID');
   if(signal.aborted)return;
   if(result.status!=='COMPLETED'){setReviewStatus(result.status==='RESERVED'?'A operação ainda está reservada. Aguarde a revisão; nenhuma ferramenta foi repetida.':'O recibo exige revisão humana. A execução continua bloqueada.');return;}
   clearGovernanceHold(tenantId,unitId);setHold(null);setUncertain(false);setReceipt(result);
   if(approval)setApproval({...approval,status:'CONSUMED'});
  }catch(e){if(!signal.aborted)setError(governanceError(code(e)));}
  finally{lock.current=false;if(!signal.aborted)setBusy(false);}
 }
 return <>
  <article className={BOX} aria-label="Comando governado">
   <h3 className="text-lg font-semibold text-white">Preparar e executar uma operação</h3>
   {!prepared&&receipt&&<ReceiptCard receipt={receipt}/>}
   {blocked?<div role="alert" className="break-words text-sm text-amber-200"><p>Há uma operação pendente de revisão nesta sessão ou o registro de pendências não está disponível. A execução está bloqueada para evitar uma repetição.</p>{hold&&<p>{governanceTools[hold.tool]} · Referência: {hold.key}. Consulte os registros com o responsável pela revisão antes de retomar a operação.</p>}</div>:!prepared?<CommandBuilder tenantId={tenantId} unitId={unitId} policy={policy} disabled={disabled} stage={stage}/>:<>
    <h4 className="font-semibold text-white">{governanceTools[prepared.command.tool]}</h4>
    <ul className="list-disc space-y-1 pl-5 text-sm text-slate-300">{prepared.summary.map((line,i)=><li key={i}>{line}</li>)}</ul>
    <p className="break-words text-xs text-slate-400">Referência imutável: {prepared.command.idempotencyKey} · Política {prepared.policyVersion}</p>
    {stale&&<p role="alert" className="text-sm text-amber-200">A política mudou. Este comando não pode ser executado. Revogue uma aprovação ainda ativa antes de preparar outro comando.</p>}
    {approval&&<ApprovalCard approval={approval}/>}
    {needsApproval&&!approval&&!receipt&&!uncertain&&!approvalUnknown&&<fieldset disabled={busy||disabled||stale} className={BOX}>
     <legend className="px-1 text-sm font-semibold text-white">Aprovação humana específica</legend>
     <p className="text-sm text-slate-300">A aprovação será vinculada ao comando acima e ao seu usuário autenticado. Aprovar não executa a operação.</p>
     <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm text-slate-300">Valor máximo aprovado (R$)<input className={FIELD} inputMode="decimal" value={maxAmount} onChange={e=>{setMaxAmount(e.target.value);setApproveConfirm(false);}}/></label><label className="text-sm text-slate-300">Validade da aprovação (minutos)<input className={FIELD} type="number" min={1} max={60} value={minutes} onChange={e=>{setMinutes(e.target.value);setApproveConfirm(false);}}/></label></div>
     <label className="block text-sm text-slate-200"><input type="checkbox" checked={approveConfirm} onChange={e=>setApproveConfirm(e.target.checked)}/> Revisei este comando e concedo a aprovação descrita.</label>
     <button type="button" className={PRIMARY} disabled={!approveConfirm} onClick={()=>void approve()}>Aprovar comando</button>
    </fieldset>}
    {approval?.status==='APPROVED'&&!receipt&&!uncertain&&<button type="button" className={BTN} disabled={busy||disabled} onClick={()=>void revoke()}>Revogar aprovação do comando</button>}
    {!receipt&&!uncertain&&!approvalUnknown&&<fieldset disabled={busy||disabled||stale||needsApproval&&!approvalUsable} className="space-y-3">
     <label className="block text-sm text-slate-200"><input type="checkbox" checked={executeConfirm} onChange={e=>setExecuteConfirm(e.target.checked)}/> Conferi os dados e solicito a execução deste comando.</label>
     <button type="button" className={PRIMARY} disabled={!executeConfirm} onClick={()=>void execute()}>Executar comando</button>
    </fieldset>}
    {receipt&&<ReceiptCard receipt={receipt}/>}
    {(uncertain||approvalUnknown)&&<p role="alert" className="text-sm text-amber-200">Revisão humana necessária. Preserve a referência acima e confira os registros da operação. Este painel não repetirá o comando nem gerará outra chave para o mesmo resultado incerto.</p>}
    {!uncertain&&!approvalUnknown&&approval?.status!=='APPROVED'&&<button type="button" className={BTN} disabled={busy||disabled} onClick={reset}>{receipt?'Preparar outra operação':'Editar comando'}</button>}
   </>}
   {(hold||uncertain)&&<button type="button" className={BTN} disabled={busy||disabled||initial.unavailable} onClick={()=>void reconcile()}>Consultar recibo sem repetir</button>}
   {reviewStatus&&<p role="status" className="text-sm text-amber-200">{reviewStatus}</p>}
   {error&&<p role="alert" className="text-sm text-rose-300">{error}</p>}
  </article>
  <ApprovalLookup tenantId={tenantId} unitId={unitId} prefix={prefix} request={request} signal={signal} disabled={busy||disabled} onChanged={v=>{if(v.id===approval?.id){setApproval(v);setExecuteConfirm(false);}}}/>
 </>;
}
function ApprovalCard({approval:a}:{approval:HumanApproval}){return <div className="space-y-1 break-words text-sm text-slate-300"><p className="font-semibold text-white">Aprovação {approvalStatuses[a.status]} · {governanceTools[a.tool]}</p><p>Referência: {a.id}</p><p>Política {a.policyVersion} · até {governanceMoney(a.maxAmountMinor)} · válida até {new Date(a.expiresAt).toLocaleString('pt-BR')}</p>{a.status==='APPROVED'&&Date.parse(a.expiresAt)<=Date.now()&&<p className="text-amber-200">A aprovação expirou.</p>}</div>;}
function ReceiptCard({receipt:r}:{receipt:ToolReceipt}){
 const result=r.result??{},known:Record<string,string>={DRAFT:'Rascunho',CONFIRMED:'Confirmado',PENDING:'Aguardando recebimento',PREPARED:'Preparada',APPROVAL_REQUIRED:'Aprovação necessária',APPROVED:'Aprovada',QUEUED:'Na fila de produção',AWAITING_ACK:'Aguardando confirmação da integração',NOT_REQUESTED:'Não solicitado',NOT_DISPATCHED:'Não enviado à produção',RECONCILIATION_REQUIRED:'Requer reconciliação',MANUAL_REVIEW_REQUIRED:'Revisão humana necessária'};
 return <div role="status" className="space-y-2 break-words rounded-lg border border-emerald-900 p-3 text-sm text-slate-300"><p className="font-semibold text-white">{r.status==='COMPLETED'?'Operação registrada':'Revisão humana necessária'}</p><p>Recibo: {r.id}</p>{['orderId','paymentId','recoveryActionId'].map(k=>typeof result[k]==='string'?<p key={k}>{k==='orderId'?'Pedido':k==='paymentId'?'Cobrança':'Ação de recuperação'}: {String(result[k])}</p>:null)}{['status','state','paymentState','productionState'].map(k=>typeof result[k]==='string'&&Object.hasOwn(known,String(result[k]))?<p key={k}>{k==='paymentState'?'Pagamento':k==='productionState'?'Produção':'Situação'}: {known[String(result[k])]}</p>:null)}{Number.isSafeInteger(result.totalMinor)&&<p>Total calculado: {governanceMoney(Number(result.totalMinor))}</p>}{result.requiresAmountReview===true&&<p className="text-amber-200">O total exige revisão de limite antes de avançar.</p>}{result.outboundSent===false&&<p>Recuperação preparada. Nenhuma mensagem foi enviada.</p>}</div>;
}
function ApprovalLookup({tenantId,unitId,prefix,request,signal,disabled,onChanged}:{tenantId:string;unitId:string;prefix:string;request:Requester;signal:AbortSignal;disabled:boolean;onChanged:(a:HumanApproval)=>void}){
 const [id,setId]=useState(''),[found,setFound]=useState<HumanApproval|null>(null),[busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[confirm,setConfirm]=useState(false);
 async function run(revoke=false){
  if(busy||! /^[A-Za-z0-9_:-]{6,90}$/.test(id)||revoke&&!confirm)return;setBusy(true);setProblem('');
  try{const next=governanceApproval(await request(prefix+'/approvals/'+encodeURIComponent(id)+(revoke?'/revoke':''),revoke?'POST':'GET',revoke?{}:undefined),tenantId,unitId,id);if(revoke&&next.status!=='REVOKED')throw Error('GOVERNANCE_RESPONSE_INVALID');if(!signal.aborted){setFound(next);setConfirm(false);onChanged(next);}}
  catch(e){if(!signal.aborted){setFound(null);setProblem(governanceError(code(e)));}}finally{if(!signal.aborted)setBusy(false);}
 }
 return <details className={BOX}><summary className="cursor-pointer font-semibold text-white">Consultar ou revogar uma aprovação</summary><label className="block text-sm text-slate-300">Referência da aprovação<input className={FIELD} value={id} disabled={busy||disabled} onChange={e=>{setId(e.target.value);setFound(null);setConfirm(false);}}/></label><button type="button" className={BTN} disabled={busy||disabled||!/^[A-Za-z0-9_:-]{6,90}$/.test(id)} onClick={()=>void run()}>Consultar aprovação</button>{found&&<ApprovalCard approval={found}/>}{found?.status==='APPROVED'&&<><label className="block text-sm text-slate-200"><input type="checkbox" checked={confirm} disabled={busy||disabled} onChange={e=>setConfirm(e.target.checked)}/> Confirmo a revogação desta aprovação.</label><button type="button" className={BTN} disabled={busy||disabled||!confirm} onClick={()=>void run(true)}>Revogar aprovação consultada</button></>}{problem&&<p role="alert" className="text-sm text-rose-300">{problem}</p>}</details>;
}

function CommandBuilder({tenantId,unitId,policy,disabled,stage}:{tenantId:string;unitId:string;policy:AutonomyPolicy;disabled:boolean;stage:(p:Prepared)=>void}){
 const [tool,setTool]=useState<GovernedTool|' '>(' ');
 return <div className="space-y-3"><label className="block text-sm text-slate-300">Operação governada<select className={FIELD} value={tool} disabled={disabled} onChange={e=>setTool(e.target.value as GovernedTool|' ')}><option value=" ">Selecione uma ferramenta autorizada</option>{policy.allowedTools.map(t=><option key={t} value={t}>{governanceTools[t]}</option>)}</select></label>{!policy.allowedTools.length&&<p className="text-sm text-amber-200">A política ainda não autoriza ferramentas para esta unidade.</p>}{tool!==' '&&policy.allowedTools.includes(tool)&&<ToolForm key={tool} tenantId={tenantId} unitId={unitId} policy={policy} tool={tool} disabled={disabled} stage={stage}/>}</div>;
}
function ToolForm({tenantId,unitId,policy,tool,disabled,stage}:{tenantId:string;unitId:string;policy:AutonomyPolicy;tool:GovernedTool;disabled:boolean;stage:(p:Prepared)=>void}){
 const scopeAbort=useRef<AbortController|null>(null);
 const [orders,setOrders]=useState<Order[]>([]),[customers,setCustomers]=useState<Customer[]>([]),[catalog,setCatalog]=useState<UnitCatalogRevision|null>(null),[settings,setSettings]=useState<UnitFulfillmentSettings|null>(null);
 const [candidates,setCandidates]=useState<ActivityRow[]>([]),[cursor,setCursor]=useState<string|null>(null),[loading,setLoading]=useState(true),[problem,setProblem]=useState('');
 const [selected,setSelected]=useState(''),[lines,setLines]=useState<OrderLineSelection[]>([]),[kind,setKind]=useState<'PICKUP'|'DELIVERY'>('PICKUP'),[address,setAddress]=useState(''),[promotion,setPromotion]=useState('');
 const [method,setMethod]=useState<keyof typeof paymentMethods>('PIX_MANUAL'),[provider,setProvider]=useState(''),[email,setEmail]=useState(''),[cash,setCash]=useState('');
 const [proof,setProof]=useState('');
 const root='/units/'+encodeURIComponent(unitId);
 useEffect(()=>{
  const controller=new AbortController();scopeAbort.current=controller;
  const read=(path:string)=>commercialRequest(tenantId,path,controller.signal);
  async function load(){
   if(tool==='RECOVERY_PREPARE'){
    const page=await readActivity('recovery',tenantId,controller.signal);if(!controller.signal.aborted){setCandidates(page.rows);setCursor(page.nextCursor);}return;
   }
   if(tool==='ORDER_DRAFT'){
    const [c,people,s]=await Promise.all([read('/api/commerce'+root+'/catalog'),read('/api/customers?view=food&unitId='+encodeURIComponent(unitId)),read('/api/fulfillment'+root+'/settings')]);
    const current=c===null?null:governanceScoped<UnitCatalogRevision>(c,tenantId,unitId),fulfillment=s===null?null:governanceScoped<UnitFulfillmentSettings>(s,tenantId,unitId);
    const contacts=scopedList<Customer>(people,tenantId).filter(p=>p.status==='ACTIVE'&&p.id.startsWith('evo_')&&Array.isArray(p.externalIdentities)&&p.externalIdentities.some(i=>i.source==='evolution'&&i.value===unitId+':'+p.phone));
    if(!controller.signal.aborted){setCatalog(current);setSettings(fulfillment);setCustomers(contacts);}return;
   }
   const rows=scopedList<Order>(await read('/api/orders'+root),tenantId).map(o=>governanceScoped<Order>(o,tenantId,unitId));
   if(rows.some(o=>!Number.isSafeInteger(o.version)||!Number.isSafeInteger(o.totalMinor)||o.totalMinor<=0||!Object.hasOwn(orderStatuses,o.status)))throw Error('CRM_RESPONSE_INVALID');
   if(!controller.signal.aborted)setOrders(rows.filter(o=>tool==='ORDER_STATUS'||tool==='ORDER_CONFIRM'&&o.status==='DRAFT'||['PAYMENT_CREATE','PRODUCTION_RELEASE'].includes(tool)&&o.status==='CONFIRMED'));
  }
  void load().catch(e=>{if(!controller.signal.aborted)setProblem(commercialError(code(e)));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>{controller.abort();if(scopeAbort.current===controller)scopeAbort.current=null;};
 },[tenantId,unitId,root,tool]);
 const order=orders.find(o=>o.id===selected),candidate=candidates.find(c=>c.id===selected),customer=customers.find(c=>c.id===selected);
 const fulfillment=kind==='PICKUP'?{kind:'PICKUP' as const}:deliveryFor(address,settings,catalog);
 async function more(){const controller=scopeAbort.current;if(!controller||!cursor||loading)return;setLoading(true);try{const page=await readActivity('recovery',tenantId,controller.signal,cursor);if(!controller.signal.aborted){setCandidates(v=>[...v,...page.rows.filter(row=>!v.some(x=>x.id===row.id))]);setCursor(page.nextCursor);}}catch(e){if(!controller.signal.aborted)setProblem(commercialError(code(e)));}finally{if(!controller.signal.aborted)setLoading(false);}}
 function prepare(){
  setProblem('');try{
   let payload:Record<string,unknown>,summary:string[],amountMinor=order?.totalMinor??0;
   if(tool==='ORDER_DRAFT'){
    if(!catalog||!customer||!lines.length||lines.length>50||!fulfillment)throw Error('GOVERNANCE_INPUT_INVALID');
    payload={customerId:customer.id,expectedCatalogVersion:catalog.version,lines,fulfillment,...(promotion.trim()?{promotionCode:promotion.trim()}:{})};
    summary=['Cliente: '+customer.name,'Cardápio versão '+catalog.version,...lines.map(l=>{
     const item=catalog.items.find(x=>x.id===l.catalogItemId),p=item?.pizza;
     return [item?.name??l.catalogItemId,'× '+l.quantity,item?.variants?.find(v=>v.id===l.variantId)?.name,p?.sizes.find(v=>v.id===l.sizeId)?.name,...(l.flavorIds??[]).map(id=>p?.flavors.find(f=>f.id===id)?.name),p?.borders.find(v=>v.id===l.borderId)?.name,...(l.addonIds??[]).map(id=>(p?.addons??item?.addons??[]).find(a=>a.id===id)?.name)].filter(Boolean).join(' · ');
    }),kind==='PICKUP'?'Retirada na unidade':'Entrega: '+address,...(promotion.trim()?['Cupom: '+promotion.trim()]:[]),'O servidor calculará preços, taxas e total do rascunho.'];
   }else if(tool==='RECOVERY_PREPARE'){
    if(!candidate||candidate.rawStatus!=='OPEN')throw Error('GOVERNANCE_INPUT_INVALID');payload={candidateId:candidate.id};summary=['Cliente: '+candidate.customerName,candidate.summary,'Ação de preparação; nenhum envio de mensagem.'];
   }else{
    if(!order)throw Error('GOVERNANCE_INPUT_INVALID');payload={orderId:order.id};summary=['Pedido '+order.orderNumber+' · '+orderStatuses[order.status],governanceMoney(order.totalMinor)+' · versão '+order.version];
    if(tool==='ORDER_CONFIRM'){if(!proof)throw Error('GOVERNANCE_INPUT_INVALID');payload={...payload,expectedVersion:order.version,confirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:proof,totalMinor:order.totalMinor}};summary.push('Confirmação selecionada na conversa do cliente; autenticidade será verificada ao executar.');}
    if(tool==='PAYMENT_CREATE'){
     const online=['PIX','PAYMENT_LINK','CHECKOUT'].includes(method);
     payload={...payload,method,...(online&&provider.trim()?{providerId:provider.trim()}:{}),...(online&&email.trim()?{payerEmail:email.trim()}:{}),...(method==='CASH_ON_DELIVERY'&&cash?{cashTenderedMinor:governanceAmount(cash)}:{})};summary.push('Forma: '+paymentMethods[method],...(online&&provider.trim()?['Provedor: '+provider.trim()]:[]),...(online&&email.trim()?['E-mail do pagador: '+email.trim()]:[]),...(method==='CASH_ON_DELIVERY'&&cash?['Dinheiro para troco: '+governanceMoney(governanceAmount(cash))]:[]));
    }
    if(tool==='PRODUCTION_RELEASE')summary.push('Liberação sujeita a pagamento, confirmação e modo operacional vigentes.');
   }
   stage({command:governanceCommand(tool,payload),summary,amountMinor,policyVersion:policy.version});
  }catch(e){setProblem(governanceError(code(e)));}
 }
 return <div className="space-y-3">
  {loading&&<p role="status" className="text-sm text-slate-300">Consultando registros autorizados...</p>}
  {problem&&<p role="alert" className="text-sm text-rose-300">{problem}</p>}
  <fieldset disabled={disabled||loading} className="space-y-3">
   {tool==='ORDER_DRAFT'?<>
    <label className="text-sm text-slate-300">Cliente do pedido<select className={FIELD} value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Selecione contato da unidade</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    {catalog?<><LineEditor catalog={catalog} busy={disabled||loading||lines.length>=50} add={l=>setLines(v=>[...v,l])}/><ul className="space-y-2 text-sm text-slate-300">{lines.map((l,i)=><li key={i} className="flex flex-wrap items-center gap-2"><span>{catalog.items.find(x=>x.id===l.catalogItemId)?.name} × {l.quantity}</span><button type="button" className={BTN} onClick={()=>setLines(v=>v.filter((_,n)=>n!==i))}>Remover item {i+1}</button></li>)}</ul></>:!loading&&<p className="text-sm text-amber-200">Publique um cardápio vigente para preparar pedidos.</p>}
    <label className="text-sm text-slate-300">Recebimento<select className={FIELD} value={kind} onChange={e=>setKind(e.target.value as 'PICKUP'|'DELIVERY')}><option value="PICKUP">Retirada</option><option value="DELIVERY">Entrega</option></select></label>{kind==='DELIVERY'&&<label className="text-sm text-slate-300">Endereço completo com CEP<input className={FIELD} maxLength={300} value={address} onChange={e=>setAddress(e.target.value)}/></label>}
    <label className="text-sm text-slate-300">Cupom cadastrado (opcional)<input className={FIELD} maxLength={80} value={promotion} onChange={e=>setPromotion(e.target.value)}/></label>
   </>:tool==='RECOVERY_PREPARE'?<>
    <label className="text-sm text-slate-300">Oportunidade de recuperação<select className={FIELD} value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Selecione uma oportunidade aberta</option>{candidates.filter(c=>c.rawStatus==='OPEN').map(c=><option key={c.id} value={c.id}>{c.customerName} · {c.summary}</option>)}</select></label>{cursor&&<button type="button" className={BTN} onClick={()=>void more()}>Carregar mais oportunidades</button>}<p className="text-sm text-slate-400">Consentimento autenticado para esta unidade será conferido pelo servidor. Preparar não envia mensagens.</p>
   </>:<>
    <label className="text-sm text-slate-300">Pedido da unidade<select className={FIELD} value={selected} onChange={e=>{setSelected(e.target.value);setProof('');}}><option value="">Selecione pedido elegível</option>{orders.map(o=><option key={o.id} value={o.id}>Pedido {o.orderNumber} · {governanceMoney(o.totalMinor)} · {orderStatuses[o.status]}</option>)}</select></label>
    {tool==='ORDER_CONFIRM'&&order&&<ConfirmationPicker key={order.id+':'+order.version} tenantId={tenantId} order={order} onChosen={setProof}/>}
    {tool==='PAYMENT_CREATE'&&<><label className="text-sm text-slate-300">Forma de pagamento<select className={FIELD} value={method} onChange={e=>setMethod(e.target.value as keyof typeof paymentMethods)}>{Object.entries(paymentMethods).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>{['PIX','PAYMENT_LINK','CHECKOUT'].includes(method)&&<><label className="text-sm text-slate-300">Provedor configurado (opcional)<input className={FIELD} value={provider} maxLength={80} onChange={e=>setProvider(e.target.value)}/></label><label className="text-sm text-slate-300">E-mail do pagador (opcional)<input className={FIELD} type="email" value={email} maxLength={254} onChange={e=>setEmail(e.target.value)}/></label></>}{method==='CASH_ON_DELIVERY'&&<label className="text-sm text-slate-300">Dinheiro informado para troco (R$, opcional)<input className={FIELD} inputMode="decimal" value={cash} onChange={e=>setCash(e.target.value)}/></label>}<p className="text-sm text-slate-400">A cobrança utiliza o total do pedido. Provedores, credenciais, flags e comprovação do cliente são verificados pelo servidor.</p></>}
   </>}
   <button type="button" className={PRIMARY} disabled={!selected||tool==='ORDER_CONFIRM'&&!proof||tool==='ORDER_DRAFT'&&(!catalog||!lines.length||!fulfillment)} onClick={prepare}>Revisar comando</button>
  </fieldset>
 </div>;
}
function ConfirmationPicker({tenantId,order,onChosen}:{tenantId:string;order:Order;onChosen:(ref:string)=>void}){
 const scopeAbort=useRef<AbortController|null>(null),[conversations,setConversations]=useState<ActivityRow[]>([]),[cursor,setCursor]=useState<string|null>(null),[selected,setSelected]=useState(''),[messages,setMessages]=useState<ActivityMessage[]>([]),[messageCursor,setMessageCursor]=useState<string|null>(null),[proof,setProof]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const messagesAbort=useRef<AbortController|null>(null);
 useEffect(()=>{const controller=new AbortController();scopeAbort.current=controller;void readActivity('conversations',tenantId,controller.signal).then(page=>{if(!controller.signal.aborted){setConversations(page.rows.filter(c=>c.customerId===order.customerId));setCursor(page.nextCursor);}}).catch(e=>{if(!controller.signal.aborted)setError(commercialError(code(e)));});return()=>{controller.abort();messagesAbort.current?.abort();if(scopeAbort.current===controller)scopeAbort.current=null;};},[tenantId,order.customerId]);
 async function more(){const controller=scopeAbort.current;if(!controller)return;setBusy(true);try{const page=await readActivity('conversations',tenantId,controller.signal,cursor);if(!controller.signal.aborted){setConversations(v=>[...v,...page.rows.filter(c=>c.customerId===order.customerId&&!v.some(x=>x.id===c.id))]);setCursor(page.nextCursor);}}catch(e){if(!controller.signal.aborted)setError(commercialError(code(e)));}finally{if(!controller.signal.aborted)setBusy(false);}}
 async function history(id:string,older=false){
  const controller=scopeAbort.current;if(!controller)return;
  messagesAbort.current?.abort();const c=new AbortController();messagesAbort.current=c;setBusy(true);setError('');
  if(!older){setSelected(id);setMessages([]);setProof('');setMessageCursor(null);onChosen('');}
  if(!id){setBusy(false);return;}
  try{const page=await readActivityMessages(tenantId,{id,customerId:order.customerId},c.signal,older?messageCursor:null);if(!c.signal.aborted&&!controller.signal.aborted){setMessages(v=>older?[...v,...page.rows.filter(m=>!v.some(x=>x.id===m.id))]:page.rows);setMessageCursor(page.nextCursor);}}
  catch(e){if(!c.signal.aborted&&!controller.signal.aborted)setError(commercialError(code(e)));}finally{if(!c.signal.aborted&&!controller.signal.aborted)setBusy(false);}
 }
 const eligible=messages.filter(m=>m.direction==='INBOUND'&&m.sender==='Cliente'&&m.type==='Texto'&&m.text===exactOrderMessage(order)&&Date.parse(m.occurredAt)>=Date.parse(order.updatedAt));
 return <div className={BOX}><p className="text-sm text-slate-300">Selecione a confirmação recebida do cliente para esta versão do pedido. O servidor verificará a evidência autenticada do canal.</p><label className="text-sm text-slate-300">Conversa do cliente<select className={FIELD} value={selected} onChange={e=>void history(e.target.value)}><option value="">Selecione conversa</option>{conversations.map(c=><option key={c.id} value={c.id}>{c.customerName} · {c.summary} · {new Date(c.date).toLocaleString('pt-BR')}</option>)}</select></label>{cursor&&<button type="button" className={BTN} disabled={busy} onClick={()=>void more()}>Carregar mais conversas</button>}{selected&&<><label className="text-sm text-slate-300">Mensagem de confirmação<select className={FIELD} value={proof} disabled={busy} onChange={e=>{setProof(e.target.value);onChosen(e.target.value?'conversation:'+selected+':'+e.target.value:'');}}><option value="">Selecione mensagem compatível</option>{eligible.map(m=><option key={m.id} value={m.id}>{new Date(m.occurredAt).toLocaleString('pt-BR')} · {m.text}</option>)}</select></label>{!busy&&!eligible.length&&<p className="text-sm text-amber-200">Não há confirmação compatível nas mensagens consultadas. Confira a conversa original.</p>}{messageCursor&&<button type="button" className={BTN} disabled={busy} onClick={()=>void history(selected,true)}>Consultar mensagens anteriores</button>}</>}{error&&<p role="alert" className="text-sm text-rose-300">{error}</p>}</div>;
}
