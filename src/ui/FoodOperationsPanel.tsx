import {useEffect,useRef,useState} from 'react';
import type {UnitCatalogItem,UnitCatalogRevision,UnitCatalogInput,PizzaOptions,CatalogChoice} from '../commerce/model';
import type {Order,OrderLineSelection,OrderFulfillmentInput,CreateOrderInput} from '../orders/model';
import type {OrderPayment} from '../orderPayments/model';
import type {UnitFulfillmentSettings} from '../fulfillment/model';
import type {Customer} from '../customers/model';
import type {Conversation,Message} from '../conversations/model';
import {commercialRequest,scopedList,commercialError} from './commercialWorkspaceApi';

const BOX='rounded-xl border border-slate-700 bg-slate-950/50 p-4 space-y-3';
const FIELD='block w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-white';
const BTN='min-h-11 rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40';
const PRIMARY=BTN+' bg-emerald-800';
const ADMIN=['OWNER','ADMIN'];
const OPERATORS=['OWNER','ADMIN','MANAGER','ATTENDANT','OPERATOR','STAFF'];
const COLLECT=['OWNER','ADMIN','MANAGER','CASHIER'];
const RELEASE=['OWNER','ADMIN','MANAGER','OPERATOR','ATTENDANT'];
const money=(n:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n/100);
const id=()=>crypto.randomUUID().replace(/-/g,'');
const errorText=(e:unknown)=>commercialError(e instanceof Error?e.message:undefined);
type Requester=(path:string,method?:'GET'|'POST'|'PATCH',body?:unknown)=>Promise<unknown>;
function scope<T extends {tenantId:string;unitId:string}>(raw:unknown,t:string,u:string):T{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||(raw as T).tenantId!==t||(raw as T).unitId!==u)throw Error('CRM_SCOPE_INVALID');
 return raw as T;
}
const setAt=<T,>(values:T[],i:number,value:T)=>values.map((x,n)=>n===i?value:x);
function PriceField({label,value,change,disabled}:{label:string;value:number|undefined;change:(n:number|undefined)=>void;disabled?:boolean}){
 return <label className="block text-sm text-slate-300">{label} (centavos)<input className={FIELD} type="number" min={0} max={100000000} step={1} disabled={disabled} value={value??''} onChange={e=>change(e.target.value===''?undefined:Number(e.target.value))}/>{value!==undefined&&Number.isFinite(value)&&<span>{money(value)}</span>}</label>;
}
function Choices({label,items,change,disabled}:{label:string;items:CatalogChoice[];change:(v:CatalogChoice[])=>void;disabled:boolean}){
 return <fieldset className="space-y-2"><legend className="text-sm text-slate-300">{label}</legend>{items.map((x,i)=><div key={x.id} className="grid gap-2 sm:grid-cols-3">
  <input aria-label={label+' nome'} className={FIELD} value={x.name} disabled={disabled} onChange={e=>change(setAt(items,i,{...x,name:e.target.value}))}/>
  <PriceField label="Preço" value={x.priceMinor} disabled={disabled} change={v=>change(setAt(items,i,{...x,priceMinor:v??0}))}/>
  <label className="text-sm text-slate-300"><input type="checkbox" checked={x.active} disabled={disabled} onChange={e=>change(setAt(items,i,{...x,active:e.target.checked}))}/> Ativo</label>
 </div>)}<button type="button" className={BTN} disabled={disabled||items.length>=30} onClick={()=>change([...items,{id:id(),name:'',active:false,priceMinor:0}])}>Adicionar opção</button></fieldset>;
}
type Sized=PizzaOptions['flavors'][number];
function PizzaEditor({pizza:p,change,disabled}:{pizza:PizzaOptions;change:(p:PizzaOptions)=>void;disabled:boolean}){
 return <div className="space-y-3">
  <label className="text-sm text-slate-300">Máximo de sabores<select className={FIELD} disabled={disabled} value={p.maxFlavors} onChange={e=>change({...p,maxFlavors:Number(e.target.value) as 1|2})}><option value={1}>1 sabor</option><option value={2}>Até 2 sabores</option></select></label>
  <label className="text-sm text-slate-300">Preço meio a meio<select className={FIELD} value={p.halfHalfPricing} disabled={disabled} onChange={e=>change({...p,halfHalfPricing:e.target.value as PizzaOptions['halfHalfPricing']})}><option value="MAX_FLAVOR">Maior preço</option><option value="AVERAGE_CEIL">Média arredondada para cima</option></select></label>
  <fieldset className="space-y-2"><legend className="text-sm text-slate-300">Tamanhos</legend>
   {p.sizes.map((s,i)=><div key={s.id} className="flex gap-2"><input className={FIELD} aria-label="Nome do tamanho" disabled={disabled} value={s.name} onChange={e=>change({...p,sizes:setAt(p.sizes,i,{...s,name:e.target.value})})}/><label className="text-sm text-slate-300"><input type="checkbox" disabled={disabled} checked={s.active} onChange={e=>change({...p,sizes:setAt(p.sizes,i,{...s,active:e.target.checked})})}/> Ativo</label></div>)}
   <button type="button" className={BTN} disabled={disabled||p.sizes.length>=12} onClick={()=>change({...p,sizes:[...p.sizes,{id:id(),name:'',active:false}]})}>Adicionar tamanho</button>
  </fieldset>
  {(['flavors','borders','addons'] as const).map(k=>{
   const label=k==='flavors'?'Sabores':k==='borders'?'Bordas':'Adicionais',options=p[k];
   const update=(i:number,v:Sized)=>change({...p,[k]:setAt(options,i,v)});
   return <details key={k} open={k==='flavors'} className={BOX}><summary className="cursor-pointer text-white">{label} ({options.length})</summary>
    {options.map((o,i)=><div key={o.id} className={BOX}><label className="text-sm text-slate-300">Nome<input className={FIELD} disabled={disabled} value={o.name} onChange={e=>update(i,{...o,name:e.target.value})}/></label>
     <label className="text-sm text-slate-300"><input type="checkbox" disabled={disabled} checked={o.active} onChange={e=>update(i,{...o,active:e.target.checked})}/> Ativo</label>
     <div className="grid gap-2 sm:grid-cols-2">{p.sizes.map(s=><PriceField key={s.id} label={s.name||'Tamanho sem nome'} disabled={disabled} value={o.pricesBySize[s.id]} change={v=>{const prices={...o.pricesBySize};if(v===undefined)delete prices[s.id];else prices[s.id]=v;update(i,{...o,pricesBySize:prices});}}/>)}</div>
    </div>)}
    <button type="button" className={BTN} disabled={disabled||!p.sizes.length||options.length>=(k==='flavors'?100:30)} onClick={()=>change({...p,[k]:[...options,{id:id(),name:'',active:false,pricesBySize:{}}]})}>Adicionar {label.toLowerCase()}</button>
   </details>;
  })}
 </div>;
}
function CatalogEditor({latest,save,busy}:{latest:UnitCatalogRevision|null;save:(input:UnitCatalogInput)=>Promise<void>;busy:boolean}){
 const [items,setItems]=useState<UnitCatalogItem[]>(()=>structuredClone(latest?.items??[]));
 const [zones,setZones]=useState(()=>structuredClone(latest?.deliveryZones??[]));
 const [expires,setExpires]=useState(latest?.expiresAt??'');
 const [problem,setProblem]=useState('');
 const edit=(i:number,value:UnitCatalogItem)=>setItems(old=>setAt(old,i,value));
 function add(kind:UnitCatalogItem['kind']){
  const common={id:id(),name:'',active:false};
  setItems(old=>[...old,kind==='PIZZA'?{...common,kind,pizza:{sizes:[],flavors:[],borders:[],addons:[],maxFlavors:2,halfHalfPricing:'MAX_FLAVOR'}}:kind==='COMBO'?{...common,kind,priceMinor:0,components:[]}:{...common,kind,priceMinor:0,variants:[],addons:[]}]);
 }
 async function publish(){
  setProblem('');
  if(!items.some(x=>x.active)){setProblem('Ative pelo menos um produto revisado.');return;}
  if(items.some(x=>!x.name.trim()||x.active&&x.kind!=='PIZZA'&&(!Number.isSafeInteger(x.priceMinor)||Number(x.priceMinor)<=0))){setProblem('Informe todos os nomes e preços positivos dos itens ativos.');return;}
  const invalidPizza=items.some(x=>{
   if(!x.active||x.kind!=='PIZZA')return false;
   const p=x.pizza;if(!p)return true;
   const sizes=p.sizes.filter(s=>s.active),flavors=p.flavors.filter(f=>f.active);
   return !sizes.length||!flavors.length||flavors.some(f=>sizes.some(s=>!Number.isSafeInteger(f.pricesBySize[s.id])||f.pricesBySize[s.id]<=0));
  });
  if(invalidPizza){setProblem('Revise tamanhos, sabores e todos os preços ativos das pizzas.');return;}
  const now=new Date().toISOString();
  if(latest&&latest.effectiveFrom>=now){setProblem('Existe revisão futura; reconcilie-a antes de publicar.');return;}
  if(expires&&(!Number.isFinite(Date.parse(expires))||new Date(expires).toISOString()<=now)){setProblem('A validade deve ser futura ou vazia, mediante decisão explícita.');return;}
  if(!window.confirm('Publicar esta revisão do cardápio? Confira preços, disponibilidade e regras antes de confirmar.'))return;
  await save({expectedVersion:latest?.version??0,effectiveFrom:now,expiresAt:expires?new Date(expires).toISOString():null,items,deliveryZones:zones,promotions:latest?.promotions??[]});
 }
 return <details className={BOX}><summary className="cursor-pointer text-lg font-semibold text-white">Editar cardápio e taxas de entrega</summary>
  <p className="text-sm text-slate-300">Revisão publicada: {latest?.version??'nenhuma'}. Os itens novos começam inativos. Preencha os valores conferidos antes de publicar; ingredientes e alergias devem ser registrados nas informações aprovadas da empresa.</p>
  {items.map((item,i)=><details className={BOX} key={item.id}><summary className="cursor-pointer text-white">{item.name||'Novo item'} · {item.kind==='PIZZA'?'Pizza':item.kind==='COMBO'?'Combo':'Produto'} {item.active?'· ativo':'· inativo'}</summary>
   <label className="text-sm text-slate-300">Nome<input value={item.name} className={FIELD} disabled={busy} onChange={e=>edit(i,{...item,name:e.target.value})}/></label>
   <label className="text-sm text-slate-300"><input type="checkbox" checked={item.active} disabled={busy} onChange={e=>edit(i,{...item,active:e.target.checked})}/> Disponível para venda</label>
   {item.kind==='PIZZA'&&item.pizza?<PizzaEditor pizza={item.pizza} disabled={busy} change={p=>edit(i,{...item,pizza:p})}/>:<PriceField label="Preço base" value={item.priceMinor} disabled={busy} change={v=>edit(i,{...item,priceMinor:v??0})}/>}
   {item.kind==='ITEM'&&<><Choices label="Variações (preço final)" items={item.variants??[]} disabled={busy} change={v=>edit(i,{...item,variants:v})}/><Choices label="Adicionais" items={item.addons??[]} disabled={busy} change={v=>edit(i,{...item,addons:v})}/></>}
   {item.kind==='COMBO'&&<div className="space-y-2">{(item.components??[]).map((c,n)=><div className="grid gap-2 sm:grid-cols-2" key={n}><select aria-label="Produto do combo" className={FIELD} value={c.itemId} disabled={busy} onChange={e=>edit(i,{...item,components:setAt(item.components??[],n,{...c,itemId:e.target.value})})}><option value="">Selecione produto</option>{items.filter(x=>x.kind==='ITEM').map(x=><option key={x.id} value={x.id}>{x.name||x.id}</option>)}</select><input aria-label="Quantidade do combo" type="number" min={1} max={20} className={FIELD} value={c.quantity} disabled={busy} onChange={e=>edit(i,{...item,components:setAt(item.components??[],n,{...c,quantity:Number(e.target.value)})})}/></div>)}<button className={BTN} type="button" disabled={busy||(item.components?.length??0)>=20} onClick={()=>edit(i,{...item,components:[...(item.components??[]),{itemId:'',quantity:1}]})}>Adicionar componente</button></div>}
   {!item.active&&<button type="button" className={BTN} disabled={busy} onClick={()=>{if(window.confirm('Remover este item da próxima revisão?'))setItems(old=>old.filter(x=>x.id!==item.id));}}>Remover item inativo</button>}
  </details>)}
  <div className="flex flex-wrap gap-2">{(['ITEM','PIZZA','COMBO'] as const).map(k=><button key={k} className={BTN} type="button" disabled={busy||items.length>=100} onClick={()=>add(k)}>{k==='ITEM'?'Adicionar produto':k==='PIZZA'?'Adicionar pizza':'Adicionar combo'}</button>)}</div>
  <h4 className="font-semibold text-white">Taxas por zona</h4>
  {zones.map((z,i)=><div key={i} className="grid gap-2 sm:grid-cols-3"><label className="text-sm text-slate-300">Identificador da zona<input className={FIELD} value={z.id} disabled={busy||!!latest?.deliveryZones.some(x=>x.id===z.id)} onChange={e=>setZones(old=>setAt(old,i,{...z,id:e.target.value}))}/></label><label className="text-sm text-slate-300">Nome<input className={FIELD} value={z.name} disabled={busy} onChange={e=>setZones(old=>setAt(old,i,{...z,name:e.target.value}))}/></label><PriceField label="Taxa" value={z.feeMinor} disabled={busy} change={v=>setZones(old=>setAt(old,i,{...z,feeMinor:v??0}))}/><label className="text-sm text-slate-300"><input type="checkbox" checked={z.active} disabled={busy} onChange={e=>setZones(old=>setAt(old,i,{...z,active:e.target.checked}))}/> Ativa</label></div>)}
  <button className={BTN} type="button" disabled={busy||zones.length>=60} onClick={()=>setZones(old=>[...old,{id:'',name:'',active:false,feeMinor:0}])}>Adicionar zona</button>
  <label className="text-sm text-slate-300">Expiração (ISO, opcional; preserve a validade existente)<input className={FIELD} value={expires} disabled={busy} onChange={e=>setExpires(e.target.value)} placeholder="AAAA-MM-DDTHH:mm:ssZ"/></label>
  {latest?.promotions.length?<p className="text-sm text-slate-300">{latest.promotions.length} promoções existentes serão preservadas.</p>:null}
  {problem&&<p role="alert" className="text-rose-300">{problem}</p>}
  <button type="button" className={PRIMARY} disabled={busy} onClick={()=>void publish()}>Publicar cardápio revisado</button>
 </details>;
}
export function LineEditor({catalog,add,busy}:{catalog:UnitCatalogRevision;add:(l:OrderLineSelection)=>void;busy:boolean}){
 const [itemId,setItemId]=useState(''),[quantity,setQuantity]=useState(1),[size,setSize]=useState(''),[flavors,setFlavors]=useState<string[]>([]),[variant,setVariant]=useState(''),[border,setBorder]=useState(''),[addons,setAddons]=useState<string[]>([]);
 const item=catalog.items.find(x=>x.id===itemId&&x.active),p=item?.pizza;
 const toggle=(xs:string[],v:string)=>xs.includes(v)?xs.filter(x=>x!==v):[...xs,v];
 function append(){
  if(!item||!Number.isSafeInteger(quantity)||quantity<1||quantity>50)return;
  add({catalogItemId:item.id,quantity,...(p?{sizeId:size,flavorIds:flavors,...(border?{borderId:border}:{}),addonIds:addons}:item.kind==='ITEM'?{...(variant?{variantId:variant}:{}),addonIds:addons}:{})});
  setQuantity(1);
 }
 return <div className={BOX}>
  <label className="text-sm text-slate-300">Produto<select className={FIELD} value={itemId} disabled={busy} onChange={e=>{setItemId(e.target.value);setSize('');setFlavors([]);setVariant('');setBorder('');setAddons([]);}}><option value="">Selecione</option>{catalog.items.filter(x=>x.active).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
  {p&&<><label className="text-sm text-slate-300">Tamanho<select className={FIELD} value={size} disabled={busy} onChange={e=>{setSize(e.target.value);setFlavors([]);setBorder('');setAddons([]);}}><option value="">Selecione</option>{p.sizes.filter(x=>x.active).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   {size&&<><fieldset className="space-y-1"><legend className="text-sm text-slate-300">Sabores (até {p.maxFlavors})</legend>{p.flavors.filter(x=>x.active&&Number.isSafeInteger(x.pricesBySize[size])).map(x=><label key={x.id} className="block text-sm text-slate-200"><input type="checkbox" checked={flavors.includes(x.id)} disabled={busy||!flavors.includes(x.id)&&flavors.length>=p.maxFlavors} onChange={()=>setFlavors(v=>toggle(v,x.id))}/> {x.name} · {money(x.pricesBySize[size])}</label>)}</fieldset><label className="text-sm text-slate-300">Borda<select className={FIELD} value={border} disabled={busy} onChange={e=>setBorder(e.target.value)}><option value="">Sem borda adicional</option>{p.borders.filter(x=>x.active&&Number.isSafeInteger(x.pricesBySize[size])).map(x=><option key={x.id} value={x.id}>{x.name} · {money(x.pricesBySize[size])}</option>)}</select></label>
   {p.addons.filter(x=>x.active&&Number.isSafeInteger(x.pricesBySize[size])).map(x=><label key={x.id} className="block text-sm text-slate-200"><input type="checkbox" disabled={busy} checked={addons.includes(x.id)} onChange={()=>setAddons(v=>toggle(v,x.id))}/> {x.name} · {money(x.pricesBySize[size])}</label>)}</>}
  </>}
  {item?.kind==='ITEM'&&<><label className="text-sm text-slate-300">Variação<select className={FIELD} value={variant} disabled={busy} onChange={e=>setVariant(e.target.value)}><option value="">Padrão</option>{item.variants?.filter(x=>x.active).map(x=><option key={x.id} value={x.id}>{x.name} · {money(x.priceMinor)}</option>)}</select></label>{item.addons?.filter(x=>x.active).map(x=><label key={x.id} className="block text-sm text-slate-200"><input type="checkbox" checked={addons.includes(x.id)} disabled={busy} onChange={()=>setAddons(v=>toggle(v,x.id))}/> {x.name} · {money(x.priceMinor)}</label>)}</>}
  <label className="text-sm text-slate-300">Quantidade<input type="number" min={1} max={50} className={FIELD} value={quantity} disabled={busy} onChange={e=>setQuantity(Number(e.target.value))}/></label>
  <button className={BTN} type="button" disabled={busy||!item||!Number.isInteger(quantity)||quantity<1||quantity>50||!!p&&(!size||!flavors.length)||addons.length>12} onClick={append}>Adicionar ao pedido</button>
 </div>;
}
const orderLabels:Record<Order['status'],string>={DRAFT:'Rascunho',CONFIRMED:'Confirmado',CANCELLED:'Cancelado'};
const productionLabels:Record<Order['productionState'],string>={NOT_DISPATCHED:'Não enviado',AWAITING_ACK:'Aguardando integração',QUEUED:'Na fila',IN_PREPARATION:'Em preparo',READY:'Pronto',COMPLETED:'Concluído',MANUAL_REVIEW_REQUIRED:'Revisão necessária'};
const paymentLabels:Record<OrderPayment['status'],string>={CREATION_RESERVED:'Preparando cobrança',PENDING:'Aguardando recebimento',RECONCILIATION_REQUIRED:'Requer reconciliação',CONFIRMED:'Recebimento registrado',FAILED:'Falhou',CANCELLED:'Cancelado',EXPIRED:'Expirado',REFUND_PENDING:'Estorno pendente',REFUNDED:'Estornado'};
export function exactOrderMessage(order:Order){return 'CONFIRMO PEDIDO '+order.id+' TOTAL '+order.totalMinor+' CENTAVOS';}
export function deliveryFor(address:string,settings:UnitFulfillmentSettings|null,catalog:UnitCatalogRevision|null):OrderFulfillmentInput|null{
 const matches=[...address.matchAll(/(?:^|\D)(\d{5})-?(\d{3})(?!\d)/g)];
 if(matches.length!==1||address.length<12||address.length>300||!settings||!catalog)return null;
 const cep=matches[0][1]+matches[0][2],ranges=settings.postalRanges.filter(r=>cep>=r.fromCep&&cep<=r.toCep);
 if(ranges.length!==1||!catalog.deliveryZones.some(z=>z.id===ranges[0].zoneId&&z.active))return null;
 return {kind:'DELIVERY',zoneId:ranges[0].zoneId,address};
}
function OrderDetail({order,conversation,role,tenantId,unitId,request,onChanged}:{order:Order;conversation:Conversation|undefined;role:string;tenantId:string;unitId:string;request:Requester;onChanged:()=>void}){
 const base='/api/orders/units/'+encodeURIComponent(unitId)+'/'+encodeURIComponent(order.id);
 const pay='/api/order-payments/units/'+encodeURIComponent(unitId)+'/orders/'+encodeURIComponent(order.id);
 const [payment,setPayment]=useState<OrderPayment|null>(null),[known,setKnown]=useState(false),[proof,setProof]=useState(''),[method,setMethod]=useState<'CASH_ON_DELIVERY'|'CARD_ON_DELIVERY'>('CASH_ON_DELIVERY'),[receipt,setReceipt]=useState(''),[received,setReceived]=useState(0),[busy,setBusy]=useState(false),[note,setNote]=useState(''),[error,setError]=useState('');
 const [cancelReason,setCancelReason]=useState('');
 const mount=useRef(true);
 useEffect(()=>{mount.current=true;return()=>{mount.current=false;};},[]);
 const readPayment=async()=>{const raw=await request(pay);if(!mount.current)return;const p=raw===null?null:scope<OrderPayment>(raw,tenantId,unitId);if(p&&(p.orderId!==order.id||p.customerId!==order.customerId||p.amountMinor!==order.totalMinor))throw Error('CRM_SCOPE_INVALID');setPayment(p);setKnown(true);};
 useEffect(()=>{setKnown(false);void readPayment().catch(()=>{if(mount.current)setError('Não foi possível verificar o pagamento deste pedido.');});},[order.id,order.version]);
 async function run(task:()=>Promise<void>){if(busy)return;setBusy(true);setError('');setNote('');try{await task();}catch(e){if(mount.current)setError(errorText(e));}finally{if(mount.current)setBusy(false);}}
 async function findProof(){
  if(!conversation)return;
  const raw=await request('/api/conversations/'+encodeURIComponent(conversation.id)+'/messages');
  const messages=scopedList<Message>(raw,tenantId);
  if(messages.some(m=>m.conversationId!==conversation.id||m.customerId!==order.customerId))throw Error('CRM_SCOPE_INVALID');
  const found=messages.filter(m=>m.direction==='INBOUND'&&m.senderType==='CUSTOMER'&&m.type==='TEXT'&&m.text?.trim().toUpperCase()===exactOrderMessage(order).toUpperCase()&&Date.parse(m.occurredAt)>=Date.parse(order.updatedAt)).sort((a,b)=>b.occurredAt.localeCompare(a.occurredAt))[0];
  setProof(found?'conversation:'+conversation.id+':'+found.id:'');
  setNote(found?'Mensagem localizada. O servidor ainda verificará sua origem autenticada ao confirmar.':'Nenhuma confirmação exata desta revisão foi localizada. Não confirme por conta própria.');
 }
 async function mutate(path:string,body?:unknown){await request(path,'POST',body);await readPayment();onChanged();setNote('Operação registrada; estado atualizado pelo servidor.');}
 const summary=order.lines.map(l=>l.quantity+' × '+l.name+(l.size?' ('+l.size.name+')':'')+(l.flavors?.length?' — '+l.flavors.map(f=>f.name).join(' / '):'')+(l.variant?' — '+l.variant.name:'')+(l.border?' — borda '+l.border.name:'')+(l.addons?.length?' — '+l.addons.map(a=>a.name).join(', '):'')+': '+money(l.totalMinor)).join('\n')+'\n'+(order.fulfillment.kind==='DELIVERY'?'Entrega: '+order.fulfillment.address+' · '+money(order.deliveryFeeMinor):'Retirada no estabelecimento')+(order.discountMinor>0?'\nDesconto aplicado: '+money(order.discountMinor):'')+'\nTotal: '+money(order.totalMinor)+(order.status==='DRAFT'?'\nPara confirmar, responda exatamente:\n'+exactOrderMessage(order):'');
 return <article className={BOX}><h3 className="text-lg font-semibold text-white">Pedido nº {order.orderNumber} — {orderLabels[order.status]}</h3>
  <p className="text-sm text-slate-300">Cozinha: {productionLabels[order.productionState]} · Revisão {order.version}</p>
  <pre className="whitespace-pre-wrap break-words rounded-lg bg-slate-900 p-3 text-sm text-white">{summary}</pre>
  {error&&<p role="alert" className="text-sm text-rose-300">{error}</p>}{note&&<p role="status" className="text-sm text-emerald-300">{note}</p>}
  {order.status==='DRAFT'&&<><p className="text-sm text-slate-300">Envie o resumo pelo WhatsApp do estabelecimento. O aplicativo não registrará uma mensagem como enviada nem confirmará o pedido sem a resposta real do cliente.</p>
   <button type="button" className={BTN} disabled={busy} onClick={()=>void run(async()=>{await navigator.clipboard.writeText(summary);setNote('Resumo copiado. Envie pelo WhatsApp da empresa.');})}>Copiar resumo para o cliente</button>
   <button type="button" className={BTN} disabled={busy||!conversation} onClick={()=>void run(findProof)}>Consultar confirmação recebida</button>
   <button type="button" className={PRIMARY} disabled={busy||!proof} onClick={()=>void run(()=>mutate(base+'/confirm',{expectedVersion:order.version,confirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:proof,totalMinor:order.totalMinor}}))}>Confirmar pedido com evidência</button>
   <label className="text-sm text-slate-300">Motivo de cancelamento<input className={FIELD} value={cancelReason} onChange={e=>setCancelReason(e.target.value)}/></label><button className={BTN} type="button" disabled={busy||!cancelReason.trim()} onClick={()=>{if(window.confirm('Cancelar somente este rascunho?'))void run(()=>mutate(base+'/cancel',{expectedVersion:order.version,reason:cancelReason}));}}>Cancelar rascunho</button>
  </>}
  {order.status==='CONFIRMED'&&<><h4 className="font-semibold text-white">Pagamento e produção</h4>
   <p className="text-sm text-slate-300">{known?(payment?paymentLabels[payment.status]:'Nenhum pagamento registrado'):'Pagamento não verificado'}</p>
   {known&&!payment&&<><label className="text-sm text-slate-300">Pagamento na entrega ou retirada<select className={FIELD} value={method} onChange={e=>setMethod(e.target.value as typeof method)}><option value="CASH_ON_DELIVERY">Dinheiro</option><option value="CARD_ON_DELIVERY">Cartão presencial</option></select></label><button type="button" className={BTN} disabled={busy} onClick={()=>void run(()=>mutate(pay,{method,idempotencyKey:'offline_'+order.id+'_'+method}))}>Registrar forma de pagamento combinada</button></>}
   {known&&payment?.status==='PENDING'&&['CASH_ON_DELIVERY','CARD_ON_DELIVERY'].includes(payment.method)&&COLLECT.includes(role)&&<>
    <label className="text-sm text-slate-300">Referência do comprovante / caixa<input className={FIELD} value={receipt} maxLength={96} onChange={e=>setReceipt(e.target.value)} placeholder="caixa-2026-001"/></label>
    {payment.method==='CASH_ON_DELIVERY'&&<PriceField label="Valor efetivamente recebido" value={received} change={v=>setReceived(v??0)}/>}
    <button className={PRIMARY} type="button" disabled={busy||!receipt.trim()||payment.method==='CASH_ON_DELIVERY'&&received<payment.amountMinor} onClick={()=>{if(window.confirm('Confirma que o valor foi efetivamente recebido e conferido?'))void run(()=>mutate(pay+'/collect',{expectedVersion:payment.version,amountMinor:payment.amountMinor,receiptRef:receipt,...(payment.method==='CASH_ON_DELIVERY'?{receivedMinor:received}:{})}));}}>Confirmar recebimento presencial</button>
   </>}
   {known&&payment&&order.productionState==='NOT_DISPATCHED'&&RELEASE.includes(role)&&
    (payment.status==='CONFIRMED'||payment.status==='PENDING'&&['CASH_ON_DELIVERY','CARD_ON_DELIVERY'].includes(payment.method))&&<button className={PRIMARY} type="button" disabled={busy} onClick={()=>void run(()=>mutate('/api/fulfillment/units/'+encodeURIComponent(unitId)+'/orders/'+encodeURIComponent(order.id)+'/release'))}>Liberar para cozinha</button>}
   <p className="text-sm text-slate-400">Pix dinâmico e envio automático de notificações dependem de homologação própria. Não são simulados neste painel.</p>
  </>}
 </article>;
}
interface Data {catalog:UnitCatalogRevision|null;latest:UnitCatalogRevision|null;orders:Order[];customers:Customer[];conversations:Conversation[];settings:UnitFulfillmentSettings|null;}
export function FoodOperationsPanel(props:{tenantId:string;unitId:string;role:string}){
 return <ScopedFoodOperations key={JSON.stringify([props.tenantId,props.unitId,props.role])} {...props}/>;
}
function ScopedFoodOperations({tenantId,unitId,role}:{tenantId:string;unitId:string;role:string}){
 const admin=ADMIN.includes(role),allowed=OPERATORS.includes(role);
 const root='/units/'+encodeURIComponent(unitId);
 const [data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState(''),[customerId,setCustomerId]=useState(''),[lines,setLines]=useState<OrderLineSelection[]>([]),[kind,setKind]=useState<'PICKUP'|'DELIVERY'>('PICKUP'),[address,setAddress]=useState(''),[selected,setSelected]=useState(''),[reload,setReload]=useState(0),[pending,setPending]=useState<CreateOrderInput|null>(null);
 const scopeAbort=useRef<AbortController|null>(null);
 const request:Requester=async(path,method='GET',body)=>{const c=scopeAbort.current;if(!c||c.signal.aborted)throw Error('CRM_SCOPE_INVALID');return commercialRequest(tenantId,path,c.signal,method,body);};
 useEffect(()=>{
  if(!allowed)return;
  const c=new AbortController();scopeAbort.current=c;setError('');
  const read=(path:string)=>commercialRequest(tenantId,path,c.signal);
  Promise.all([read('/api/commerce'+root+'/catalog'),admin?read('/api/commerce'+root+'/catalog/latest'):Promise.resolve(null),read('/api/orders'+root),read('/api/customers?view=food&unitId='+encodeURIComponent(unitId)),read('/api/conversations'),read('/api/fulfillment'+root+'/settings')]).then(([catalog,latest,orders,customers,conversations,settings])=>{
   if(c.signal.aborted)return;
   const scopedOrders=scopedList<Order>(orders,tenantId).map(x=>scope<Order>(x,tenantId,unitId));
   const people=scopedList<Customer>(customers,tenantId).filter(p=>p.status==='ACTIVE'&&p.id.startsWith('evo_')&&p.externalIdentities.some(x=>x.source==='evolution'&&x.value===unitId+':'+p.phone));
   const contacts=new Set(people.map(p=>p.id));
   setData({catalog:catalog===null?null:scope<UnitCatalogRevision>(catalog,tenantId,unitId),latest:latest===null?null:scope<UnitCatalogRevision>(latest,tenantId,unitId),orders:scopedOrders,customers:people,conversations:scopedList<Conversation>(conversations,tenantId).filter(v=>contacts.has(v.customerId)&&v.channel==='WHATSAPP'&&v.id.startsWith('evo_')&&v.externalConversationId===v.id),settings:settings===null?null:scope<UnitFulfillmentSettings>(settings,tenantId,unitId)});
  }).catch(e=>{if(!c.signal.aborted){setData(null);setError(errorText(e));}});
  return()=>{c.abort();if(scopeAbort.current===c)scopeAbort.current=null;};
 },[tenantId,unitId,role,reload]);
 if(!allowed)return null;
 async function run(task:()=>Promise<void>){if(busy)return;const c=scopeAbort.current;setBusy(true);setError('');setNote('');try{await task();}catch(e){if(c&&!c.signal.aborted)setError(errorText(e));}finally{if(c&&!c.signal.aborted)setBusy(false);}}
 const refresh=()=>{setData(null);setReload(n=>n+1);};
 const current=data?.orders.find(o=>o.id===selected);
 const conversation=data?.conversations.find(x=>x.customerId===customerId&&x.status==='OPEN');
 const orderConversation=data?.conversations.find(x=>x.customerId===current?.customerId);
 const fulfillment:OrderFulfillmentInput|null=kind==='PICKUP'?{kind:'PICKUP'}:deliveryFor(address,data?.settings??null,data?.catalog??null);
 async function createDraft(){
  let input=pending;
  if(!input){
   if(!data?.catalog||!customerId||!lines.length||!fulfillment)return;
   input={customerId,expectedCatalogVersion:data.catalog.version,lines,fulfillment,idempotencyKey:'assist_'+id()};
  }
  setPending(input);
  const raw=await request('/api/orders'+root,'POST',input);
  const o=scope<Order>(raw,tenantId,unitId);
  if(o.customerId!==input.customerId||typeof o.id!=='string')throw Error('CRM_SCOPE_INVALID');
  setPending(null);setLines([]);setAddress('');setSelected(o.id);setNote('Rascunho registrado. Confira o total calculado pelo servidor.');
  setBusy(false);refresh();
 }
 return <section className="mt-5 rounded-2xl border border-emerald-700/40 bg-slate-900 p-4 sm:p-5 space-y-4" aria-label="Cardápio e pedidos alimentares">
  <header><h2 className="text-xl font-bold text-white">Cardápio, atendimento e pedidos</h2><p className="text-sm text-slate-300">Unidade {unitId} · operação assistida, com registros reais e preços calculados pelo motor de pedidos.</p></header>
  {error&&<p role="alert" className="text-sm text-rose-300">{error}</p>}{note&&<p role="status" className="text-sm text-emerald-300">{note}</p>}
  <button type="button" className={BTN} disabled={busy} onClick={refresh}>Atualizar cardápio e pedidos</button>
  {!data&&!error&&<p role="status" className="text-sm text-slate-300">Consultando unidade...</p>}
  {data&&<>
   {admin&&<CatalogEditor key={String(data.latest?.version??0)} latest={data.latest} busy={busy} save={input=>run(async()=>{const raw=await request('/api/commerce'+root+'/catalog/revisions','POST',input);scope<UnitCatalogRevision>(raw,tenantId,unitId);setNote('Cardápio publicado. Revise o aceite da unidade.');setBusy(false);refresh();})}/>}
   {!data.catalog?<p className="text-sm text-amber-200">Nenhum cardápio vigente. Publique os itens e valores conferidos para receber pedidos.</p>:<div className={BOX}>
    <h3 className="text-lg font-semibold text-white">Novo pedido assistido</h3>
    <p className="text-sm text-slate-300">Selecione um cliente recebido pelo WhatsApp desta unidade. A montagem é humana; o servidor calcula preços, taxas e total.</p>
    <label className="text-sm text-slate-300">Cliente<select className={FIELD} value={customerId} disabled={busy||!!pending} onChange={e=>setCustomerId(e.target.value)}><option value="">Selecione contato</option>{data.customers.map(c=><option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}</select></label>
    {conversation&&<button type="button" className={BTN} disabled={busy||!!pending||conversation.handlingMode==='HUMAN'} onClick={()=>void run(async()=>{const r=await request('/api/channels/evolution'+root+'/conversations/'+encodeURIComponent(conversation.id)+'/handoff','POST');const response=scope<{tenantId:string;unitId:string;conversationId:string;handlingMode:string}>(r,tenantId,unitId);if(response.conversationId!==conversation.id||response.handlingMode!=='HUMAN')throw Error('CRM_SCOPE_INVALID');setNote('Atendimento humano registrado. Responda pelo WhatsApp da empresa.');setBusy(false);refresh();})}>{conversation.handlingMode==='HUMAN'?'Atendimento humano ativo':'Assumir atendimento humano'}</button>}
    <LineEditor key={String(data.catalog.version)} catalog={data.catalog} add={line=>setLines(old=>old.length<40?[...old,line]:old)} busy={busy||!!pending||lines.length>=40}/>
    {lines.map((l,i)=><div key={i} className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-200"><span>{l.quantity} × {data.catalog!.items.find(x=>x.id===l.catalogItemId)?.name??'Item indisponível'}</span><button className={BTN} type="button" disabled={busy||!!pending} onClick={()=>setLines(old=>old.filter((_,n)=>n!==i))}>Remover</button></div>)}
    <label className="text-sm text-slate-300">Recebimento<select className={FIELD} value={kind} disabled={busy||!!pending} onChange={e=>setKind(e.target.value as typeof kind)}><option value="PICKUP">Retirada</option><option value="DELIVERY">Entrega</option></select></label>
    {kind==='DELIVERY'&&<><label className="text-sm text-slate-300">Endereço completo com CEP<input className={FIELD} value={address} disabled={busy||!!pending} onChange={e=>setAddress(e.target.value)} maxLength={300}/></label><p className="text-sm text-slate-300">{fulfillment?'Zona de entrega localizada; o servidor verificará a cobertura e calculará a taxa.':'Informe um CEP pertencente à cobertura configurada.'}</p></>}
    {pending&&<p role="alert" className="text-sm text-amber-200">Solicitação pendente de verificação. {busy?'Aguardando resposta do servidor.':'Repetir usa a mesma chave; não crie um novo pedido sem reconciliar o anterior.'}</p>}
    <button className={PRIMARY} type="button" disabled={busy||!pending&&(!customerId||!lines.length||!fulfillment)} onClick={()=>void run(createDraft)}>{pending?'Consultar/repetir mesma solicitação':'Calcular e registrar rascunho'}</button>
   </div>}
   <div className={BOX}><h3 className="text-lg font-semibold text-white">Pedidos registrados</h3>
    {data.orders.length===0&&<p className="text-sm text-slate-300">Nenhum pedido registrado nesta unidade.</p>}
    {data.orders.slice(0,50).map(o=><button key={o.id} className={BTN+' block w-full text-left'} type="button" aria-pressed={selected===o.id} onClick={()=>setSelected(o.id)}>Pedido nº {o.orderNumber} · {orderLabels[o.status]} · {money(o.totalMinor)}</button>)}
    {data.orders.length>50&&<p className="text-sm text-slate-300">Exibindo os 50 pedidos mais recentes.</p>}
   </div>
   {current&&<OrderDetail key={current.id+':'+current.version} order={current} conversation={orderConversation} role={role} tenantId={tenantId} unitId={unitId} request={request} onChanged={refresh}/>}
  </>}
 </section>;
}
