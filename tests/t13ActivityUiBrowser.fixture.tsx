import type {Root} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {WorkspacePendingRequests} from '../src/ui/workspacePending';
import {CommercialActivityPanel} from '../src/ui/CommercialActivityPanel';
const at='2026-11-30T12:00:00.000Z';
const assert=(value:unknown,message:string)=>{if(!value)throw Error('ACTIVITY: '+message);};
const wait=async(fn:()=>unknown,message:string)=>{for(let i=0;i<120;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('ACTIVITY: '+message);};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const ok=(data:unknown)=>json({ok:true,data});
export async function runActivityBrowserFixture(root:Root){
 const pendingRequests=new WorkspacePendingRequests();
 const oldFetch=window.fetch,oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 const created:string[]=[],revoked:string[]=[];
 URL.createObjectURL=blob=>{const url=oldCreate.call(URL,blob);created.push(url);return url;};
 URL.revokeObjectURL=url=>{revoked.push(url);oldRevoke.call(URL,url);};
 const calls:Array<{path:string;method:string;tenant:string;body?:any;signal?:AbortSignal}>=[];
 let mediaFault=true;
 let revision=0,loseSendAck=true,conflict=false,badScope=false,denied=false,holdList=false,holdSend=false;
 type Deferred={resolve:(response:Response)=>void;response:Response;signal?:AbortSignal};
 let held:Deferred|undefined;
 const stamp=()=>new Date(Date.parse(at)+ ++revision*1000).toISOString();
 const conversations=Array.from({length:26},(_,i)=>({id:'c'+i,tenantId:'a',customerId:'customer'+i,status:'OPEN',handlingMode:i===0?'AI':'HUMAN',channel:'WHATSAPP',lastMessageAt:at,updatedAt:at}));
 const b={...conversations[0],tenantId:'b',id:'b-conversation',customerId:'b-customer'};
 const messages:any[]=[{id:'media',tenantId:'a',conversationId:'c0',customerId:'customer0',direction:'INBOUND',senderType:'CUSTOMER',type:'IMAGE',mediaRef:'internal-media-reference',occurredAt:at,text:'Anexo recebido'},{id:'recent',tenantId:'a',conversationId:'c0',customerId:'customer0',direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',occurredAt:at,text:'Mensagem recente'}];
 const followups:any[]=[],recoveries:any[]=[],receipts=new Map<string,any>();
 const names=(items:any[])=>items.map(r=>({id:r.customerId,tenantId:r.tenantId,name:r.tenantId==='b'?'Cliente empresa B':r.id==='c25'?'Cliente segunda página':'Cliente '+r.customerId})).filter((v,i,a)=>a.findIndex(x=>x.id===v.id)===i);
 window.fetch=async(input,init)=>{
  const path=String(input),url=new URL(path,'https://fixture.invalid'),method=init?.method??'GET',tenant=new Headers(init?.headers).get('x-tenant-id')??'',body=init?.body?JSON.parse(String(init.body)):undefined;
  assert(path.startsWith('/api/')&&init?.credentials==='same-origin'&&!!tenant,'unscoped/external request');
  calls.push({path,method,tenant,body,signal:init?.signal??undefined});
  if(denied){denied=false;return json({ok:false,error:{code:'DENIED',message:'internal fixture secret'}},403);}
  if(method==='GET'&&['/api/conversations','/api/followups','/api/recovery'].includes(url.pathname)){
   assert(url.searchParams.get('limit')==='25','list is not bounded');
   const source=url.pathname==='/api/conversations'?(tenant==='a'?conversations:[b]):url.pathname==='/api/followups'?followups:recoveries;
   const scoped=source.filter(row=>row.tenantId===tenant),start=url.searchParams.has('cursor')?25:0;
   let items=scoped.slice(start,start+25);
   if(badScope){badScope=false;items=[{...conversations[0],tenantId:'foreign'}];}
   const result=ok({items,customers:names(items),nextCursor:start+25<scoped.length?'page-2':null});
   if(holdList){holdList=false;return new Promise<Response>(resolve=>{held={resolve,response:result,signal:init?.signal??undefined};});}
   return result;
  }
  const conversationMatch=/^\/api\/conversations\/([^/]+)(.*)$/.exec(url.pathname);
  if(conversationMatch){
   const row=tenant==='a'?conversations.find(v=>v.id===conversationMatch[1]):b;
   assert(row&&row.tenantId===tenant,'conversation scope lost');const suffix=conversationMatch[2];
   if(method==='GET'&&suffix==='')return ok(row);
   if(method==='GET'&&suffix==='/messages'){
    assert(url.searchParams.get('limit')==='25','history unbounded');
    return ok({items:tenant==='b'?[]:url.searchParams.has('cursor')?[{...messages[1],id:'old',occurredAt:'2026-11-20T10:00:00Z',text:'Mensagem antiga'}]:messages,nextCursor:tenant==='a'&&!url.searchParams.has('cursor')?'older-page':null});
   }
   if(method==='GET'&&suffix==='/messages/media/media'){const mediaTenant=mediaFault?'foreign':tenant;mediaFault=false;return ok({tenantId:mediaTenant,conversationId:row!.id,messageId:'media',contentType:'image/png',fileName:'anexo.png',contentBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6WQAAAAASUVORK5CYII='});}
   if(method==='POST'&&suffix==='/handling'){
    if(conflict){conflict=false;row!.updatedAt=stamp();return json({ok:false,error:{code:'CRM_CONCURRENT_STATE_CHANGED',message:'internal fixture secret'}},409);}
    assert(body.expectedUpdatedAt===row!.updatedAt,'stale handling revision');row!.handlingMode=body.handlingMode;row!.updatedAt=stamp();return ok(row);
   }
   if(method==='POST'&&suffix==='/send'){
    const existing=receipts.get(body.idempotencyKey);
    if(existing)return ok({message:existing,status:'SENT',duplicate:true,conversation:row});
    assert(body.expectedUpdatedAt===row!.updatedAt&&row!.handlingMode==='HUMAN','send authorization/revision not checked');
    const message={...messages[1],id:'out-'+body.idempotencyKey,direction:'OUTBOUND',senderType:'HUMAN',type:'TEXT',text:body.text,occurredAt:stamp()};messages.push(message);receipts.set(body.idempotencyKey,message);row!.updatedAt=stamp();
    const result=ok({message,status:'SENT',duplicate:false,conversation:row});
    if(holdSend){holdSend=false;return new Promise<Response>(resolve=>{held={resolve,response:result,signal:init?.signal??undefined};});}
    if(loseSendAck){loseSendAck=false;return json({ok:false,error:{code:'UNCERTAIN',message:'internal fixture secret'}},502);}
    return result;
   }
  }
  if(method==='POST'&&url.pathname==='/api/followups'){
   const found=followups.find(r=>r.idempotencyKey===body.idempotencyKey);if(found)return ok(found);
   assert(body.customerId==='customer0'&&body.conversationId==='c0','followup context lost');
   const row={...body,id:'followup',tenantId:tenant,status:'SCHEDULED',updatedAt:stamp()};followups.push(row);return ok(row);
  }
  if(method==='POST'&&url.pathname.startsWith('/api/followups/')){
   const row=followups[0];assert(body.expectedUpdatedAt===row.updatedAt&&!Object.hasOwn(body,'idempotencyKey'),'followup revision/internal key wrong');
   row.status=url.pathname.endsWith('/cancel')?'CANCELLED':body.outcome;row.updatedAt=stamp();return ok(row);
  }
  if(method==='POST'&&url.pathname==='/api/recovery/detect'){
   const row={id:'recovery',tenantId:tenant,customerId:'customer0',status:'OPEN',reason:'LOST_OPPORTUNITY',strategy:'Confirmar interesse',detectedAt:at,updatedAt:stamp()};if(recoveries.length)return ok([]);recoveries.push(row);return ok([row]);
  }
  if(method==='POST'&&url.pathname==='/api/recovery/recovery/actions'){
   const row=recoveries[0];assert(row.updatedAt===body.expectedUpdatedAt,'recovery stale revision');row.status='ACTION_PREPARED';row.updatedAt=stamp();
   return ok({id:'action',tenantId:tenant,customerId:row.customerId,candidateId:row.id,status:'APPROVAL_REQUIRED',requiresHumanApproval:true});
  }
  throw Error('Unexpected activity request '+method+' '+path);
 };
 const panel=()=>document.querySelector<HTMLElement>('section[aria-label="Central de atendimentos"]');
 const history=()=>panel()?.querySelector<HTMLElement>('section[aria-label="Histórico de mensagens"]');
 const form=(name:string)=>panel()?.querySelector<HTMLFormElement>('form[aria-label="'+name+'"]')!;
 const button=(name:string,scope:ParentNode=panel()!)=>{const b=Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(n=>n.textContent?.trim()===name);assert(b&&!b.disabled,'button unavailable '+name);return b!;};
 const hasButton=(name:string,scope:ParentNode|null|undefined=panel())=>Array.from(scope?.querySelectorAll<HTMLButtonElement>('button')??[]).some(b=>b.textContent?.trim()===name&&!b.disabled);
 const click=(name:string,scope?:ParentNode)=>flushSync(()=>button(name,scope).click());
 function change(name:string,value:string,scope:ParentNode){
  const label=Array.from(scope.querySelectorAll('label')).find(l=>l.firstChild?.textContent===name);
  const input=label?.querySelector<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>('input,textarea,select');assert(input,'field unavailable '+name);
  const prototype=input instanceof HTMLSelectElement?HTMLSelectElement.prototype:input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  const setter=Object.getOwnPropertyDescriptor(prototype,'value')!.set!;
  flushSync(()=>{setter.call(input,value);input!.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});
 }
 const mount=(tenantId:string,role:string)=>flushSync(()=>root.render(<CommercialActivityPanel tenantId={tenantId} role={role} membershipId={tenantId+'-member'} pendingRequests={pendingRequests}/>));
 const ready=()=>wait(()=>hasButton('Atualizar registros'),'list not ready');
 const historyReady=()=>wait(()=>hasButton('Atualizar histórico',history()),'history not ready');
 try{
  for(const role of ['MANAGER','ATTENDANT','STAFF','VIEWER','UNKNOWN']){mount('a',role);assert(!panel()&&!calls.length,'unauthorized central mounted');}
  mount('a','OWNER');await ready();
  assert(calls.length===1&&calls[0].path==='/api/conversations?limit=25','central downloaded the customer directory');
  click('Próxima página');await ready();assert(panel()?.textContent?.includes('Cliente segunda página'),'second server page absent');
  assert(calls.at(-1)?.path.includes('cursor=page-2'),'cursor not propagated');click('Página anterior');await ready();
  click('Ver conversa');await historyReady();assert(!hasButton('Enviar mensagem',history()),'AI-owned conversation allows human send');
  click('Mensagens anteriores');await historyReady();assert(history()?.textContent?.includes('Mensagem antiga')&&!history()?.textContent?.includes('Mensagem recente'),'history page wrong');
  click('Mais recentes');await historyReady();
  click('Abrir anexo');await wait(()=>!!history()?.querySelector('[role=alert]'),'foreign media scope accepted');assert(!history()?.querySelector('img')&&created.length===0,'foreign media rendered');
  click('Abrir anexo');await wait(()=>!!history()?.querySelector('img'),'authorized media absent');
  assert(created.length===1&&!history()?.innerHTML.includes('internal-media-reference'),'raw media reference exposed');
  click('Assumir atendimento humano');await historyReady();assert(history()?.textContent?.includes('WhatsApp · Humano'),'handoff not reflected');
  change('Mensagem','Resposta manual',form('Enviar mensagem humana'));click('Enviar mensagem',form('Enviar mensagem humana'));
  await historyReady();await wait(()=>hasButton('Reconsultar envio',history()),'uncertain send not reconcilable');
  assert(history()?.querySelector('textarea')?.disabled,'uncertain message editable');
  assert(!history()?.textContent?.includes('internal fixture secret'),'raw send error leaked');
  click('Retornos programados');await ready();click('Conversas');await ready();click('Ver conversa');await historyReady();assert(hasButton('Reconsultar envio',history()),'tab navigation discarded send request');
  flushSync(()=>root.render(<div>Outra rota</div>));mount('a','OWNER');await ready();click('Ver conversa');await historyReady();assert(hasButton('Reconsultar envio',history())&&history()?.querySelector('textarea')?.value==='Resposta manual','route navigation discarded send payload');
  click('Reconsultar envio',form('Enviar mensagem humana'));await historyReady();await wait(()=>hasButton('Retornar ao atendimento IA',history()),'send receipt not confirmed');
  const sends=calls.filter(c=>c.path.endsWith('/send'));assert(sends.length===2&&sends[0].body.idempotencyKey===sends[1].body.idempotencyKey,'retry changed idempotency key');
  assert(messages.filter(m=>m.text==='Resposta manual').length===1&&history()?.querySelector('textarea')?.value==='','duplicate message or draft not cleared');
  change('Motivo do retorno','Verificar satisfação',form('Agendar retorno'));change('Data do retorno (com fuso)','2026-12-01T14:00',form('Agendar retorno'));click('Agendar retorno',form('Agendar retorno'));
  await wait(()=>form('Agendar retorno').querySelector('[role=alert]'),'timezone omission accepted');assert(followups.length===0,'invalid date reached backend');
  change('Data do retorno (com fuso)','2026-12-01T14:00-03:00',form('Agendar retorno'));click('Agendar retorno',form('Agendar retorno'));await historyReady();await wait(()=>followups.length===1,'followup not created');
  conflict=true;click('Retornar ao atendimento IA');await historyReady();await wait(()=>history()?.querySelector('[role=alert]'),'conflict hidden');assert(!history()?.textContent?.includes('internal fixture secret'),'conflict leaked detail');
  click('Retornar ao atendimento IA');await historyReady();assert(history()?.textContent?.includes('WhatsApp · IA'),'return to AI absent');
  click('Retornos programados');await ready();assert(revoked.length===created.length,'media blob retained after leaving history');
  change('Resultado do retorno','RETRY',panel()!);click('Registrar resultado');await ready();assert(panel()?.textContent?.includes('Nova tentativa'),'followup outcome missing');
  click('Cancelar retorno');await ready();assert(panel()?.textContent?.includes('Cancelado')&&!hasButton('Registrar resultado'),'cancelled followup still actionable');
  click('Recuperação de vendas');await ready();click('Identificar oportunidades de recuperação');await ready();await wait(()=>hasButton('Preparar ação de recuperação'),'recovery detect absent');
  click('Preparar ação de recuperação');await ready();assert(panel()?.textContent?.includes('aprovação humana continua necessária'),'preparation mislabeled as execution');
  assert(calls.filter(c=>c.path.endsWith('/send')).length===2,'followup/recovery sent a message');
  click('Conversas');await ready();badScope=true;click('Atualizar registros');await ready();assert(!!panel()?.querySelector('[role=alert]')&&!hasButton('Ver conversa'),'foreign scope rendered');
  click('Atualizar registros');await ready();denied=true;click('Atualizar registros');await ready();assert(!!panel()?.querySelector('[role=alert]')&&!hasButton('Ver conversa'),'denial rendered empty/operational state');
  click('Atualizar registros');await ready();holdList=true;click('Atualizar registros');await wait(()=>!!held,'list request not held');
  mount('b','ADMIN');await ready();assert(held?.signal?.aborted,'old tenant list not cancelled');held!.resolve(held!.response);await new Promise(r=>setTimeout(r,60));
  assert(panel()?.textContent?.includes('Cliente empresa B')&&!panel()?.textContent?.includes('Cliente customer0'),'late tenant response leaked');
  mount('a','OWNER');await ready();click('Ver conversa');await historyReady();click('Assumir atendimento humano');await historyReady();
  change('Mensagem','Resposta interrompida pela troca de empresa',form('Enviar mensagem humana'));held=undefined;holdSend=true;click('Enviar mensagem',form('Enviar mensagem humana'));await wait(()=>!!held,'mutation not held');
  mount('b','ADMIN');await ready();const pendingWrite=held as Deferred|undefined;assert(pendingWrite?.signal?.aborted,'old tenant write not aborted');pendingWrite!.resolve(pendingWrite!.response);await new Promise(r=>setTimeout(r,60));
  assert(!panel()?.textContent?.includes('Mensagem enviada')&&!panel()?.textContent?.includes('Resposta interrompida'),'late mutation notice leaked');
  const count=calls.length;mount('b','STAFF');assert(!panel(),'role downgrade retains central');await new Promise(r=>setTimeout(r,30));assert(calls.length===count,'role downgrade fetches private records');
  assert(calls.every(c=>c.path.startsWith('/api/')),'media fetched provider URL');document.body.dataset.activityUi='PASS';
 }finally{flushSync(()=>root.render(null));window.fetch=oldFetch;URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
}
