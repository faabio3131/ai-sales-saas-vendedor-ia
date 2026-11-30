import {createRoot} from 'react-dom/client';
import {StrictMode} from 'react';
import {flushSync} from 'react-dom';
import {GovernancePanel} from '../src/ui/GovernancePanel';
import {governanceHash} from '../src/ui/governanceWorkspace';
import {GOVERNED_TOOLS,type ToolRequest,type HumanApproval,type AutonomyPolicy} from '../src/governance/model';

const root=createRoot(document.getElementById('app')!);
const assert=(v:unknown,message:string)=>{if(!v)throw Error(message);};
const wait=async(fn:()=>unknown,message:string)=>{for(let i=0;i<150;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error(message);};
const calls:Array<{path:string;tenant:string;method:string;body:any}>=[];
const now=new Date(Date.now()-60000).toISOString(),actorId='member_fixture';
let tenantId='tenant_alpha',unitId='main',role='OWNER',generation=0,version=1,orderStatus='DRAFT',failPolicy=false,uncertain=false,loseReply=false;
let receiptView:'REAL'|'MISSING'|'RESERVED'|'WRONG_HASH'='REAL';
let orderVersion=1,holdOrder=false;
let delayed:{release:()=>void;signal:AbortSignal}|null=null;
const approvals=new Map<string,HumanApproval>();
const receipts=new Map<string,Record<string,unknown>>();
const policy=(tenant:string,unit:string):AutonomyPolicy=>({tenantId:tenant,unitId:unit,version,mode:'COPILOT',allowedTools:[...GOVERNED_TOOLS],maxOrderMinor:10000,maxPaymentMinor:9000,updatedAt:now,updatedBy:actorId});
const order=(tenant:string,unit:string)=>({id:'order_fixture',tenantId:tenant,unitId:unit,orderNumber:17,customerId:'evo_customer',version:orderVersion,status:orderStatus,totalMinor:7200,paymentState:'CONFIRMED',productionState:'NOT_DISPATCHED',createdAt:now,updatedAt:now,currency:'BRL',lines:[],fulfillment:{kind:'PICKUP'}});
const person=(tenant:string)=>({id:'evo_customer',tenantId:tenant,name:'Cliente sintético',phone:'5513999999999',status:'ACTIVE',externalIdentities:[{source:'evolution',value:unitId+':5513999999999'}]});
const ok=(data:unknown)=>new Response(JSON.stringify({ok:true,data}),{status:200,headers:{'content-type':'application/json'}});
const fail=(code:string,status=409)=>new Response(JSON.stringify({ok:false,error:{code,message:'secret server detail'}}),{status,headers:{'content-type':'application/json'}});
const bodyText=()=>document.body.textContent??'';
const btn=(name:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent?.trim()===name);
function click(name:string){const b=btn(name);assert(b&&!b.disabled&&!b.closest('fieldset:disabled'),'button unavailable: '+name);flushSync(()=>b!.click());}
function control(label:string){const wrapper=Array.from(document.querySelectorAll('label')).find(l=>l.firstChild?.textContent===label);const element=wrapper?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');assert(element,'missing field '+label);return element!;}
function change(label:string,value:string){const node=control(label);const prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(prototype,'value')!.set!;flushSync(()=>{setter.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});}
function check(text:string){const label=Array.from(document.querySelectorAll('label')).find(l=>l.textContent?.includes(text));const node=label?.querySelector<HTMLInputElement>('input[type=checkbox]');assert(node&&!node.disabled,'checkbox missing '+text);flushSync(()=>node!.click());}
function mount(t=tenantId,u=unitId,r=role,fresh=false){tenantId=t;unitId=u;role=r;if(fresh)generation++;flushSync(()=>root.render(<StrictMode><GovernancePanel key={generation} tenantId={t} unitId={u} role={r}/></StrictMode>));}
function openDetails(title:string){const summary=Array.from(document.querySelectorAll('summary')).find(s=>s.textContent?.includes(title));assert(summary,'missing section '+title);if(!(summary!.parentElement as HTMLDetailsElement).open)flushSync(()=>summary!.click());}
async function choose(tool:string){change('Operação governada',tool);await wait(()=>!bodyText().includes('Consultando registros autorizados'),'tool did not load');}
async function approveAndExecute(){
 check('Revisei este comando');click('Aprovar comando');await wait(()=>!!btn('Revogar aprovação do comando'),'approval missing');
 assert(!btn('Editar comando'),'approved command was editable');check('Conferi os dados');click('Executar comando');
 await wait(()=>bodyText().includes('Operação registrada'),'receipt missing');
}
async function run(){
 sessionStorage.clear();
 window.fetch=async(input,init)=>{
  const path=String(input),tenant=new Headers(init?.headers).get('x-tenant-id')??'',method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):undefined;
  assert(!!tenant&&init?.credentials==='same-origin','authenticated scope absent');calls.push({path,tenant,method,body});
  const unit=decodeURIComponent(path.match(/\/units\/([^/?]+)/)?.[1]??'main');
  if(path==='/api/tenancy/context')return ok({tenantId:tenant,userId:actorId,role:'OWNER'});
  if(path.endsWith('/policy')){
   if(method==='PUT'){if(failPolicy){version++;failPolicy=false;return fail('AUTONOMY_POLICY_VERSION_CONFLICT');}assert(body.expectedVersion===version,'stale policy accepted');version++;return ok({...policy(tenant,unit),...body,version});}
   return ok(policy(tenant,unit));
  }
  if(path.endsWith('/approvals')&&method==='POST'){
   assert(!body.command.approvalId&&body.granteeUserId===actorId,'approval authority forged');assert(Date.parse(body.expiresAt)<=Date.now()+3600000,'approval longer than an hour');
   const grant:HumanApproval={id:'grant_fixture_'+approvals.size,tenantId:tenant,unitId:unit,tool:body.command.tool,requestHash:await governanceHash(tenant,unit,body.command),granteeUserId:actorId,approvedBy:actorId,policyVersion:version,maxAmountMinor:body.maxAmountMinor,createdAt:new Date().toISOString(),expiresAt:body.expiresAt,status:'APPROVED'};approvals.set(grant.id,grant);return ok(grant);
  }
  if(path.includes('/approvals/')){
   const id=path.split('/approvals/')[1].split('/')[0],grant=approvals.get(id);if(!grant||grant.tenantId!==tenant||grant.unitId!==unit)return fail('AUTONOMY_APPROVAL_NOT_FOUND',404);
   if(path.endsWith('/revoke')){assert(method==='POST'&&grant.status==='APPROVED','bad revocation');grant.status='REVOKED';}
   return ok(grant);
  }
  if(path.includes('/receipts/')){
   assert(method==='GET'&&body===undefined,'receipt lookup attempted a mutation');
   const id=decodeURIComponent(path.split('/receipts/')[1]),receipt=receipts.get(JSON.stringify([tenant,unit,id]));
   if(!receipt||receiptView==='MISSING')return fail('AUTONOMY_RECEIPT_NOT_FOUND',404);
   return ok(receiptView==='RESERVED'?{...receipt,status:'RESERVED'}:receiptView==='WRONG_HASH'?{...receipt,status:'COMPLETED',requestHash:'f'.repeat(64)}:receipt);
  }
  if(path.endsWith('/execute')){
   const command=body as ToolRequest;
   if(command.tool!=='ORDER_STATUS'){
    const grant=approvals.get(command.approvalId??'');assert(grant?.status==='APPROVED'&&grant.policyVersion===version&&grant.requestHash===await governanceHash(tenant,unit,command),'execution without exact approval');grant!.status='CONSUMED';
   }else assert(!command.approvalId,'read command unnecessarily approved');
   let result:Record<string,unknown>={orderId:'order_fixture',status:'CONFIRMED',totalMinor:7200};
   if(command.tool==='ORDER_DRAFT'){assert(command.payload.customerId==='evo_customer'&&command.payload.expectedCatalogVersion===1&&!Object.hasOwn(command.payload,'totalMinor'),'client invented prices');orderStatus='DRAFT';orderVersion=1;result.status='DRAFT';}
   if(command.tool==='ORDER_CONFIRM'){const proof=command.payload.confirmation as Record<string,unknown>;assert(command.payload.expectedVersion===1&&proof.evidenceRef==='conversation:conversation_fixture:message_fixture'&&proof.totalMinor===7200,'confirmation fabricated');orderStatus='CONFIRMED';orderVersion=2;}
   if(command.tool==='PAYMENT_CREATE'){assert(command.payload.method==='PIX_MANUAL'&&!Object.hasOwn(command.payload,'amountMinor'),'payment amount invented');result={orderId:'order_fixture',paymentId:'payment_fixture',status:'PENDING',method:'PIX_MANUAL'};}
   if(command.tool==='PRODUCTION_RELEASE')result={orderId:'order_fixture',state:'AWAITING_ACK',operationMode:'INTEGRATED_OPERATIONS'};
   if(command.tool==='RECOVERY_PREPARE'){assert(command.payload.candidateId==='candidate_fixture','recovery absent');result={recoveryActionId:'recovery_fixture',status:'PREPARED',outboundSent:false};}
   const receipt={id:'a'.repeat(64),tenantId:tenant,unitId:unit,actorId,tool:command.tool,idempotencyKey:command.idempotencyKey,requestHash:await governanceHash(tenant,unit,command),policyVersion:version,status:uncertain?'REVIEW_REQUIRED':'COMPLETED',createdAt:now,updatedAt:now,...(uncertain?{}:{result}),...(command.approvalId?{approvalId:command.approvalId}:{})};
   receipts.set(JSON.stringify([tenant,unit,command.idempotencyKey]),receipt);
   if(uncertain)return fail('AUTONOMY_EXECUTION_UNCERTAIN');
   if(loseReply){loseReply=false;throw Error('synthetic lost response after commit');}
   return ok(receipt);
  }
  if(path.startsWith('/api/orders/units/')){
   const result=ok([order(tenant,unit)]);if(holdOrder){holdOrder=false;return new Promise<Response>(resolve=>{delayed={signal:init!.signal as AbortSignal,release:()=>resolve(result)};});}return result;
  }
  if(path.startsWith('/api/commerce/'))return ok({tenantId:tenant,unitId:unit,version:1,items:[{id:'item_fixture',name:'Produto do cardápio',kind:'ITEM',active:true,priceMinor:7200,variants:[],addons:[]}],deliveryZones:[],promotions:[],currency:'BRL'});
  if(path.startsWith('/api/customers'))return ok([person(tenant)]);
  if(path.startsWith('/api/fulfillment'))return ok(null);
  if(path.startsWith('/api/recovery'))return ok({items:[{id:'candidate_fixture',tenantId:tenant,customerId:'evo_customer',status:'OPEN',reason:'LOST_OPPORTUNITY',strategy:'Retomar conversa após consentimento',detectedAt:now,createdAt:now,updatedAt:now}],nextCursor:null,customers:[person(tenant)]});
  if(path.includes('/messages'))return ok({items:[{id:'message_fixture',tenantId:tenant,conversationId:'conversation_fixture',customerId:'evo_customer',direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',text:'CONFIRMO PEDIDO order_fixture TOTAL 7200 CENTAVOS',occurredAt:new Date().toISOString()},{id:'message_forged',tenantId:tenant,conversationId:'conversation_fixture',customerId:'evo_customer',direction:'OUTBOUND',senderType:'HUMAN',type:'TEXT',text:'CONFIRMO PEDIDO order_fixture TOTAL 7200 CENTAVOS',occurredAt:new Date().toISOString()}],nextCursor:null});
  if(path.startsWith('/api/conversations'))return ok({items:[{id:'conversation_fixture',tenantId:tenant,customerId:'evo_customer',channel:'WHATSAPP',status:'OPEN',handlingMode:'HUMAN',lastMessageAt:now,updatedAt:now}],nextCursor:null,customers:[person(tenant)]});
  throw Error('unexpected request '+path);
 };
 mount('tenant_alpha','main','OPERATOR');await new Promise(r=>setTimeout(r,20));assert(calls.length===0,'unauthorized role made requests');
 mount('tenant_alpha','main','OWNER');await wait(()=>!!btn('Revisar comando')||!!document.querySelector('select'),'policy missing');
 openDetails('Política vigente');change('Limite de pedido (R$)','150.00');check('Revisei as ferramentas');failPolicy=true;click('Publicar política');await wait(()=>bodyText().includes('A política mudou'),'stale policy not shown');assert(!bodyText().includes('secret server detail'),'raw server error leaked');click('Atualizar política');await wait(()=>bodyText().includes('versão 2'),'policy refresh failed');
 openDetails('Política vigente');check('Revisei as ferramentas');click('Publicar política');await wait(()=>bodyText().includes('versão 3'),'policy not published');
 await choose('ORDER_DRAFT');change('Cliente do pedido','evo_customer');change('Produto','item_fixture');click('Adicionar ao pedido');click('Revisar comando');
 assert(!controlExists('Operação governada'),'prepared command remained mutable');assert(!calls.some(c=>c.path.endsWith('/execute')),'command executed while reviewing');
 check('Revisei este comando');click('Aprovar comando');await wait(()=>!!btn('Revogar aprovação do comando'),'approval not created');assert(!calls.some(c=>c.path.endsWith('/execute')),'approval executed command automatically');
 click('Revogar aprovação do comando');await wait(()=>bodyText().includes('Aprovação Revogada'),'revocation missing');click('Editar comando');
 await choose('ORDER_DRAFT');change('Cliente do pedido','evo_customer');change('Produto','item_fixture');click('Adicionar ao pedido');click('Revisar comando');await approveAndExecute();
 assert(bodyText().includes('Rascunho'),'draft receipt missing');click('Preparar outra operação');
 await choose('ORDER_CONFIRM');change('Pedido da unidade','order_fixture');await wait(()=>controlExists('Conversa do cliente'),'conversation picker absent');await wait(()=>Array.from((control('Conversa do cliente') as HTMLSelectElement).options).length>1,'conversation missing');change('Conversa do cliente','conversation_fixture');await wait(()=>controlExists('Mensagem de confirmação')&&Array.from((control('Mensagem de confirmação') as HTMLSelectElement).options).length>1,'proof messages missing');
 assert(!(control('Mensagem de confirmação') as HTMLSelectElement).querySelector('option[value=message_forged]'),'human text selectable as customer proof');change('Mensagem de confirmação','message_fixture');click('Revisar comando');await approveAndExecute();click('Preparar outra operação');
 for(const tool of ['PAYMENT_CREATE','PRODUCTION_RELEASE','ORDER_STATUS']){
  await choose(tool);change('Pedido da unidade','order_fixture');click('Revisar comando');
  if(tool==='ORDER_STATUS'){assert(!btn('Aprovar comando'),'read approval demanded');check('Conferi os dados');click('Executar comando');await wait(()=>bodyText().includes('Operação registrada'),'read receipt missing');}
  else await approveAndExecute();
  if(tool==='PRODUCTION_RELEASE')assert(bodyText().includes('Aguardando confirmação da integração'),'integration ACK was invented');click('Preparar outra operação');
 }
 await choose('RECOVERY_PREPARE');change('Oportunidade de recuperação','candidate_fixture');click('Revisar comando');await approveAndExecute();assert(bodyText().includes('Nenhuma mensagem foi enviada'),'recovery preparation misreported');
 const executed=calls.filter(c=>c.path.endsWith('/execute'));assert(new Set(executed.map(c=>c.body.tool)).size===6,'not all governed tools covered');assert(new Set(executed.map(c=>c.body.idempotencyKey)).size===6,'keys reused across commands');
 const grant=[...approvals.values()].find(g=>g.status==='REVOKED')!;openDetails('Consultar ou revogar');change('Referência da aprovação',grant.id);click('Consultar aprovação');await wait(()=>bodyText().includes(grant.id),'approval lookup failed');
 click('Preparar outra operação');holdOrder=true;await choosePending('ORDER_STATUS');await wait(()=>!!delayed,'delayed read missing');mount('tenant_beta','branch','OWNER');await wait(()=>calls.some(c=>c.tenant==='tenant_beta'&&c.path.endsWith('/policy')),'scope change not loaded');assert(delayed!.signal.aborted,'scope change did not abort old read');delayed!.release();await new Promise(r=>setTimeout(r,20));assert(!bodyText().includes('Operação registrada')&&!bodyText().includes(grant.id),'old receipt leaked into another scope');
 await choose('PAYMENT_CREATE');change('Pedido da unidade','order_fixture');click('Revisar comando');check('Revisei este comando');click('Aprovar comando');await wait(()=>!!btn('Revogar aprovação do comando'),'new scope approval missing');version++;click('Atualizar política');await wait(()=>bodyText().includes('Este comando não pode ser executado'),'stale approval not blocked');assert(btn('Executar comando')?.closest('fieldset:disabled'),'stale command remained executable');click('Revogar aprovação do comando');await wait(()=>bodyText().includes('Aprovação Revogada'),'stale approval revoke failed');click('Editar comando');
 await choose('PAYMENT_CREATE');change('Pedido da unidade','order_fixture');click('Revisar comando');check('Revisei este comando');click('Aprovar comando');await wait(()=>!!btn('Revogar aprovação do comando'),'uncertain approval absent');uncertain=true;check('Conferi os dados');click('Executar comando');await wait(()=>bodyText().includes('Revisão humana necessária'),'uncertainty missing');
 const uncertainCalls=calls.filter(c=>c.tenant==='tenant_beta'&&c.path.endsWith('/execute')).length;assert(!btn('Executar comando')&&!btn('Editar comando')&&!btn('Preparar outra operação'),'uncertain operation could replay');mount('tenant_beta','branch','OWNER',true);await wait(()=>bodyText().includes('A execução está bloqueada'),'uncertainty did not survive remount');assert(!controlExists('Operação governada'),'reload offered new command');assert(calls.filter(c=>c.tenant==='tenant_beta'&&c.path.endsWith('/execute')).length===uncertainCalls,'uncertain effect repeated');
 receiptView='MISSING';click('Consultar recibo sem repetir');await wait(()=>bodyText().includes('Ainda não há recibo disponível'),'missing receipt unblocked operation');assert(!controlExists('Operação governada'),'404 cleared hold');
 receiptView='RESERVED';click('Consultar recibo sem repetir');await wait(()=>bodyText().includes('ainda está reservada'),'reserved receipt missing');assert(!controlExists('Operação governada'),'reserved receipt cleared hold');
 receiptView='WRONG_HASH';click('Consultar recibo sem repetir');await wait(()=>bodyText().includes('não pertence à empresa'),'wrong command hash was accepted');assert(!controlExists('Operação governada'),'foreign completed receipt cleared hold');
 receiptView='REAL';click('Consultar recibo sem repetir');await wait(()=>bodyText().includes('O recibo exige revisão humana'),'review state missing');assert(!controlExists('Operação governada'),'review receipt cleared hold');
 mount('tenant_alpha','main','OWNER');await wait(()=>controlExists('Operação governada'),'other scope incorrectly locked');
 uncertain=false;loseReply=true;await choose('PAYMENT_CREATE');change('Pedido da unidade','order_fixture');click('Revisar comando');check('Revisei este comando');click('Aprovar comando');await wait(()=>!!btn('Revogar aprovação do comando'),'lost response approval missing');check('Conferi os dados');click('Executar comando');await wait(()=>bodyText().includes('Revisão humana necessária'),'lost response was considered successful');
 const afterCommitCalls=calls.filter(c=>c.tenant==='tenant_alpha'&&c.path.endsWith('/execute')).length;
 mount('tenant_alpha','main','OWNER',true);await wait(()=>bodyText().includes('A execução está bloqueada'),'lost response did not persist');click('Consultar recibo sem repetir');await wait(()=>bodyText().includes('Operação registrada')&&controlExists('Operação governada'),'completed receipt could not release hold');assert(calls.filter(c=>c.tenant==='tenant_alpha'&&c.path.endsWith('/execute')).length===afterCommitCalls,'read reconciliation executed a second effect');
 document.body.dataset.governanceUi='PASS';
}
function controlExists(label:string){return Array.from(document.querySelectorAll('label')).some(l=>l.firstChild?.textContent===label);}
async function choosePending(tool:string){change('Operação governada',tool);}
void run().catch(e=>{document.body.dataset.governanceUi='FAIL';document.body.append(document.createTextNode(e instanceof Error?e.message:'governance fixture failed'));});
