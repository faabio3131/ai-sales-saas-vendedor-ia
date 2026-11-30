import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {FoodOperationsPanel,exactOrderMessage} from '../src/ui/FoodOperationsPanel';
import type {Order,CreateOrderInput} from '../src/orders/model';
import type {OrderPayment} from '../src/orderPayments/model';
import {ProductionBoard} from '../src/ui/ProductionBoard';
const root=createRoot(document.getElementById('app')!);
const customerId='evo_'+'a'.repeat(64),conversationId='evo_'+'b'.repeat(64);
const before=new Date(Date.now()-60000).toISOString(),at=new Date().toISOString();
let order:Order|null=null,payment:OrderPayment|null=null,mode='AI',foreign=false,firstDraft=true;
let originalKey:string|undefined,created=0;
const calls:{url:string;tenant:string;method:string;body:unknown}[]=[];
const ok=(data:unknown)=>new Response(JSON.stringify({ok:true,data}),{status:200});
const fail=()=>new Response(JSON.stringify({ok:false,error:{code:'FIXTURE'}}),{status:503});
function check(v:unknown,msg:string):asserts v{if(!v)throw Error(msg);}
window.fetch=async(input,init)=>{
 const url=String(input),tenant=new Headers(init?.headers).get('x-tenant-id')??'',method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):undefined;
 calls.push({url,tenant,method,body});
 check(init?.credentials==='same-origin'&&!!tenant,'missing auth');
 const unit=/\/units\/([^/]+)/.exec(url)?.[1]??'main',s={tenantId:tenant,unitId:unit};
 if(url==='/api/customers?view=food&unitId=main')return ok([{tenantId:tenant,id:customerId,name:tenant==='tenant-b'?'Cliente B':'Cliente A',phone:'5511999999999',status:'ACTIVE',externalIdentities:[{source:'evolution',value:unit+':5511999999999'}]}]);
 if(url==='/api/conversations')return ok([{tenantId:tenant,id:conversationId,customerId,channel:'WHATSAPP',externalConversationId:conversationId,status:'OPEN',handlingMode:mode}]);
 if(url.includes('/catalog'))return ok({...s,version:1,effectiveFrom:before,items:[{id:'meal',name:tenant==='tenant-b'?'Prato B':'Marmita A',active:true,kind:'ITEM',priceMinor:2590}],deliveryZones:[{id:'centro',active:true,name:'Centro',feeMinor:500}],promotions:[]});
 if(url.startsWith('/api/business/units/')&&url.endsWith('/active'))return ok({capabilityRegistry:{operationMode:'NATIVE_OPERATIONS'}});
 if(url.endsWith('/queue'))return ok([{...s,orderId:'kds_fixture',orderNumber:9,customerId,state:'QUEUED',version:1,operationMode:'NATIVE_OPERATIONS',fulfillment:{kind:'DELIVERY',zoneId:'centro',address:'Rua Teste 123 CEP 01001000'},assessment:{etaMinutes:35,etaSource:'MERCHANT_CONFIGURED_WINDOW',gpsValidated:false},lines:[{name:'Pizza',quantity:1,size:{name:'Grande'},flavors:[{name:'Calabresa'},{name:'Mussarela'}],border:{name:'Catupiry'},addons:[{name:'Bacon'}]},{name:'Marmita',quantity:1,variant:{name:'Executiva'}},{name:'Combo',quantity:1,comboComponents:[{quantity:2,name:'Refrigerante'}]}]}]);
 if(url.endsWith('/settings')&&unit==='kds-fixture')return ok(null);
 if(url.endsWith('/settings'))return ok({...s,version:1,operationMode:'NATIVE_OPERATIONS',postalRanges:[{zoneId:'centro',fromCep:'01000000',toCep:'01099999'}]});
 if(url.endsWith('/handoff')){check(method==='POST','handoff not explicit');mode='HUMAN';return ok({...s,conversationId,handlingMode:'HUMAN'});}
 if(url==='/api/orders/units/'+unit&&method==='GET')return ok(tenant==='tenant-a'&&order?[foreign?{...order,tenantId:'foreign'}:order]:[]);
 if(url==='/api/orders/units/'+unit&&method==='POST'){
  const v=body as CreateOrderInput;check(v.customerId===customerId&&v.expectedCatalogVersion===1&&v.lines[0].catalogItemId==='meal'&&v.lines[0].quantity===1&&v.fulfillment.kind==='DELIVERY'&&v.fulfillment.zoneId==='centro','draft contract mismatch');
  check(!Object.hasOwn(v,'totalMinor'),'client supplied total');
  if(!order){created++;originalKey=v.idempotencyKey;order={...s,id:'order_fixture_123',orderNumber:1,version:1,customerId,status:'DRAFT',currency:'BRL',catalogVersion:1,businessProfileVersion:1,operationMode:'NATIVE_OPERATIONS',lines:[{catalogItemId:'meal',kind:'ITEM',name:'Marmita A',quantity:1,unitPriceMinor:2590,totalMinor:2590}],fulfillment:v.fulfillment,subtotalMinor:2590,discountMinor:0,deliveryFeeMinor:500,totalMinor:3090,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED',createdBy:'owner',createdAt:before,updatedAt:before};}
  check(v.idempotencyKey===originalKey,'retry changed idempotency');
  if(firstDraft){firstDraft=false;return fail();}
  return ok(order);
 }
 if(url.endsWith('/messages'))return ok([{tenantId:tenant,id:'proof-message',customerId,conversationId,direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',text:exactOrderMessage(order!),occurredAt:at}]);
 if(url.includes('/api/orders/')&&url.endsWith('/confirm')){
  check(order&&body.expectedVersion===order.version&&body.confirmation.totalMinor===3090&&body.confirmation.evidenceRef==='conversation:'+conversationId+':proof-message','confirmation evidence mismatch');
  order={...order,status:'CONFIRMED',version:order.version+1};return ok(order);
 }
 if(url.includes('/api/order-payments/')){
  if(method==='GET')return ok(payment);
  check(order?.status==='CONFIRMED','payment before confirm');
  if(url.endsWith('/collect')){check(payment&&body.amountMinor===3090&&body.expectedVersion===payment.version&&body.receivedMinor===3090&&body.receiptRef==='caixa-fixture','receipt mismatch');payment={...payment,status:'CONFIRMED',version:payment.version+1};order={...order,paymentState:'CONFIRMED',version:order.version+1};return ok(payment);}
  check(body.method==='CASH_ON_DELIVERY'&&typeof body.idempotencyKey==='string','wrong payment');
  payment={...s,id:'pay_fixture',orderId:order.id,customerId,amountMinor:3090,status:'PENDING',method:'CASH_ON_DELIVERY',version:2,currency:'BRL',provider:'OFFLINE',idempotencyKey:body.idempotencyKey,fingerprint:'fixture',createdAt:at,updatedAt:at,createdBy:'owner'};
  order={...order,paymentState:'PENDING',version:order.version+1};return ok(payment);
 }
 if(url.endsWith('/release')){
  check(order?.status==='CONFIRMED'&&payment?.status==='CONFIRMED','release before verified payment');
  order={...order,productionState:'QUEUED',version:order.version+1};return ok({...s,orderId:order.id,state:'QUEUED'});
 }
 throw Error('unexpected endpoint '+url);
};
const text=()=>document.body.textContent??'';
function findButton(label:string){return [...document.querySelectorAll<HTMLButtonElement>('button')].find(x=>x.textContent?.trim()===label);}
function button(label:string){const b=findButton(label);check(b&&!b.disabled,'button unavailable '+label);return b;}
function click(label:string){flushSync(()=>button(label).click());}
async function until(predicate:()=>unknown,msg:string){for(let i=0;i<200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}throw Error(msg+' '+text().slice(0,1800));}
async function readyButton(label:string){await until(()=>{const b=findButton(label);return !!b&&!b.disabled;},'button did not become enabled: '+label);}
function field<T extends HTMLInputElement|HTMLSelectElement>(label:string):T{
 const l=[...document.querySelectorAll('label')].find(x=>x.textContent?.trim().startsWith(label));const e=l?.querySelector<T>('input, select');check(e,'missing field '+label);return e;
}
function change(el:HTMLInputElement|HTMLSelectElement,value:string){const proto=el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;check(setter,'setter missing');flushSync(()=>{setter.call(el,value);el.dispatchEvent(new Event(el instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});}
function mount(t:string,role:string){flushSync(()=>root.render(<FoodOperationsPanel tenantId={t} unitId="main" role={role}/>));}
async function run(){
 mount('tenant-a','DELIVERY');check(!document.querySelector('[aria-label="Cardápio e pedidos alimentares"]')&&calls.length===0,'denied role loaded');
 mount('tenant-a','STAFF');await until(()=>text().includes('Cliente A'),'operator contact unavailable');
 check(calls.some(c=>c.url==='/api/customers?view=food&unitId=main'&&c.tenant==='tenant-a'),'food contact scope missing');
 mount('tenant-a','OWNER');await until(()=>text().includes('Cliente A'),'no customers');
 change(field<HTMLSelectElement>('Cliente'),customerId);click('Assumir atendimento humano');
 await until(()=>text().includes('Atendimento humano ativo'),'handoff missing');
 // Catalog editor is collapsed but its form elements exist. Find the exact
 // composer select by its option value, not a catalog editor field.
 const product=[...document.querySelectorAll<HTMLSelectElement>('select')].find(x=>[...x.options].some(o=>o.value==='meal'));check(product,'no product');
 change(product,'meal');click('Adicionar ao pedido');
 change(field<HTMLSelectElement>('Recebimento'),'DELIVERY');change(field<HTMLInputElement>('Endereço completo'),'Rua Teste 123 CEP 01001000');
 click('Calcular e registrar rascunho');await until(()=>text().includes('Solicitação pendente de verificação'),'uncertain create not retained');
 // The pending operation is visible before the request settles. A real user
 // must wait for the retry control to become enabled; do not bypass disabled.
 await readyButton('Consultar/repetir mesma solicitação');
 check(calls.filter(x=>x.method==='POST'&&x.url==='/api/orders/units/main').length===1,'duplicate create before retry');
 click('Consultar/repetir mesma solicitação');await until(()=>text().includes('Pedido nº 1 — Rascunho'),'draft missing');
 check(created===1&&text().includes('30,90'),'duplicate or wrong total');
 await readyButton('Consultar confirmação recebida');click('Consultar confirmação recebida');await until(()=>text().includes('Mensagem localizada.'),'proof not read');
 await readyButton('Confirmar pedido com evidência');click('Confirmar pedido com evidência');await until(()=>text().includes('Pedido nº 1 — Confirmado')&&text().includes('Nenhum pagamento registrado'),'confirm missing');
 await readyButton('Registrar forma de pagamento combinada');click('Registrar forma de pagamento combinada');await until(()=>text().includes('Aguardando recebimento')&&text().includes('Confirmar recebimento presencial'),'pending COD absent');
 change(field<HTMLInputElement>('Referência do comprovante'),'caixa-fixture');change(field<HTMLInputElement>('Valor efetivamente recebido'),'3090');window.confirm=()=>true;
 await readyButton('Confirmar recebimento presencial');click('Confirmar recebimento presencial');await until(()=>text().includes('Recebimento registrado'),'collection missing');
 await readyButton('Liberar para cozinha');click('Liberar para cozinha');await until(()=>text().includes('Cozinha: Na fila'),'kitchen release absent');
 foreign=true;click('Atualizar cardápio e pedidos');await until(()=>!!document.querySelector('[role=alert]'),'foreign order not rejected');
 check(!text().includes('Pedido nº 1'),'foreign order displayed');
 foreign=false;mount('tenant-b','OWNER');await until(()=>text().includes('Cliente B'),'tenant B not loaded');check(!text().includes('Cliente A')&&!text().includes('Pedido nº 1'),'cross-tenant UI leak');
 check(calls.filter(x=>x.method==='POST'&&x.url==='/api/orders/units/main').length===2,'wrong create call count');
 flushSync(()=>root.render(<ProductionBoard tenantId="tenant-b" role="OWNER" fixedUnitId="kds-fixture"/>));
 await until(()=>text().includes('Pedido nº 9'),'kitchen queue absent');
 check(text().includes('Nenhuma faixa cadastrada')&&!text().includes('Remover faixa'),'invented default delivery range');
 click('Adicionar faixa de CEP');check(field<HTMLInputElement>('CEP inicial').value===''&&field<HTMLInputElement>('CEP final').value==='','postal range prefilled');
 click('Remover faixa');check(text().includes('Nenhuma faixa cadastrada'),'postal range removal failed');
 check(['Grande','Calabresa','Mussarela','Catupiry','Bacon','Executiva','Refrigerante','Rua Teste 123 CEP 01001000'].every(x=>text().includes(x)),'incomplete kitchen or delivery detail');
 check(calls.some(x=>x.url==='/api/fulfillment/units/kds-fixture/queue'&&x.tenant==='tenant-b'),'wrong kitchen scope');
}
run().then(()=>{document.body.dataset.foodUi='PASS';}).catch(e=>{document.body.dataset.foodUi='FAIL';const out=document.createElement('pre');out.textContent=String(e);document.body.append(out);});
