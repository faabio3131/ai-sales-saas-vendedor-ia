import {useEffect,useRef,useState,type FormEvent} from 'react';
import {canAdministerCrm} from '../crm/access';
import type {GovernedPolicy,GovernedRecord,GovernedRef} from '../fiscal/nfcoreGovernanceContract';
import type {FiscalReviewSource} from '../fiscal/nfcoreJournal';
import type {FiscalSourceDomain} from '../fiscal/nfcoreSource';
import {fiscalStatus,fiscalCommand,recordView,approvedReference,policyView,sourceView,preparationView,fiscalMessage,
 type FiscalScope,type FiscalWorkspaceStatus,type PreparationView} from './fiscalWorkspaceApi';

const field='block w-full min-w-0 rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-sm text-white';
const button='min-h-11 rounded-lg border border-slate-600 px-4 py-2 text-sm text-white disabled:opacity-50';
const primary=button+' bg-emerald-700';
const box='rounded-xl border border-slate-700 p-4 space-y-4';
const money=(v:number|null)=>v===null?'Valor não confirmado':new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(v/100);
const stateNames:Record<GovernedRecord['state'],string>={draft:'Aguardando revisão fiscal',approved:'Aprovado pelo NFCore',rejected:'Rejeitado pelo NFCore',revoked:'Revogado pelo NFCore'};
type CatalogKind='recipient'|'product'|'service';
type Kind='nfe'|'nfce'|'nfse';
const kinds:Record<Kind,string>={nfe:'NF-e',nfce:'NFC-e',nfse:'NFS-e — classificação'};
const domains:Record<FiscalSourceDomain,string>={FOOD_ORDER:'Pedido alimentar — ID do pagamento',QUOTE_SALE:'Cotação — ID do handoff fiscal',RETAIL:'Varejo — ID da intenção fiscal',SERVICE_BOOKING:'Serviço concluído — ID da intenção fiscal'};

function useTask(){
 const active=useRef<AbortController|null>(null);
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
 async function run(work:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;
  const controller=new AbortController();active.current=controller;setPending(true);setError('');setMessage('');
  try{await work(controller.signal);}
  catch(e){if(!controller.signal.aborted)setError(fiscalMessage(e));}
  finally{if(active.current===controller){active.current=null;setPending(false);}}
 }
 return {pending,error,message,run,setMessage};
}
function Notices({task}:{task:ReturnType<typeof useTask>}){
 return <>{task.pending&&<p role="status" className="text-sm text-slate-300">Consultando autoridade fiscal...</p>}
 {task.error&&<p role="alert" className="rounded-lg border border-rose-700 p-3 text-sm text-rose-200">{task.error}</p>}
 {task.message&&<p role="status" className="rounded-lg border border-emerald-700 p-3 text-sm text-emerald-200">{task.message}</p>}</>;
}
function RecordView({record}:{record:GovernedRecord}){
 return <div className="rounded-lg bg-slate-950 p-3 text-sm space-y-1"><p className="font-medium text-white">{stateNames[record.state]}</p>
 <p>Versão {record.version} · Validade {new Date(record.expires_at).toLocaleString('pt-BR')}</p>
 <p className="break-all text-slate-400">Referência: {record.external_id}</p>
 <p className="text-slate-400">A aprovação, rejeição e revogação são exclusivas do NFCore.</p></div>;
}
type Descriptor={name:string;label:string;type?:'number'|'checkbox';optional?:boolean;max?:number};
const descriptors:Record<CatalogKind,Descriptor[]>={
 recipient:[{name:'document',label:'CPF/CNPJ (documento fiscal)'},{name:'name',label:'Nome ou razão social'},{name:'street',label:'Logradouro'},
 {name:'number',label:'Número'},{name:'district',label:'Bairro'},{name:'municipality_name',label:'Município'},{name:'municipality_ibge_code',label:'Código IBGE',max:7},
 {name:'state',label:'UF',max:2},{name:'postal_code',label:'CEP (8 dígitos)',max:8},{name:'complement',label:'Complemento',optional:true},
 {name:'state_registration',label:'Inscrição estadual',optional:true},{name:'ie_indicator',label:'Indicador IE (1, 2 ou 9)',type:'number'},
 {name:'final_consumer',label:'Consumidor final',type:'checkbox'}],
 product:[{name:'product_id',label:'ID canônico do produto no NFCore'},{name:'profile_version',label:'Versão do perfil fiscal',type:'number'}],
 service:[{name:'state_code',label:'UF da prestação',max:2},{name:'municipality_ibge_code',label:'Código IBGE',max:7},
 {name:'municipal_service_code',label:'Código de serviço municipal',max:512},{name:'description',label:'Descrição do serviço',max:1000},
 {name:'source_normative',label:'Referência normativa',max:512},{name:'rule_version',label:'Versão da regra',type:'number'},
 {name:'iss_withheld',label:'ISS retido',type:'checkbox'},{name:'national_taxation_code',label:'Código nacional de tributação',optional:true},
 {name:'nbs_code',label:'NBS (9 dígitos)',max:9,optional:true},{name:'municipal_taxation_detail',label:'Detalhe municipal (3 dígitos)',max:3,optional:true}]
};
function FiscalCatalog({scope}:{scope:FiscalScope}){
 const [kind,setKind]=useState<CatalogKind>('recipient'),[externalId,setExternalId]=useState(''),[version,setVersion]=useState('0');
 const [values,setValues]=useState<Record<string,string|boolean>>({}),[expiry,setExpiry]=useState(''),[record,setRecord]=useState<GovernedRecord|null>(null),[confirmed,setConfirmed]=useState(false);
 const retry=useRef<{body:string;key:string}|null>(null),task=useTask();
 function reset(){setRecord(null);setVersion('0');setValues({});setConfirmed(false);retry.current=null;}
 async function lookup(signal:AbortSignal){
  setRecord(null);
  const r=recordView(await fiscalCommand(scope,'query',{kind,externalId},signal),kind,externalId);
  if(signal.aborted)return;setRecord(r);setVersion(String(r.version));task.setMessage('Consulta fiscal atualizada.');
 }
 function submit(e:FormEvent){
  e.preventDefault();if(!confirmed||!expiry)return;
  void task.run(async signal=>{
   const data:Record<string,unknown>={};
   for(const d of descriptors[kind]){
    const v=values[d.name];if(d.optional&&(v===undefined||v===''))continue;
    if(d.type==='checkbox'){if(typeof v!=='boolean')throw Error('NFCORE_WORKSPACE_INPUT_INVALID');data[d.name]=v;}
    else if(d.type==='number'){if(typeof v!=='string'||!v)throw Error('NFCORE_WORKSPACE_INPUT_INVALID');data[d.name]=Number(v);}
    else data[d.name]=typeof v==='string'?v.trim():'';
   }
   const body={kind,externalId,expectedVersion:Number(version),expiresAt:new Date(expiry).toISOString(),data};
   const material=JSON.stringify(body);
   if(retry.current?.body!==material)retry.current={body:material,key:crypto.randomUUID()};
   setRecord(null);
   const r=recordView(await fiscalCommand(scope,'catalog-proposal',body,signal,retry.current.key),kind,externalId);
   if(signal.aborted)return;setRecord(r);setVersion(String(r.version));setValues({});setConfirmed(false);retry.current=null;
   task.setMessage('Proposta registrada. Aguarde a decisão fiscal no NFCore.');
  });
 }
 return <div className={box}>
  <h3 className="text-lg font-semibold">Cadastros fiscais</h3>
  <p className="text-sm text-slate-300">Informe um ID comercial opaco, sem CPF/CNPJ no identificador. Os dados fiscais são enviados ao registro governado, não copiados para o CRM.</p>
  <form aria-label="Proposta de cadastro fiscal" onSubmit={submit} className="space-y-4">
   <fieldset disabled={task.pending} className="grid gap-3 sm:grid-cols-2">
    <label>Tipo de cadastro<select className={field} value={kind} onChange={e=>{setKind(e.target.value as CatalogKind);reset();}}><option value="recipient">Destinatário</option><option value="product">Vínculo de produto</option><option value="service">Perfil de serviço</option></select></label>
    <label>ID comercial<input className={field} required maxLength={128} pattern="[A-Za-z0-9_\-]+" value={externalId} onChange={e=>{setExternalId(e.target.value);reset();}}/></label>
    <div><button type="button" className={button} disabled={!externalId||task.pending} onClick={()=>void task.run(lookup)}>Consultar cadastro</button></div>
    <label>Versão esperada (0 para novo)<input className={field} type="number" min="0" max="2147483645" required value={version} onChange={e=>setVersion(e.target.value)}/></label>
    {descriptors[kind].map(d=><label key={d.name}>{d.label}{d.type==='checkbox'?
     <select className={field} required value={values[d.name]===undefined?'':String(values[d.name])} onChange={e=>{const v=e.target.value;setValues(old=>{const next={...old};if(v==='')delete next[d.name];else next[d.name]=v==='true';return next;});}}><option value="">Selecione explicitamente</option><option value="true">Sim</option><option value="false">Não</option></select>:
     <input className={field} type={d.type??'text'} autoComplete="off" required={!d.optional} maxLength={d.max??120} min={d.type==='number'?1:undefined}
      value={typeof values[d.name]==='string'?String(values[d.name]):''} onChange={e=>setValues(old=>({...old,[d.name]:e.target.value}))}/>}</label>)}
    <label>Validade da proposta<input className={field} type="datetime-local" required value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
    <label className="flex items-center gap-2"><input type="checkbox" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirmo os fatos para revisão fiscal</label>
    <button type="submit" className={primary} disabled={!confirmed||task.pending}>Enviar proposta ao NFCore</button>
   </fieldset>
  </form>
  <Notices task={task}/>{record&&<RecordView record={record}/>}
 </div>;
}
type Mapping={sourceItemId:string;externalId:string;discount:string;freight:string};
type Resolved={policy:GovernedPolicy;recipient:GovernedRef|null;lines:GovernedRef[]};
function FiscalReview({scope}:{scope:FiscalScope}){
 const [domain,setDomain]=useState<FiscalSourceDomain>('FOOD_ORDER'),[recordId,setRecordId]=useState(''),[source,setSource]=useState<FiscalReviewSource|null>(null);
 const [kind,setKind]=useState<Kind>('nfce'),[uf,setUf]=useState(''),[city,setCity]=useState(''),[recipientId,setRecipientId]=useState('');
 const [issuedAt,setIssuedAt]=useState('');
 const [anonymous,setAnonymous]=useState(false),[mappings,setMappings]=useState<Mapping[]>([]),[resolved,setResolved]=useState<Resolved|null>(null);
 const [version,setVersion]=useState('0'),[expiry,setExpiry]=useState(''),[record,setRecord]=useState<GovernedRecord|null>(null);
 const [prepared,setPrepared]=useState<PreparationView|null>(null),[confirmed,setConfirmed]=useState(false),[confirmPrepare,setConfirmPrepare]=useState(false);
 const task=useTask(),selection={domain,recordId};
 function reset(){setSource(null);setResolved(null);setRecord(null);setPrepared(null);setMappings([]);setVersion('0');setIssuedAt('');setConfirmed(false);setConfirmPrepare(false);}
 function invalidate(){setResolved(null);setConfirmed(false);}
 const eligible=!!source&&source.snapshot.amountMinor!==null&&source.snapshot.amountMinor>0&&
  (kind==='nfse'?source.snapshot.state==='SERVICE_CONTRACT_REQUIRED'&&!!source.serviceId:
   source.snapshot.state==='CLASSIFICATION_REQUIRED'&&source.snapshot.settlement==='PSP_VERIFIED'&&source.facts?.method==='PIX');
 const isService=kind==='nfse';
 async function capture(signal:AbortSignal){
  reset();const current=sourceView(await fiscalCommand(scope,'source',selection,signal),scope,domain);
  if(signal.aborted)return;setSource(current);setKind(domain==='SERVICE_BOOKING'?'nfse':'nfce');setAnonymous(false);setRecipientId('');
  setMappings((current.facts?.lines.map(l=>l.sourceItemId)??(current.serviceId?[current.serviceId]:[])).map(sourceItemId=>({sourceItemId,externalId:'',discount:'0',freight:'0'})));
  task.setMessage('Origem comercial conferida.');
 }
 async function checkRefs(signal:AbortSignal){
  if(!source||!eligible)return;
  setResolved(null);setConfirmed(false);
  const policy=policyView(await fiscalCommand(scope,'query',{kind:'policy',externalId:kind},signal),kind);
  const recipient=anonymous&&kind==='nfce'?null:approvedReference(recordView(await fiscalCommand(scope,'query',{kind:'recipient',externalId:recipientId},signal),'recipient',recipientId));
  const refs=new Map<string,GovernedRef>();
  if(new Set(mappings.map(m=>m.externalId)).size>100)throw Error('NFCORE_WORKSPACE_REFERENCE_LIMIT');
  for(const m of mappings){
   if(!refs.has(m.externalId)){
    const k=isService?'service':'product';
    refs.set(m.externalId,approvedReference(recordView(await fiscalCommand(scope,'query',{kind:k,externalId:m.externalId},signal),k,m.externalId)));
   }
  }
  if(signal.aborted)return;setResolved({policy,recipient,lines:mappings.map(m=>refs.get(m.externalId)!)});
  task.setMessage('Referências aprovadas e política vigente consultadas. Confira e envie a proposta.');
 }
 async function lookupReview(signal:AbortSignal){
  if(!source)return;setRecord(null);setPrepared(null);setConfirmPrepare(false);
  const r=recordView(await fiscalCommand(scope,'query',{kind:'review',externalId:source.snapshot.id},signal),'review',source.snapshot.id);
  if(signal.aborted)return;setRecord(r);setVersion(String(r.version));task.setMessage('Situação da revisão atualizada.');
 }
 function propose(e:FormEvent){
  e.preventDefault();if(!source||!resolved||!eligible||!confirmed)return;
  void task.run(async signal=>{
   const review={sourceSnapshotId:source.snapshot.id,sourceFingerprint:source.snapshot.sourceFingerprint,documentKind:kind,
    stateCode:uf.toUpperCase(),municipalityIbgeCode:city,policySha256:resolved.policy.policy_sha256,recipientRef:resolved.recipient,
    lineMappings:mappings.map((m,i)=>({sourceItemId:m.sourceItemId,ref:resolved.lines[i],...(isService?{}:{discountMinor:Number(m.discount),freightMinor:Number(m.freight)})})),
    expectedVersion:Number(version),issuedAt:new Date(issuedAt).toISOString(),expiresAt:new Date(expiry).toISOString()};
   setRecord(null);setPrepared(null);
   const r=recordView(await fiscalCommand(scope,'review-proposal',{selector:selection,review},signal),'review',source.snapshot.id);
   if(signal.aborted)return;setRecord(r);setVersion(String(r.version));setConfirmed(false);setConfirmPrepare(false);
   task.setMessage('Revisão registrada como proposta. Somente o contador autorizado no NFCore poderá aprová-la.');
  });
 }
 async function prepare(signal:AbortSignal){
  if(!source||!record||!confirmPrepare||isService)return;
  const ref=approvedReference(record);
  setPrepared(null);
  const r=preparationView(await fiscalCommand(scope,'prepare',{selector:selection,sourceSnapshotId:source.snapshot.id,
   sourceFingerprint:source.snapshot.sourceFingerprint,approvedReview:ref},signal),source);
  if(signal.aborted)return;setPrepared(r);setConfirmPrepare(false);
  task.setMessage(r.phase==='PREPARED'?'Documento preparado em homologação. Nenhuma nota foi emitida.':'Preparação não concluída. Confira a situação antes de tentar novamente.');
 }
 function mapChange(i:number,patch:Partial<Mapping>){setMappings(old=>old.map((m,j)=>j===i?{...m,...patch}:m));invalidate();}
 return <div className={box}>
  <h3 className="text-lg font-semibold">Revisão de operação comercial</h3>
  <p className="text-sm text-slate-300">Selecione o identificador persistido da origem. Preços, quantidades, valores e evidência de pagamento são lidos do backend, nunca digitados como autoridade fiscal.</p>
  <fieldset disabled={task.pending} className="grid gap-3 sm:grid-cols-2">
   <label>Origem comercial<select className={field} value={domain} onChange={e=>{setDomain(e.target.value as FiscalSourceDomain);reset();}}>{Object.entries(domains).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>ID do registro de origem<input className={field} maxLength={256} value={recordId} onChange={e=>{setRecordId(e.target.value);reset();}}/></label>
   <button type="button" className={button} disabled={!recordId||task.pending} onClick={()=>void task.run(capture)}>Conferir origem</button>
  </fieldset>
  {source&&<>
   <div className="rounded-lg bg-slate-950 p-3 text-sm space-y-1">
    <p>Total comercial: <strong>{money(source.snapshot.amountMinor)}</strong></p>
    <p>Evidência: {source.snapshot.settlement==='PSP_VERIFIED'?'PSP verificado':source.snapshot.settlement==='DEPOSIT_ONLY'?'Somente depósito':source.snapshot.settlement==='OPERATOR_RECORDED'?'Registro manual':'Não verificada'}</p>
    <p>Fato comercial em {new Date(source.snapshot.occurredAt).toLocaleString('pt-BR')}</p>
    <p className="break-all text-xs text-slate-400">Snapshot: {source.snapshot.id}</p>
    {!eligible&&<p role="alert" className="text-amber-300">A origem não está elegível para este fluxo. Não é possível inferir quitação ou classificação.</p>}
   </div>
   <form aria-label="Proposta de revisão fiscal" onSubmit={propose} className="space-y-3">
    <fieldset disabled={task.pending||!eligible} className="grid gap-3 sm:grid-cols-2">
     <label>Documento<select className={field} value={kind} onChange={e=>{setKind(e.target.value as Kind);setAnonymous(false);invalidate();}}>
      {source.snapshot.eligibleKinds.map(k=><option key={k} value={k}>{kinds[k]}</option>)}</select></label>
     <label>UF do emissor<input className={field} required pattern="[A-Za-z]{2}" maxLength={2} value={uf} onChange={e=>{setUf(e.target.value);invalidate();}}/></label>
     <label>Data e hora fiscal para revisão<input className={field} type="datetime-local" required value={issuedAt} onChange={e=>{setIssuedAt(e.target.value);invalidate();}}/><span className="text-xs text-slate-400">Informe explicitamente o momento fiscal; o pagamento não define a data de emissão.</span></label>
     <label>Município IBGE do emissor<input className={field} required pattern="[0-9]{7}" maxLength={7} value={city} onChange={e=>{setCity(e.target.value);invalidate();}}/></label>
     {kind==='nfce'&&<label className="flex items-center gap-2"><input type="checkbox" checked={anonymous} onChange={e=>{setAnonymous(e.target.checked);invalidate();}}/> Consumidor não identificado (sujeito à política)</label>}
     {!(anonymous&&kind==='nfce')&&<label>ID do destinatário aprovado<input className={field} required value={recipientId} onChange={e=>{setRecipientId(e.target.value);invalidate();}}/></label>}
     <label>Versão esperada (0 para nova)<input className={field} type="number" min="0" max="2147483645" required value={version} onChange={e=>setVersion(e.target.value)}/></label>
     <label>Validade da revisão<input className={field} type="datetime-local" required value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
     <div className="sm:col-span-2 space-y-3">
      <p className="text-sm">Vincule cada item ao cadastro fiscal aprovado. {isService?'Valor bruto da prestação, sem declarar quitação.':'Alocações explícitas de desconto e frete em centavos, sem alterar preço.'}</p>
      {!isService&&source.facts&&<p className="text-sm text-slate-300">Desconto total: {money(source.facts.discountMinor)} · Frete total: {money(source.facts.freightMinor)}</p>}
      {mappings.map((m,i)=><div key={i} className="rounded-lg border border-slate-700 p-3 space-y-2">
       <p className="break-all">Item {i+1}: {m.sourceItemId}</p>
       {!isService&&source.facts&&<p className="text-sm">{source.facts.lines[i].quantity} × {money(source.facts.lines[i].unitPriceMinor)} = {money(source.facts.lines[i].totalMinor)}</p>}
       <label>ID do vínculo fiscal<input className={field} required value={m.externalId} onChange={e=>mapChange(i,{externalId:e.target.value})}/></label>
       {!isService&&<div className="grid grid-cols-2 gap-2">
        <label>Desconto em centavos<input className={field} required type="number" min="0" step="1" value={m.discount} onChange={e=>mapChange(i,{discount:e.target.value})}/></label>
        <label>Frete em centavos<input className={field} required type="number" min="0" step="1" value={m.freight} onChange={e=>mapChange(i,{freight:e.target.value})}/></label>
       </div>}{resolved&&<p className="text-sm text-emerald-300">Referência aprovada · versão {resolved.lines[i].version}</p>}
      </div>)}
     </div>
     <button type="button" className={button} disabled={task.pending||!eligible||mappings.some(m=>!m.externalId)||(!(anonymous&&kind==='nfce')&&!recipientId)} onClick={()=>void task.run(checkRefs)}>Conferir política e referências</button>
     {resolved&&<p className="text-sm break-all">Política {resolved.policy.policy_id} · versão {resolved.policy.version}</p>}
     <label className="flex items-center gap-2"><input type="checkbox" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirmo a proposta para revisão pelo NFCore</label>
     <button type="submit" className={primary} disabled={!resolved||!confirmed||task.pending}>Enviar revisão ao NFCore</button>
    </fieldset>
   </form>
   <div className="border-t border-slate-700 pt-3 space-y-3">
    <button type="button" className={button} disabled={task.pending} onClick={()=>void task.run(lookupReview)}>Consultar situação da revisão</button>
    {record&&<RecordView record={record}/>}
    {record?.state==='approved'&&Date.parse(record.expires_at)>Date.now()&&!isService&&<>
     <label className="flex items-center gap-2"><input type="checkbox" checked={confirmPrepare} disabled={task.pending} onChange={e=>setConfirmPrepare(e.target.checked)}/> Solicito apenas a preparação em homologação</label>
     <p className="text-xs text-slate-300">A preparação usa o tipo de documento vinculado à proposta aprovada; o seletor acima é apenas para novas propostas.</p>
     <button type="button" className={primary} disabled={!confirmPrepare||task.pending} onClick={()=>void task.run(prepare)}>Preparar documento fiscal</button>
    </>}
    {isService&&<p className="text-sm text-amber-300">NFS-e: somente classificação. Não há preparação nem emissão habilitada neste contrato.</p>}
    {prepared&&<div className="rounded-lg bg-slate-950 p-3 text-sm space-y-1"><p>{prepared.phase==='PREPARED'?'Preparado, não emitido':prepared.phase==='SOURCE_CHANGED_REVIEW'?'Origem alterada — revisão necessária':'Preparação não confirmada — consulte novamente'}</p>
     {prepared.preparedDocumentId&&<p className="break-all">Referência de preparação: {prepared.preparedDocumentId}</p>}
     <p>Nenhuma autorização de emissão.</p></div>}
   </div>
  </>}
  <Notices task={task}/>
 </div>;
}
export function FiscalGovernancePanel({tenantId,role}:{tenantId:string;role:string}){
 const [status,setStatus]=useState<FiscalWorkspaceStatus|null>(null),[error,setError]=useState(''),[reload,setReload]=useState(0);
 const [selectedUnit,setSelectedUnit]=useState('');
 const [tab,setTab]=useState<'catalog'|'review'>('catalog');
 useEffect(()=>{
  setStatus(null);setSelectedUnit('');setError('');
  if(!canAdministerCrm(role))return;
  const controller=new AbortController();
  fiscalStatus(tenantId,controller.signal).then(r=>{if(!controller.signal.aborted){setStatus(r);setSelectedUnit(r.unitId??'');}})
   .catch(e=>{if(!controller.signal.aborted)setError(fiscalMessage(e));});
  return()=>controller.abort();
 },[tenantId,role,reload]);
 if(!canAdministerCrm(role))return null;
 return <section aria-label="Fiscal e NFCore" className="rounded-2xl border border-slate-700 bg-slate-900/70 p-4 sm:p-5 space-y-4 text-slate-200">
  <header><h2 className="text-xl font-semibold text-white">Fiscal e NFCore</h2>
   <p className="text-sm text-slate-300">Homologação interna · NFCore é a autoridade fiscal independente. O AtendeVendeIA propõe fatos comerciais; não aprova, não transmite e não emite notas.</p></header>
  {error&&<p role="alert" className="text-rose-200">{error}</p>}
  {!status&&!error&&<p role="status">Verificando integração fiscal...</p>}
  {status&&!status.enabled&&<p role="status" className="text-amber-300">Integração fiscal governada não habilitada para esta empresa. Nenhuma chamada fiscal será realizada.</p>}
  <button type="button" className={button} onClick={()=>{setStatus(null);setSelectedUnit('');setReload(v=>v+1);}}>Atualizar disponibilidade</button>
  {status?.enabled&&status.tenantId===tenantId&&<label className="block max-w-xl">Unidade fiscal
   <select className={field} value={selectedUnit} onChange={e=>setSelectedUnit(e.target.value)}>
    <option value="">Selecione a unidade autorizada</option>
    {status.unitIds.map(unit=><option key={unit} value={unit}>{unit}</option>)}
   </select>
  </label>}
  {status?.enabled&&status.tenantId===tenantId&&status.unitIds.includes(selectedUnit)&&<>
   <p className="text-sm">Unidade fiscal vinculada: <strong>{selectedUnit}</strong></p>
   <div className="flex flex-wrap gap-2"><button type="button" aria-pressed={tab==='catalog'} className={tab==='catalog'?primary:button} onClick={()=>setTab('catalog')}>Cadastros fiscais</button>
    <button type="button" aria-pressed={tab==='review'} className={tab==='review'?primary:button} onClick={()=>setTab('review')}>Revisão e preparação</button></div>
   {tab==='catalog'?<FiscalCatalog key={tenantId+':'+selectedUnit} scope={{tenantId,unitId:selectedUnit}}/>:
    <FiscalReview key={tenantId+':'+selectedUnit} scope={{tenantId,unitId:selectedUnit}}/>}
  </>}
 </section>;
}
