import type {Root} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {WorkspacePendingRequests} from '../src/ui/workspacePending';
import {CommercialOperationsPanel} from '../src/ui/CommercialOperationsPanel';
const at='2026-11-30T12:00:00.000Z';
const assert=(v:unknown,message:string)=>{if(!v)throw Error('COMMERCIAL: '+message);};
const wait=async(fn:()=>unknown,message:string)=>{for(let i=0;i<120;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('COMMERCIAL: '+message);};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const ok=(data:unknown)=>json({ok:true,data});
export async function runCommercialOperationsBrowserFixture(root:Root){
 const pendingRequests=new WorkspacePendingRequests();
 const original=window.fetch,calls:Array<{path:string;method:string;tenant:string;body?:any}>=[];
 const customers=[{id:'c1',tenantId:'a',name:'Cliente principal',status:'ACTIVE'},{id:'c2',tenantId:'a',name:'Cliente da segunda página',status:'ACTIVE'}];
 const catalog:any[]=[{id:'p1',tenantId:'a',type:'PRODUCT',name:'Produto inicial',active:true,priceMinor:1000,currency:'BRL',description:'Descrição inicial',externalRef:'SKU/1',createdAt:at,updatedAt:at},{id:'s1',tenantId:'a',type:'SERVICE',name:'Serviço de instalação',active:true,priceMinor:2000,currency:'BRL',createdAt:at,updatedAt:at}];
 const quotes:any[]=[],details=new Map<string,any[]>(),offers:any[]=[],requests=new Map<string,any>();
 const payments=[{id:'pay-good',tenantId:'a',customerId:'c1',status:'CONFIRMED',amountMinor:5000,currency:'BRL',method:'PIX',createdAt:at},{id:'pay-other',tenantId:'a',customerId:'c2',status:'CONFIRMED',amountMinor:10000,currency:'BRL',method:'PIX',createdAt:at},{id:'pay-pending',tenantId:'a',customerId:'c1',status:'PENDING',amountMinor:8000,currency:'BRL',method:'PIX',createdAt:at}];
 let rev=0,catalogAck=true,quoteAck=true,offerAck=true,quoteConflict=true,catalogConflict=false,badCatalog=false,denyOffer=true,holdQuote=false,holdCatalogWrite=false;
 type Deferred={resolve:(response:Response)=>void;response:Response;signal?:AbortSignal};let held:Deferred|undefined;
 const stamp=()=>new Date(Date.parse(at)+ ++rev*1000).toISOString();
 const qbase={id:'page-two',tenantId:'a',unitId:'unit-a',version:1,customerId:'c2',status:'DRAFT',currency:'BRL',subtotalMinor:500,discountMinor:0,totalMinor:500,createdAt:at,updatedAt:at};
 const legacy={...qbase,id:'legacy-quote',unitId:undefined,version:undefined};
 const baseItem={id:'line-legacy',tenantId:'a',quoteId:legacy.id,itemType:'PRODUCT',productId:'legacy-product',descriptionSnapshot:'Produto histórico',quantity:1,unitPriceMinor:500,totalMinor:500};
 window.fetch=async(input,init)=>{
  const path=String(input),url=new URL(path,'https://fixture.invalid'),method=init?.method??'GET',tenant=new Headers(init?.headers).get('x-tenant-id')??'',body=init?.body?JSON.parse(String(init.body)):undefined;
  assert(path.startsWith('/api/')&&!!tenant&&init?.credentials==='same-origin','unscoped request');calls.push({path,method,tenant,body});
  if(method==='GET'){
   if(url.pathname==='/api/catalog'){
    if(badCatalog){badCatalog=false;return ok([{...catalog[0],tenantId:'foreign',name:'Catálogo estrangeiro'}]);}
    return ok(tenant==='b'?[{...catalog[0],id:'b-item',tenantId:'b',name:'Catálogo empresa B'}]:catalog);
   }
   if(url.pathname==='/api/customers'){assert(url.searchParams.get('view')==='directory','full customer data fetched');return ok(customers.filter(c=>c.tenantId===tenant));}
   if(url.pathname==='/api/leads/opportunities/list')return ok([]);
   if(url.pathname==='/api/quotes'){
    assert(url.searchParams.get('limit')==='25'&&!!url.searchParams.get('unitId'),'quote page not bounded/scoped');
    const unit=url.searchParams.get('unitId'),items=tenant==='a'&&unit==='unit-a'?(url.searchParams.has('cursor')?[qbase]:quotes):[];
    const result=ok({items,nextCursor:unit==='unit-a'&&!url.searchParams.has('cursor')?'second-page':null});
    if(holdQuote){holdQuote=false;return new Promise<Response>(resolve=>{held={resolve,response:result,signal:init?.signal??undefined};});}
    return result;
   }
   if(url.pathname==='/api/quotes/legacy-quote')return ok({quote:legacy,items:[baseItem]});
   if(url.pathname.startsWith('/api/quotes/')){const id=decodeURIComponent(url.pathname.split('/').at(-1)!);return ok({quote:quotes.find(q=>q.id===id),items:details.get(id)});}
   if(url.pathname==='/api/revenue-expansion')return ok(offers);
   if(url.pathname==='/api/payments')return ok(payments);
  }
  if(method==='POST'&&url.pathname==='/api/catalog'){
   const existing=requests.get(body.idempotencyKey);if(existing)return ok(existing);
   const row={...body,id:'new-catalog-'+rev,tenantId:tenant,currency:'BRL',createdAt:stamp(),updatedAt:stamp()};catalog.push(row);requests.set(body.idempotencyKey,row);
   if(holdCatalogWrite){holdCatalogWrite=false;return new Promise<Response>(resolve=>{held={resolve,response:ok(row),signal:init?.signal??undefined};});}
   if(catalogAck){catalogAck=false;return json({ok:false,error:{code:'UNCERTAIN',message:'internal secret'}},502);}return ok(row);
  }
  if(method==='PATCH'&&url.pathname.startsWith('/api/catalog/')){
   const row=catalog.find(c=>c.id===url.pathname.split('/').at(-1));
   if(catalogConflict){catalogConflict=false;row.updatedAt=stamp();return json({ok:false,error:{code:'CRM_CONCURRENT_STATE_CHANGED',message:'internal secret'}},409);}
   assert(row.updatedAt===body.expectedUpdatedAt&&!Object.hasOwn(body,'type'),'catalog revision/type wrong');
   const {expectedUpdatedAt:_revision,...patch}=body;Object.assign(row,patch,{updatedAt:stamp()});for(const key of Object.keys(patch))if(patch[key]===null)delete row[key];return ok(row);
  }
  if(method==='POST'&&url.pathname==='/api/quotes'){
   const existing=requests.get(body.idempotencyKey);if(existing)return ok({...existing,items:[...existing.items].reverse()});
   assert(body.unitId==='unit-a'&&body.customerId==='c1','quote identity lost');assert(body.items.every((i:any)=>Object.keys(i).sort().join(',')==='catalogItemId,quantity'),'client sent prices');
   const id='quote-'+rev,items=body.items.map((line:any,i:number)=>{const c=catalog.find(c=>c.id===line.catalogItemId);assert(c.active&&c.priceMinor!==undefined,'inactive catalog used');return {id:'line-'+id+'-'+i,tenantId:tenant,unitId:body.unitId,quoteId:id,itemType:c.type,...(c.type==='PRODUCT'?{productId:c.id}:{serviceId:c.id}),descriptionSnapshot:c.name,quantity:line.quantity,unitPriceMinor:c.priceMinor,totalMinor:line.quantity*c.priceMinor};});
   const subtotalMinor=items.reduce((sum:number,i:any)=>sum+i.totalMinor,0),quote={id,tenantId:tenant,unitId:body.unitId,customerId:body.customerId,version:1,status:'DRAFT',currency:'BRL',subtotalMinor,discountMinor:body.discountMinor,totalMinor:subtotalMinor-body.discountMinor,createdAt:stamp(),updatedAt:stamp()};
   quotes.push(quote);details.set(id,items);const result={quote,items};requests.set(body.idempotencyKey,result);
   if(quoteAck){quoteAck=false;return json({ok:false,error:{code:'UNCERTAIN',message:'internal secret'}},502);}return ok(result);
  }
  if(method==='POST'&&/^\/api\/quotes\/[^/]+\/(send|accept)$/.test(url.pathname)){
   const parts=url.pathname.split('/'),row=quotes.find(q=>q.id===parts[3]);
   if(quoteConflict){quoteConflict=false;row.version++;row.updatedAt=stamp();return json({ok:false,error:{code:'QUOTE_VERSION_CONFLICT',message:'internal secret'}},409);}
   assert(body.expectedVersion===row.version,'wrong quote transition version');row.status=parts[4]==='send'?'SENT':'ACCEPTED';row.version++;row.updatedAt=stamp();return ok(row);
  }
  if(method==='POST'&&url.pathname==='/api/revenue-expansion'){
   if(denyOffer){denyOffer=false;return json({ok:false,error:{code:'EXPANSION_POLICY_DENIED',message:'internal secret'}},403);}
   const old=requests.get(body.idempotencyKey);if(old)return ok(old);const c=catalog.find(c=>c.id===body.catalogItemId);
   const row={...body,id:'offer',tenantId:tenant,catalogItemName:c.name,suggestedAmountMinor:c.priceMinor,currency:'BRL',policyReasonCode:'ASSIST',requiresHumanApproval:true,status:'APPROVAL_REQUIRED',createdAt:stamp(),updatedAt:stamp()};offers.push(row);requests.set(body.idempotencyKey,row);if(offerAck){offerAck=false;return json({ok:false,error:{code:'UNCERTAIN'}},502);}return ok(row);
  }
  if(method==='POST'&&url.pathname.startsWith('/api/revenue-expansion/')){
   const row=offers[0];assert(body.expectedUpdatedAt===row.updatedAt,'stale expansion revision');
   if(url.pathname.endsWith('/approve'))row.status='APPROVED';else{assert(body.paymentId==='pay-good'&&!Object.hasOwn(body,'amountMinor'),'wrong payment/amount');row.status='ATTRIBUTED';row.attributedPaymentId=body.paymentId;row.attributedRevenueMinor=5000;row.attributedAt=stamp();}row.updatedAt=stamp();return ok(row);
  }
  throw Error('Unexpected commercial fixture request '+method+' '+path);
 };
 const panel=()=>document.querySelector<HTMLElement>('section[aria-label="Operações comerciais"]');
 const form=(label:string)=>panel()?.querySelector<HTMLFormElement>('form[aria-label="'+label+'"]')!;
 const section=(label:string)=>panel()?.querySelector<HTMLElement>('section[aria-label="'+label+'"]')!;
 const hasButton=(name:string,scope:ParentNode|null|undefined=panel())=>Array.from(scope?.querySelectorAll<HTMLButtonElement>('button')??[]).some(b=>b.textContent?.trim()===name&&!b.disabled);
 const button=(name:string,scope:ParentNode=panel()!)=>{const b=Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent?.trim()===name);assert(b&&!b.disabled,'button unavailable '+name);return b!;};
 const click=(name:string,scope?:ParentNode)=>flushSync(()=>button(name,scope).click());
 function input(name:string,scope:ParentNode){const label=Array.from(scope.querySelectorAll('label')).find(l=>l.firstChild?.textContent===name);const value=label?.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea');assert(value,'field missing '+name);return value!;}
 function change(name:string,value:string,scope:ParentNode){const node=input(name,scope),prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const set=Object.getOwnPropertyDescriptor(prototype,'value')!.set!;flushSync(()=>{set.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});}
 const mount=(tenantId:string,role:string)=>flushSync(()=>root.render(<CommercialOperationsPanel tenantId={tenantId} role={role} membershipId={tenantId+'-member'} pendingRequests={pendingRequests}/>));
 const catalogReady=()=>wait(()=>hasButton('Atualizar catálogo')&&!section('Catálogo comercial')?.textContent?.includes('Consultando registros'),'catalog not ready');
 const quotesReady=()=>wait(()=>hasButton('Atualizar orçamentos')&&!section('Orçamentos comerciais')?.textContent?.includes('Consultando registros'),'quotes not ready');
 const offersReady=()=>wait(()=>hasButton('Atualizar ofertas')&&!section('Ofertas adicionais')?.textContent?.includes('Consultando registros'),'offers not ready');
 try{
  for(const role of ['MANAGER','ATTENDANT','STAFF','CASHIER','VIEWER']){mount('a',role);assert(!panel()&&!calls.length,'role exposes operations');}
  mount('a','OWNER');await catalogReady();change('Nome','Kit comercial',form('Novo item do catálogo'));change('Preço (R$)','12,34',form('Novo item do catálogo'));click('Cadastrar item');await catalogReady();
  assert(hasButton('Reconsultar cadastro')&&input('Nome',form('Novo item do catálogo')).matches(':disabled'),'uncertain catalog create editable');
  click('Ofertas adicionais');await offersReady();click('Catálogo');await catalogReady();assert(hasButton('Reconsultar cadastro'),'tab navigation discarded uncertain catalog request');
  flushSync(()=>root.render(<div>Outra rota</div>));mount('a','OWNER');await catalogReady();assert(hasButton('Reconsultar cadastro')&&input('Nome',form('Novo item do catálogo')).value==='Kit comercial','route navigation discarded catalog payload');click('Reconsultar cadastro');await catalogReady();
  const newItem=catalog.find(c=>c.name==='Kit comercial');assert(newItem&&catalog.filter(c=>c.name==='Kit comercial').length===1,'duplicate catalog create');
  const catalogPosts=calls.filter(c=>c.method==='POST'&&c.path==='/api/catalog');assert(catalogPosts.length===2&&catalogPosts[0].body.idempotencyKey===catalogPosts[1].body.idempotencyKey,'catalog retry changed key');
  click('Editar item');assert(input('Tipo',form('Editar item do catálogo')).disabled,'catalog type editable');change('Preço (R$)','',form('Editar item do catálogo'));change('Descrição','',form('Editar item do catálogo'));change('Referência externa','',form('Editar item do catálogo'));change('Disponibilidade','inactive',form('Editar item do catálogo'));click('Salvar item');await catalogReady();assert(!catalog[0].active&&catalog[0].priceMinor===undefined&&catalog[0].externalRef===undefined,'catalog fields not cleared/deactivated');
  click('Editar item');change('Nome','Conflito',form('Editar item do catálogo'));catalogConflict=true;click('Salvar item');await catalogReady();assert(!!panel()?.querySelector('[role=alert]')&&!form('Editar item do catálogo'),'stale edit not discarded');
  click('Orçamentos');assert(!calls.some(c=>c.path.startsWith('/api/quotes?')),'quote unit inferred');change('Unidade','unit-a',form('Unidade dos orçamentos'));click('Selecionar unidade');await quotesReady();
  click('Próxima página');await quotesReady();assert(section('Orçamentos comerciais').textContent?.includes('Cliente da segunda página'),'second quote page absent');click('Página anterior');await quotesReady();
  change('Cliente','c1',form('Novo orçamento'));change('Item 1',newItem.id,form('Novo orçamento'));change('Quantidade 1','2',form('Novo orçamento'));click('Adicionar item');change('Item 2','s1',form('Novo orçamento'));change('Desconto (R$)','4,68',form('Novo orçamento'));click('Criar orçamento');await quotesReady();assert(hasButton('Reconsultar criação do orçamento'),'uncertain quote not reconcilable');
  click('Catálogo');await catalogReady();click('Orçamentos');await quotesReady();assert(hasButton('Reconsultar criação do orçamento'),'tab navigation discarded pending quote');
  flushSync(()=>root.render(<div>Outra rota</div>));mount('a','OWNER');await catalogReady();click('Orçamentos');change('Unidade','unit-a',form('Unidade dos orçamentos'));click('Selecionar unidade');await quotesReady();assert(hasButton('Reconsultar criação do orçamento')&&input('Quantidade 1',form('Novo orçamento')).value==='2','route navigation discarded quote payload');click('Reconsultar criação do orçamento');await quotesReady();
  await wait(()=>section('Detalhes do orçamento')?.textContent?.includes('40,00')&&hasButton('Marcar como apresentado'),'server quote totals missing');assert(quotes.length===1,'duplicate quote created');
  const quotePosts=calls.filter(c=>c.method==='POST'&&c.path==='/api/quotes');assert(quotePosts[0].body.idempotencyKey===quotePosts[1].body.idempotencyKey,'quote replay key changed');
  click('Marcar como apresentado');await wait(()=>section('Detalhes do orçamento')?.querySelector('[role=alert]')&&hasButton('Marcar como apresentado'),'quote conflict hidden');assert(!panel()?.textContent?.includes('internal secret'),'raw error exposed');
  click('Marcar como apresentado');await wait(()=>!!section('Detalhes do orçamento')?.querySelector('input[type=checkbox]'),'presentation missing');assert(!hasButton('Registrar aceite do cliente'),'acceptance lacks human confirmation');
  const checkbox=section('Detalhes do orçamento').querySelector<HTMLInputElement>('input[type=checkbox]')!;flushSync(()=>checkbox.click());click('Registrar aceite do cliente');await wait(()=>section('Detalhes do orçamento')?.textContent?.includes('Aceito')&&!hasButton('Registrar aceite do cliente'),'accept not recorded');
  change('Referência do orçamento','legacy-quote',form('Consultar orçamento por referência'));click('Consultar referência');await wait(()=>section('Detalhes do orçamento')?.textContent?.includes('não atribuída (legado)'),'legacy quote not readable');assert(!hasButton('Marcar como apresentado'),'legacy quote mutation enabled');
  held=undefined;holdQuote=true;click('Atualizar orçamentos');await wait(()=>!!held,'old unit request not held');change('Unidade','unit-b',form('Unidade dos orçamentos'));click('Selecionar unidade');await quotesReady();const oldUnit=held as Deferred|undefined;assert(oldUnit?.signal?.aborted,'unit request not aborted');oldUnit!.resolve(oldUnit!.response);await new Promise(r=>setTimeout(r,60));assert(!section('Detalhes do orçamento')&&section('Orçamentos comerciais').textContent?.includes('unit-b')&&!section('Orçamentos comerciais').querySelector('article'),'old unit leaked');
  click('Ofertas adicionais');await offersReady();change('Cliente','c1',form('Nova oferta adicional'));change('Produto ou serviço',newItem.id,form('Nova oferta adicional'));change('Motivo da oferta','Cliente solicitou opção complementar',form('Nova oferta adicional'));click('Preparar oferta');await offersReady();assert(!!section('Ofertas adicionais').querySelector('[role=alert]')&&!input('Motivo da oferta',form('Nova oferta adicional')).matches(':disabled')&&offers.length===0,'policy denial frozen or ignored');
  click('Preparar oferta');await offersReady();assert(hasButton('Reconsultar oferta'),'uncertain offer not reconcilable');
  click('Catálogo');await catalogReady();flushSync(()=>root.render(<div>Outra rota</div>));mount('a','OWNER');await catalogReady();click('Ofertas adicionais');await offersReady();assert(hasButton('Reconsultar oferta'),'navigation discarded pending offer');click('Reconsultar oferta');await offersReady();assert(offers.length===1&&hasButton('Aprovar oferta'),'offer duplicated or approval not surfaced');
  const offerPosts=calls.filter(c=>c.method==='POST'&&c.path==='/api/revenue-expansion');assert(offerPosts.at(-1)?.body.idempotencyKey===offerPosts.at(-2)?.body.idempotencyKey,'offer replay key changed');click('Aprovar oferta');await offersReady();
  const select=input('Pagamento confirmado para atribuição',section('Ofertas adicionais')) as HTMLSelectElement;assert(!Array.from(select.options).some(o=>o.value==='pay-other'||o.value==='pay-pending'),'foreign customer or pending payment selectable');change('Pagamento confirmado para atribuição','pay-good',section('Ofertas adicionais'));click('Registrar atribuição de receita');await offersReady();assert(section('Ofertas adicionais').textContent?.includes('Receita atribuída: R$ 50,00'),'attribution amount missing');assert(!calls.some(c=>c.method==='POST'&&(c.path==='/api/payments'||c.path.includes('/conversations/'))),'commercial action sent message or created payment');
  click('Catálogo');await catalogReady();badCatalog=true;click('Atualizar catálogo');await catalogReady();assert(!!panel()?.querySelector('[role=alert]')&&!panel()?.textContent?.includes('Catálogo estrangeiro')&&!hasButton('Editar item'),'foreign catalog displayed');click('Atualizar catálogo');await catalogReady();
  change('Nome','Cadastro durante troca',form('Novo item do catálogo'));held=undefined;holdCatalogWrite=true;click('Cadastrar item');await wait(()=>!!held,'catalog write not held');mount('b','ADMIN');await catalogReady();const oldWrite=held as Deferred|undefined;assert(oldWrite?.signal?.aborted,'old tenant write not cancelled');oldWrite!.resolve(oldWrite!.response);await new Promise(r=>setTimeout(r,60));assert(panel()?.textContent?.includes('Catálogo empresa B')&&!panel()?.textContent?.includes('Cadastro durante troca')&&!panel()?.textContent?.includes('Item cadastrado.'),'late write leaked');
  const count=calls.length;mount('b','STAFF');assert(!panel(),'role downgrade retained operations');await new Promise(r=>setTimeout(r,30));assert(calls.length===count,'role downgrade fetched private operations');document.body.dataset.commercialUi='PASS';
 }finally{flushSync(()=>root.render(null));window.fetch=original;}
}
