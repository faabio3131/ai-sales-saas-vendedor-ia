import {useEffect,useRef,useState} from 'react';
import {QrCode} from 'lucide-react';
type Status='DISABLED'|'NOT_PROVISIONED'|'DISCONNECTED'|'PAIRING'|'CONNECTED'|'UNKNOWN';
type Overview={status:Status;connected:boolean;qrCode?:string;expiresInSeconds?:number;commercialEnabled:false;reconciliationRequired?:boolean;selfService?:'REQUIRED'|'PENDING'|'READY'|'BLOCKED';confirmationAvailable?:true};
const labels:Record<Status,string>={DISABLED:'Homologação pendente',NOT_PROVISIONED:'Aguardando configuração segura',DISCONNECTED:'Desconectado',PAIRING:'Aguardando leitura ou confirmação',CONNECTED:'Sessão conectada',UNKNOWN:'Estado remoto não confirmado'};
const messages:Record<string,string>={
 EVOLUTION_PROVISION_PHONE_INVALID:'Informe um número brasileiro válido, com DDD.',
 EVOLUTION_PROVISION_PHONE_CONFLICT:'Já existe uma solicitação para outro número nesta unidade.',
 EVOLUTION_PROVISION_EXISTING_BINDING:'Existe uma configuração anterior que precisa ser reconciliada com segurança.',
 EVOLUTION_PROVISION_RECONCILIATION_REQUIRED:'A preparação não pôde ser confirmada. A operação deverá ser reconciliada.',
 EVOLUTION_OWNER_REQUIRED:'Somente o proprietário pode configurar o WhatsApp.',
 EVOLUTION_UNIT_NOT_CONFIGURED:'Cadastre a empresa e a unidade primeiro.',
 EVOLUTION_PLAN_REQUIRED:'É necessário um plano ativo com atendimento por IA.',
 SUBSCRIPTION_INACTIVE:'Ative um plano antes de conectar.',
 SUBSCRIPTION_OUT_OF_PERIOD:'O período do plano terminou.',
 EVOLUTION_META_ACTIVE_CONFLICT:'Já existe uma conexão Meta ativa nesta unidade. Solicite a troca segura de canal.',
 EVOLUTION_BUSY:'Outra operação está em andamento. Verifique a conexão antes de tentar novamente.',
 EVOLUTION_INSTANCE_NOT_PROVISIONED:'A instância comercial ainda precisa ser provisionada.',
 EVOLUTION_VAULT_DENIED:'A credencial exclusiva ainda não foi liberada.',
 EVOLUTION_WEBHOOK_MISMATCH:'Não foi possível confirmar a configuração segura do webhook.',
 EVOLUTION_OWNER_UNVERIFIED:'O número conectado não corresponde ao número autorizado da unidade.',
 EVOLUTION_PHONE_OR_CHANNEL_CONFLICT:'O número ou canal já possui um vínculo incompatível.',
 EVOLUTION_LEASE_EXPIRED:'A operação expirou. Verifique o estado da conexão.',
 EVOLUTION_UNREACHABLE:'Evolution temporariamente indisponível. Tente novamente.',
 EVOLUTION_VAULT_UNAVAILABLE:'O cofre de credenciais está indisponível.',
 EVOLUTION_VAULT_INVALID:'A credencial está inválida. Solicite revisão da configuração segura.',
 EVOLUTION_VAULT_BINDING_MISMATCH:'A credencial não corresponde a esta unidade.',
 EVOLUTION_LOGOUT_RECONCILIATION_REQUIRED:'A conexão está fechada, mas o encerramento da sessão não foi comprovado. Solicite reconciliação segura antes de trocar de canal.',
 EVOLUTION_NO_ACTIVE_BINDING:'Não há sessão registrada para encerrar. Verifique a conexão antes de tentar novamente.',
 EVOLUTION_LOGOUT_UNCONFIRMED:'O encerramento remoto não foi confirmado. Verifique o estado antes de tentar novamente.',
};
const genericError='Não foi possível verificar a conexão. Tente novamente.';
export function EvolutionConnectionCard({tenantId,unitId}:{tenantId:string;unitId:string}){
 const [data,setData]=useState<Overview|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [expires,setExpires]=useState(0);
 const [remaining,setRemaining]=useState(0);
 const active=useRef<AbortController|null>(null);
 const [phone,setPhone]=useState('');
 const autoQr=useRef(false);
 const pollCount=useRef(0);
 const localPhone=phone.replace(/\D/g,'');
 const validPhone=/^[1-9][0-9]{9,10}$/.test(localPhone);
 const root='/api/channels/evolution/units/'+encodeURIComponent(unitId);
 async function request(action:''|'connect'|'confirm'|'disconnect',expectedOwnerPhone?:string){
  if(active.current)return;
  const ctrl=new AbortController();active.current=ctrl;setBusy(true);setError('');
  if(action!==''){setData(old=>old?{...old,qrCode:undefined}:null);setExpires(0);}
  try{
   const response=await fetch(root+(action?'/'+action:''),{
    method:action?'POST':'GET',credentials:'same-origin',cache:'no-store',
    headers:{'x-tenant-id':tenantId,...(expectedOwnerPhone?{'content-type':'application/json'}:{})},
    ...(expectedOwnerPhone?{body:JSON.stringify({expectedOwnerPhone})}:{}),signal:ctrl.signal});
   const result=await response.json().catch(()=>null) as {ok:boolean;data?:Overview;error?:{code:string}}|null;
   if(ctrl.signal.aborted)return;
   if(!response.ok||result?.ok!==true||!result.data||typeof result.data.status!=='string'||!Object.hasOwn(labels,result.data.status)||
    (result.data.selfService!==undefined&&!['REQUIRED','PENDING','READY','BLOCKED'].includes(result.data.selfService))||
    (result.data.confirmationAvailable!==undefined&&(result.data.confirmationAvailable!==true||result.data.selfService!=='READY'||result.data.status!=='PAIRING'||!!result.data.reconciliationRequired))||
    (result.data.qrCode!==undefined&&(action!=='connect'||result.data.status!=='PAIRING'||typeof result.data.qrCode!=='string'||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(result.data.qrCode)||result.data.qrCode.length>220100||!Number.isInteger(result.data.expiresInSeconds)||result.data.expiresInSeconds!<1||result.data.expiresInSeconds!>30))||
    result.data.connected!==(result.data.status==='CONNECTED')||result.data.commercialEnabled!==false||result.data.reconciliationRequired!==undefined&&typeof result.data.reconciliationRequired!=='boolean'){
    const code=result?.error?.code;
    if(action==='disconnect'&&(code==='EVOLUTION_LOGOUT_RECONCILIATION_REQUIRED'||code==='EVOLUTION_LOGOUT_UNCONFIRMED'))
     setData(old=>old?{status:'UNKNOWN',connected:false,commercialEnabled:false,reconciliationRequired:true}:old);
    setError(typeof code==='string'&&Object.hasOwn(messages,code)?messages[code]:genericError);return;
   }
   const d=result.data;
   // A read-only poll must not erase the current QR or extend its lifetime.
   const retainQr=action===''&&d.status==='PAIRING'&&d.selfService==='READY'&&!d.reconciliationRequired&&expires>Date.now();
   setData(old=>retainQr&&old?.qrCode?{...d,qrCode:old.qrCode}:d);
   if(d.selfService==='BLOCKED'||d.connected||d.qrCode)autoQr.current=false;
   if(d.selfService==='PENDING')setPhone('');
   if(!retainQr){
    const seconds=d.status==='PAIRING'&&d.qrCode?d.expiresInSeconds??0:0;
    setRemaining(seconds);setExpires(seconds?Date.now()+seconds*1000:0);
   }
  }catch{if(!ctrl.signal.aborted)setError(genericError);}
  finally{if(active.current===ctrl){active.current=null;if(!ctrl.signal.aborted)setBusy(false);}}
 }
 useEffect(()=>{autoQr.current=false;pollCount.current=0;setPhone('');void request('');return ()=>{active.current?.abort();active.current=null;autoQr.current=false;};},[root,tenantId]);
 useEffect(()=>{
  if(data?.selfService==='READY'&&data.status==='DISCONNECTED'&&autoQr.current&&!busy&&!error){autoQr.current=false;void request('connect');return;}
  if(data?.selfService!=='PENDING'||error)return;
  const timer=window.setInterval(()=>{
   if(active.current)return;
   if(pollCount.current>=48){autoQr.current=false;setError('A preparação está demorando mais que o esperado. Use Verificar conexão para consultar novamente.');return;}
   pollCount.current++;void request('');
  },2500);
  return ()=>window.clearInterval(timer);
 },[data?.selfService,data?.status,busy,error,root,tenantId]);
 useEffect(()=>{
  // Automatic confirmation is limited to the current explicitly requested QR,
  // stops on error/expiry, and never runs for a legacy or paused session.
  if(data?.selfService!=='READY'||data.status!=='PAIRING'||data.reconciliationRequired||busy||error||expires<=Date.now())return;
  if(data.confirmationAvailable){void request('confirm');return;}
  const timer=window.setInterval(()=>{if(!active.current&&Date.now()<expires)void request('');},2500);
  return ()=>window.clearInterval(timer);
 },[data?.selfService,data?.status,data?.confirmationAvailable,data?.reconciliationRequired,busy,error,expires,root,tenantId]);
 useEffect(()=>{
  if(!expires)return;
  const tick=()=>{const left=Math.max(0,Math.ceil((expires-Date.now())/1000));setRemaining(left);
   if(left===0){setData(old=>old?{...old,qrCode:undefined}:old);setExpires(0);}};
  const timer=window.setInterval(tick,500);tick();return ()=>window.clearInterval(timer);
 },[expires]);
 const required=data?.selfService==='REQUIRED';
 const pendingProvision=data?.selfService==='PENDING';
 const blockedProvision=data?.selfService==='BLOCKED';
 const available=!!data&&data.status!=='DISABLED'&&data.status!=='NOT_PROVISIONED';
 return <article className="rounded-xl border border-emerald-500/40 bg-slate-950/40 p-4" aria-label="WhatsApp por QR Code">
  <h3 className="flex items-center gap-2 text-lg font-semibold text-white"><QrCode className="h-5 w-5 text-emerald-400"/> WhatsApp por QR Code</h3>
  <p className="mt-1 text-sm font-medium text-emerald-300">Evolution API · opção principal</p>
  <p className="mt-2 text-sm text-slate-300">Conecte o número da sua empresa pelo celular. A sessão é exclusiva desta unidade.</p>
  <p className="mt-3 text-sm text-slate-200" role="status">{busy?'Consultando Evolution...':data?(error?'Último estado conhecido: ':'')+labels[data.status]:'Estado não verificado'}</p>
  {error&&<p role="alert" className="mt-2 text-sm text-rose-300">{error}</p>}
  {(data?.status==='UNKNOWN'||data?.reconciliationRequired)&&<p className="mt-2 text-sm text-amber-200">A troca de canal permanece bloqueada. Durante a reconciliação, o atendimento desta unidade fica pausado pelo servidor. Reconecte somente o mesmo número autorizado, confirme a sessão e solicite um novo encerramento. Se o plano estiver inativo ou a reconexão não for possível, solicite revogação assistida à operação.</p>}
  {required&&<label className="mt-3 block text-sm text-slate-200">Número do WhatsApp (DDD + número)<input type="tel" autoComplete="tel-national" maxLength={20} inputMode="tel" value={phone} onChange={e=>setPhone(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-white"/><span className="mt-1 block text-xs text-slate-300">Use o número da empresa que você vai confirmar pelo QR Code. O sistema cria a conexão exclusiva automaticamente.</span></label>}
  {pendingProvision&&<p role="status" className="mt-3 text-sm text-emerald-200">Preparando sua conexão exclusiva. O QR Code será solicitado após a confirmação do provisionamento.</p>}
  {blockedProvision&&<p role="alert" className="mt-3 text-sm text-amber-200">A preparação não pôde ser confirmada. Nenhuma sessão foi liberada; solicite reconciliação segura.</p>}
  {data?.qrCode&&remaining>0&&<div className="mt-3 rounded-lg bg-white p-3">
   <img alt="QR Code temporário para conectar o WhatsApp" src={data.qrCode} className="mx-auto h-48 w-48" />
   <p className="mt-2 text-center text-sm text-slate-950">WhatsApp → Aparelhos conectados → Conectar aparelho. Expira em {remaining}s.</p>
   {data.selfService==='READY'&&!data.reconciliationRequired&&<p className="mt-1 text-center text-xs text-slate-800">Após a leitura, a confirmação será automática.</p>}
  </div>}
  <div className="mt-3 flex flex-wrap gap-2">
   <button type="button" disabled={busy||pendingProvision||blockedProvision||(!available&&!required)||data?.connected||(required&&!validPhone)} onClick={()=>{if(required){autoQr.current=true;pollCount.current=0;void request('connect','55'+localPhone);}else void request('connect');}} className="min-h-11 rounded-lg bg-emerald-500 px-3 text-sm font-semibold text-slate-950 disabled:opacity-50">{data?.status==='PAIRING'?'Gerar novo QR Code':'Conectar WhatsApp'}</button>
   <button type="button" disabled={busy} onClick={()=>void request(data?.status==='PAIRING'||data?.status==='UNKNOWN'?'confirm':'')} className="min-h-11 rounded-lg border border-slate-600 px-3 text-sm text-white disabled:opacity-50">Verificar conexão</button>
   {available&&data?.status!=='DISCONNECTED'&&<button type="button" disabled={busy} onClick={()=>{if(window.confirm('Desconectar o WhatsApp desta unidade?'))void request('disconnect');}} className="min-h-11 rounded-lg border border-slate-600 px-3 text-sm text-white disabled:opacity-50">Desconectar</button>}
  </div>
  <p className="mt-3 text-sm text-slate-400">Pareamento não libera atendimento automático, mensagens comerciais nem cobrança.</p>
 </article>;
}
