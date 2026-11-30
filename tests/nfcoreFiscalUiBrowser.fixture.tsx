import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {FiscalGovernancePanel} from '../src/ui/FiscalGovernancePanel';
const root=createRoot(document.getElementById('app')!);
const assert=(condition:unknown,message:string)=>{if(!condition)throw Error(message);};
const wait=async(fn:()=>unknown,message:string)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error(message);};
const snapshotId='a'.repeat(64),fingerprint='b'.repeat(64),expiry=new Date(Date.now()+3600000).toISOString();
const calls:{path:string;body:any;tenant:string}[]=[];
let approved=false,enabled=true,reviewDraft=false;
let unitIds=['unit'];
let pendingLookup:{release:()=>void;signal:AbortSignal}|null=null;
const record=(kind:string,id:string,state:string,version:number)=>({contract_version:'nfcore.sales-governance/v1',kind,external_id:id,version,state,recorded_at:new Date().toISOString(),expires_at:expiry,binding_id:'fixture',previous_pin:null,pin:'c'.repeat(64)});
const ok=(data:unknown)=>new Response(JSON.stringify({ok:true,data}),{status:200,headers:{'content-type':'application/json'}});
const mount=(tenantId:string,role:string)=>flushSync(()=>root.render(<FiscalGovernancePanel key={tenantId+role} tenantId={tenantId} role={role}/>));
const buttons=()=>Array.from(document.querySelectorAll<HTMLButtonElement>('button'));
const btn=(name:string)=>buttons().find(b=>b.textContent?.trim()===name);
const click=(name:string)=>{const b=btn(name);assert(b&&!b.disabled,'button unavailable: '+name);flushSync(()=>b!.click());};
function change(label:string,value:string){
 const wrapper=Array.from(document.querySelectorAll('label')).find(x=>x.firstChild?.textContent===label);
 const node=wrapper?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');
 assert(node,'missing field '+label);
 const prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
 const setter=Object.getOwnPropertyDescriptor(prototype,'value')!.set!;
 flushSync(()=>{setter.call(node,value);node!.dispatchEvent(new Event(node instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});
}
function check(label:string){
 const wrapper=Array.from(document.querySelectorAll('label')).find(x=>x.textContent?.includes(label));
 const node=wrapper?.querySelector<HTMLInputElement>('input[type=checkbox]');
 assert(node,'missing confirmation '+label);flushSync(()=>node!.click());
}
async function run(){
 window.fetch=async(input,init)=>{
  const path=String(input),body=init?.body?JSON.parse(String(init.body)):undefined,tenant=new Headers(init?.headers).get('x-tenant-id')??'';
  assert(init?.credentials==='same-origin'&&!!tenant,'scope missing');calls.push({path,body,tenant});
  if(path.endsWith('/status'))return ok({tenantId:tenant,unitId:enabled&&unitIds.length===1?unitIds[0]:null,unitIds:enabled?unitIds:[],enabled,environment:'homologation',automaticIssuanceAuthorized:false});
  const unit=path.match(/\/units\/([^/]+)\//)?.[1];
  assert(unit&&unitIds.includes(unit),'unit mismatch');
  let result:unknown;
  if(path.endsWith('/catalog-proposal')){
   assert(body.kind==='product'&&body.data.product_id==='p1'&&body.data.profile_version===1&&!Object.hasOwn(body,'action'),'catalog command incorrect');
   result=record('product',body.externalId,'draft',1);
  }else if(path.endsWith('/source')){
   result={snapshot:{tenantId:tenant,unitId:'unit',id:snapshotId,domain:'FOOD_ORDER',sourceId:'fixture',sourceFingerprint:fingerprint,amountMinor:1000,eligibleKinds:['nfce','nfe'],settlement:'PSP_VERIFIED',state:'CLASSIFICATION_REQUIRED',occurredAt:new Date(Date.now()-1000).toISOString(),automaticIssuanceAuthorized:false,externalFiscalDocumentId:null},facts:{method:'PIX',lines:[{sourceItemId:'sku',quantity:2,unitPriceMinor:500,totalMinor:1000}],discountMinor:0,freightMinor:0},serviceId:null};
  }else if(path.endsWith('/query')){
   if(body.kind==='policy')result={contract_version:'nfcore.sales-governance/v1',kind:'policy',document_kind:'nfce',policy_id:'policy-fixture',version:1,policy_sha256:'d'.repeat(64)};
   else if(body.kind==='review'){assert(reviewDraft,'review missing');result=record('review',snapshotId,approved?'approved':'draft',approved?2:1);}
   else result=record(body.kind,body.externalId,'approved',2);
  }else if(path.endsWith('/review-proposal')){
   assert(body.review.sourceSnapshotId===snapshotId&&body.review.sourceFingerprint===fingerprint&&body.review.lineMappings[0].ref.external_id==='sku','review origin/ref mismatch');
   assert(!Object.hasOwn(body.review,'amountMinor')&&!Object.hasOwn(body.review,'action'),'UI sent commercial amount or fiscal approval');
   reviewDraft=true;result=record('review',snapshotId,'draft',1);
  }else if(path.endsWith('/prepare')){
   assert(approved&&body.approvedReview.version===2&&body.sourceFingerprint===fingerprint,'preparation without approval');
   result={phase:'PREPARED',sourceSnapshotId:snapshotId,sourceFingerprint:fingerprint,documentKind:'nfce',preparedDocumentId:'native-sale-'+'a'.repeat(40),status:'ready_to_transmit',automaticIssuanceAuthorized:false,transmitted:false};
  }else throw Error('unexpected fiscal request');
  if(path.endsWith('/query')&&body.externalId==='stale')return new Promise<Response>(resolve=>{
   pendingLookup={signal:init!.signal as AbortSignal,release:()=>resolve(ok({tenantId:tenant,unitId:unit,result}))};
  });
  return ok({tenantId:tenant,unitId:unit,result});
 };
 mount('tenant','OPERATOR');await new Promise(r=>setTimeout(r,20));assert(calls.length===0,'operator accessed fiscal API');
 enabled=false;mount('tenant','OWNER');await wait(()=>document.body.textContent?.includes('não habilitada'),'disabled state missing');
 assert(!btn('Cadastros fiscais'),'disabled UI exposes actions');
 enabled=true;click('Atualizar disponibilidade');await wait(()=>!!btn('Cadastros fiscais'),'catalog unavailable');
 change('Tipo de cadastro','product');change('ID comercial','sku');change('ID canônico do produto no NFCore','p1');change('Versão do perfil fiscal','1');
 change('Validade da proposta',new Date(Date.now()+3600000).toISOString().slice(0,16));check('Confirmo os fatos');
 click('Enviar proposta ao NFCore');await wait(()=>document.body.textContent?.includes('Proposta registrada.'),'proposal not acknowledged');
 click('Revisão e preparação');change('ID do registro de origem','pay-fixture');click('Conferir origem');
 await wait(()=>document.body.textContent?.includes('Origem comercial conferida.'),'source not loaded');
 change('UF do emissor','MG');change('Data e hora fiscal para revisão',new Date(Date.now()-60000).toISOString().slice(0,16));change('Município IBGE do emissor','3106200');check('Consumidor não identificado');change('ID do vínculo fiscal','sku');
 change('Validade da revisão',new Date(Date.now()+3600000).toISOString().slice(0,16));
 click('Conferir política e referências');await wait(()=>document.body.textContent?.includes('Referências aprovadas e política vigente consultadas.'),'refs not loaded');
 check('Confirmo a proposta');click('Enviar revisão ao NFCore');await wait(()=>document.body.textContent?.includes('Revisão registrada como proposta.'),'review not proposed');
 assert(!btn('Preparar documento fiscal'),'draft permitted preparation');
 approved=true;click('Consultar situação da revisão');await wait(()=>!!btn('Preparar documento fiscal'),'approved action missing');
 assert(btn('Preparar documento fiscal')!.disabled,'preparation confirmation missing');check('Solicito apenas a preparação');click('Preparar documento fiscal');
 await wait(()=>document.body.textContent?.includes('Preparado, não emitido'),'prepared receipt missing');
 assert(calls.every(c=>!c.path.includes('/issuances')&&!c.path.includes('/reconciliations')),'issuance path exposed');
 unitIds=['unit','branch'];click('Atualizar disponibilidade');
 await wait(()=>!!document.querySelector('select')&&document.body.textContent?.includes('Selecione a unidade autorizada'),'unit selector missing');
 assert(!btn('Cadastros fiscais'),'multiple units were selected implicitly');
 assert(!document.body.textContent?.includes('Preparado, não emitido'),'old preparation survived refresh');
 change('Unidade fiscal','unit');click('Cadastros fiscais');
 change('Tipo de cadastro','product');change('ID comercial','stale');click('Consultar cadastro');
 await wait(()=>!!pendingLookup,'delayed lookup missing');
 change('Unidade fiscal','branch');
 assert(pendingLookup!.signal.aborted,'old unit request was not aborted');
 pendingLookup!.release();await new Promise(r=>setTimeout(r,20));
 assert(!document.body.textContent?.includes('Aprovado pelo NFCore'),'old response leaked into new unit');
 change('Tipo de cadastro','product');change('ID comercial','branch-product');click('Consultar cadastro');
 await wait(()=>document.body.textContent?.includes('Aprovado pelo NFCore'),'new unit lookup failed');
 assert(calls.some(c=>c.path.includes('/units/branch/')&&c.body.externalId==='branch-product'),'new unit was not used');
 mount('foreign','OWNER');await wait(()=>calls.some(c=>c.tenant==='foreign'&&c.path.endsWith('/status')),'new tenant not checked');
 assert(!document.body.textContent?.includes('Preparado, não emitido'),'old receipt leaked across tenant');
 assert(!document.body.textContent?.includes('Aprovado pelo NFCore'),'old catalog leaked across tenant');
 document.body.dataset.fiscalUi='PASS';
}
void run().catch(e=>{document.body.dataset.fiscalUi='FAIL';document.body.append(document.createTextNode(e instanceof Error?e.message:'fixture failed'));});
