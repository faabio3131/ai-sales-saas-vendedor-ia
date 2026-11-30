import type {Root} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {CommercialCrmPanel} from '../src/ui/CommercialCrmPanel';
import type {Customer} from '../src/customers/model';
import type {Lead,Opportunity} from '../src/leads/model';
const time='2026-11-30T12:00:00.000Z';
const assert=(v:unknown,msg:string)=>{if(!v)throw Error('CRM: '+msg);};
const wait=async(fn:()=>unknown,msg:string)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('CRM: '+msg);};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const ok=(data:unknown)=>json({ok:true,data});
export async function runCrmBrowserFixture(root:Root){
 const oldFetch=window.fetch;
 const customers:Customer[]=[{id:'evo_test',tenantId:'a',name:'Contato autenticado',phone:'5511990000000',externalIdentities:[{source:'evolution',value:'main:fixture'}],status:'ACTIVE',createdAt:time,updatedAt:time}];
 const leads:Lead[]=[],opportunities:Opportunity[]=[];
 const calls:Array<{method:string;path:string;tenant:string;body?:any;signal?:AbortSignal}>=[];
 let rev=0,conflict=false,badScope=false,hold=false,held:{resolve:(r:Response)=>void;response:Response;signal?:AbortSignal}|undefined;
 const stamp=()=>new Date(Date.parse(time)+ ++rev*1000).toISOString();
 window.fetch=async(input,init)=>{
  const path=String(input),method=init?.method??'GET',tenant=new Headers(init?.headers).get('x-tenant-id')??'',body=init?.body?JSON.parse(String(init.body)):undefined;
  assert(!!tenant&&init?.credentials==='same-origin','missing authenticated request scope');
  calls.push({method,path,tenant,body,signal:init?.signal??undefined});
  if(method==='GET'){
   const list=path==='/api/customers'?customers:path==='/api/leads'?leads:opportunities;
   const rows=list.filter(r=>r.tenantId===tenant);
   if(badScope&&path==='/api/customers')return ok([{...customers[0],tenantId:'foreign'}]);
   if(hold&&path==='/api/customers'){hold=false;return new Promise<Response>(resolve=>{held={resolve,response:ok(rows),signal:init?.signal??undefined};});}
   return ok(rows);
  }
  if(conflict){conflict=false;return json({ok:false,error:{code:'CRM_CONCURRENT_STATE_CHANGED',message:'internal fixture secret'}},409);}
  if(method==='POST'){
   if(path==='/api/customers'){const row:Customer={...body,id:'customer-new',tenantId:tenant,externalIdentities:[],createdAt:stamp(),updatedAt:stamp()};customers.push(row);return ok(row);}
   if(path==='/api/leads'){const row:Lead={...body.candidate,id:'lead-new',tenantId:tenant,customerId:body.customerId,stage:body.stage,confidence:0.8,createdAt:stamp(),updatedAt:stamp()};leads.push(row);return ok(row);}
   if(path==='/api/leads/opportunities'){const l=leads.find(v=>v.id===body.leadId)!;const row:Opportunity={...body,id:'opportunity-new',tenantId:tenant,customerId:l.customerId,currency:'BRL',stage:l.stage,createdAt:stamp(),updatedAt:stamp()};opportunities.push(row);return ok(row);}
  }
  if(method==='PATCH'){
   const list=path.startsWith('/api/customers/')?customers:path.startsWith('/api/leads/opportunities/')?opportunities:leads;
   const row=list.find(x=>x.id===decodeURIComponent(path.split('/').at(-1)!));
   assert(row&&row.updatedAt===body.expectedUpdatedAt,'wrong browser revision');
   const {expectedUpdatedAt:_revision,...patch}=body;
   Object.assign(row!,patch,{updatedAt:stamp()});
   for(const k of Object.keys(patch))if(patch[k]===null)delete (row as any)[k];
   return ok(row);
  }
  throw Error('unexpected CRM fixture request');
 };
 const panel=()=>document.querySelector<HTMLElement>('section[aria-label="Clientes e CRM"]');
 const form=(name:string)=>panel()?.querySelector<HTMLFormElement>('form[aria-label="'+name+'"]')!;
 const button=(name:string,scope:ParentNode=panel()!)=>{const b=Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(x=>x.textContent?.trim()===name);assert(b&&!b.disabled,'button unavailable '+name);return b!;};
 const input=(name:string,scope:ParentNode)=>{const l=Array.from(scope.querySelectorAll('label')).find(x=>x.firstChild?.textContent===name);const node=l?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');assert(node,'field unavailable '+name);return node!;};
 function change(name:string,value:string,scope:ParentNode){
  const node=input(name,scope);
  const prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
  const setter=Object.getOwnPropertyDescriptor(prototype,'value')!.set!;
  flushSync(()=>{setter.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});
 }
 const click=(name:string,scope?:ParentNode)=>flushSync(()=>button(name,scope).click());
 const mount=(tenantId:string,role:string)=>flushSync(()=>root.render(<CommercialCrmPanel tenantId={tenantId} role={role}/>));
 const ready=()=>wait(()=>!!form('Novo cliente')&&Array.from(panel()?.querySelectorAll<HTMLButtonElement>('button')??[]).some(b=>b.textContent?.trim()==='Atualizar registros'&&!b.disabled),'CRM not ready');
 try{
  for(const role of ['MANAGER','ATTENDANT','OPERATOR','STAFF','CASHIER','VIEWER','DELIVERY','UNKNOWN','']){
   mount('a',role);assert(!panel()&&calls.length===0,'unauthorized UI mounted: '+role);
  }
  mount('a','OWNER');await ready();
  click('Editar');assert(input('Telefone',form('Editar cliente')).disabled,'authenticated phone editable');
  change('Nome','Contato revisado',form('Editar cliente'));click('Salvar alterações',form('Editar cliente'));
  await wait(()=>!!form('Novo cliente')&&panel()?.textContent?.includes('Contato revisado'),'customer edit not confirmed');await ready();
  assert(!Object.hasOwn(calls.find(c=>c.method==='PATCH')!.body,'phone'),'authenticated phone resubmitted');
  change('Nome','Novo cliente',form('Novo cliente'));change('E-mail','crm@example.test',form('Novo cliente'));click('Cadastrar cliente',form('Novo cliente'));
  await wait(()=>!!form('Novo cliente')&&panel()?.textContent?.includes('Cadastro de clientes (2)'),'customer create missing');await ready();
  change('Cliente ativo','customer-new',form('Novo lead'));change('Interesse','Plano',form('Novo lead'));change('Orçamento (R$)','12,34',form('Novo lead'));click('Criar lead',form('Novo lead'));
  await wait(()=>!!form('Editar lead'),'lead create missing');await ready();
  change('Lead','lead-new',form('Editar lead'));change('Etapa','QUALIFICADO',form('Editar lead'));click('Salvar alterações do lead',form('Editar lead'));
  await wait(()=>!!form('Editar lead')&&panel()?.textContent?.includes('Qualificado'),'lead update missing');await ready();
  const lp=calls.find(c=>c.method==='PATCH'&&c.path==='/api/leads/lead-new')!;
  assert(Object.keys(lp.body).sort().join(',')==='expectedUpdatedAt,stage','stage patch resubmitted commercial data');
  change('Lead de origem','lead-new',form('Nova oportunidade'));change('Título','Proposta teste',form('Nova oportunidade'));change('Valor estimado (R$)','50,10',form('Nova oportunidade'));change('Data da próxima ação (com fuso)','2026-12-01T14:00-03:00',form('Nova oportunidade'));click('Criar oportunidade',form('Nova oportunidade'));
  await wait(()=>panel()?.textContent?.includes('Proposta teste')&&panel()?.textContent?.includes('Oportunidades (1)'),'opportunity not in funnel');await ready();
  const opportunityButton=Array.from(panel()!.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent?.includes('Proposta teste'))!;
  flushSync(()=>opportunityButton.click());change('Nova etapa','PERDIDO',form('Editar oportunidade'));change('Motivo da perda','Sem orçamento',form('Editar oportunidade'));change('Valor estimado (R$)','',form('Editar oportunidade'));click('Salvar alterações da oportunidade',form('Editar oportunidade'));
  await wait(()=>opportunities[0]?.stage==='PERDIDO'&&!form('Editar oportunidade')&&!!form('Novo cliente'),'opportunity update missing');await ready();
  assert(opportunities[0].lostReason==='Sem orçamento'&&opportunities[0].estimatedValueMinor===undefined,'optional fields not saved/cleared');
  click('Editar');change('Nome','Conflito',form('Editar cliente'));conflict=true;click('Salvar alterações',form('Editar cliente'));
  await wait(()=>panel()?.querySelector('[role=alert]')&&!form('Novo cliente')&&Array.from(panel()?.querySelectorAll<HTMLButtonElement>('button')??[]).some(b=>b.textContent?.trim()==='Atualizar registros'&&!b.disabled),'conflict did not invalidate snapshot');
  assert(!panel()?.textContent?.includes('internal fixture secret'),'raw backend error leaked');
  click('Atualizar registros');await ready();
  badScope=true;click('Atualizar registros');await wait(()=>!!panel()?.querySelector('[role=alert]')&&!form('Novo cliente'),'foreign record rendered');
  badScope=false;click('Atualizar registros');await ready();
  hold=true;click('Atualizar registros');await wait(()=>!!held,'old tenant request not pending');
  mount('b','ADMIN');await ready();assert(held?.signal?.aborted,'old tenant request not cancelled');
  held!.resolve(held!.response);await new Promise(r=>setTimeout(r,80));assert(!panel()?.textContent?.includes('Contato revisado'),'old tenant leaked');
  const n=calls.length;mount('b','STAFF');assert(!panel(),'role downgrade exposes CRM');await new Promise(r=>setTimeout(r,30));assert(calls.length===n,'role downgrade made CRM requests');
  document.body.dataset.crmUi='PASS';
 }finally{window.fetch=oldFetch;}
}
