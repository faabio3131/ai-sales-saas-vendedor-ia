import {normalizedQuestion} from '../business/service';
import type {BusinessProfileRevision} from '../business/model';
import type {UnitCatalogItem,UnitCatalogRevision} from '../commerce/model';
import type {UnitFulfillmentSettings} from '../fulfillment/model';
import {assessDelivery,extractCep} from '../fulfillment/policy';
import type {OrderFulfillmentInput,OrderLineSelection} from '../orders/model';
import {priceOrder,type PricedOrder} from '../orders/pricing';
import {hasInjectionMarkers} from '../ai/cognitiveContext';
import {classifyCommercialRisks} from '../governance/risk';

const money=(n:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n/100);
const orderPattern=/^(?:quero|gostaria de)\s+(.+?)\s+para\s+(retirada|entrega em (.+))$/i;
const counts:Record<string,number>={um:1,uma:1,dois:2,duas:2,tres:3,quatro:4,cinco:5};
export const foodOrderRequest=(text:string)=>/^(?:quero|gostaria de)\s+(?:[0-9]+|um|uma|dois|duas|tres|quatro|cinco)\b/.test(normalizedQuestion(text))||orderPattern.test(text.trim());
export const foodOrderDeliveryRequested=(text:string)=>!!orderPattern.exec(text.trim())?.[3];
function unique<T>(matches:T[]):T|undefined{return matches.length===1?matches[0]:undefined;}
function findNamed<T extends {name:string;active:boolean}>(options:readonly T[]|undefined,name:string):T|undefined{
 return unique((options??[]).filter(o=>o.active&&normalizedQuestion(o.name)===name));
}
function splitOnce(text:string,delimiter:string):[string,string|undefined]{
 const parts=text.split(delimiter);
 if(parts.length>2||parts.some(x=>!x.trim()))throw Error('ambiguous selection');
 return [parts[0],parts[1]];
}
function itemNames(name:string):string[]{
 const exact=normalizedQuestion(name),parts=exact.split(' ');
 // A bounded regular plural alias, never fuzzy-match or silently choose a SKU.
 return [exact,[parts[0]+'s',...parts.slice(1)].join(' ')];
}
function namedIds<T extends {id:string;name:string;active:boolean}>(list:readonly T[]|undefined,text:string|undefined,max:number):string[]{
 if(text===undefined)return [];
 const labels=text.split(/\s*\/\s*/);
 if(!labels.length||labels.length>max||labels.some(x=>!x.trim()))throw Error('invalid choices');
 const ids=labels.map(label=>findNamed(list,label)?.id);
 if(ids.some(x=>x===undefined)||new Set(ids).size!==ids.length)throw Error('unavailable choices');
 return ids as string[];
}
function resolveItem(item:UnitCatalogItem,text:string,quantity:number):OrderLineSelection|null{
 const [beforeAddons,addons]=splitOnce(text.replace(' com adicionais ',' com adicional '),' com adicional ');
 const [base,border]=splitOnce(beforeAddons,' com borda ');
 if(item.kind==='PIZZA'){
  if(!item.pizza)return null;
  const [label,flavors]=splitOnce(base,' sabor ');
  if(!flavors)return null;
  const sizes=item.pizza.sizes.filter(size=>size.active&&itemNames(item.name).some(name=>label===name+' '+normalizedQuestion(size.name)));
  const size=unique(sizes);if(!size)return null;
  const flavorIds=namedIds(item.pizza.flavors,flavors,item.pizza.maxFlavors);
  const chosenBorder=border===undefined?undefined:findNamed(item.pizza.borders,border);
  if(border!==undefined&&!chosenBorder)throw Error('invalid border');
  const addonIds=namedIds(item.pizza.addons,addons,12);
  return {catalogItemId:item.id,quantity,sizeId:size.id,flavorIds,...(chosenBorder?{borderId:chosenBorder.id}:{}),...(addonIds.length?{addonIds}:{})};
 }
 if(border!==undefined)return null;
 const [label,variant]=splitOnce(base,' variante ');
 if(!itemNames(item.name).includes(label))return null;
 if(item.kind==='COMBO'){
  if(variant!==undefined||addons!==undefined)return null;
  return {catalogItemId:item.id,quantity};
 }
 const selected=variant===undefined?undefined:findNamed(item.variants,variant);
 // If there are active variants, the customer must choose explicitly.
 if((variant!==undefined||item.variants?.some(x=>x.active))&&!selected)throw Error('variant required');
 const addonIds=namedIds(item.addons,addons,12);
 return {catalogItemId:item.id,quantity,...(selected?{variantId:selected.id}:{}),...(addonIds.length?{addonIds}:{})};
}
function resolveLine(raw:string,items:UnitCatalogItem[]):OrderLineSelection{
 const match=/^(\d{1,2}|um|uma|dois|duas|tres|quatro|cinco) (.+)$/.exec(normalizedQuestion(raw));
 if(!match)throw Error('quantity required');
 const quantity=counts[match[1]]??Number(match[1]);
 if(!Number.isSafeInteger(quantity)||quantity<1||quantity>50)throw Error('quantity invalid');
 const matches:OrderLineSelection[]=[];
 for(const item of items.filter(x=>x.active)){
  const candidate=resolveItem(item,match[2],quantity);
  if(candidate)matches.push(candidate);
 }
 const selection=unique(matches);if(!selection)throw Error('selection ambiguous');
 return selection;
}
export interface FoodOrderPreview{
 lines:OrderLineSelection[];fulfillment:OrderFulfillmentInput;priced:PricedOrder;
 catalogVersion:number;fulfillmentVersion?:number;text:string;
}
export function foodFulfillmentInScope(profile:BusinessProfileRevision,settings:UnitFulfillmentSettings|null|undefined):settings is UnitFulfillmentSettings{
 return !!settings&&settings.tenantId===profile.tenantId&&settings.unitId===profile.unitId&&
  Number.isSafeInteger(settings.version)&&settings.version>0&&settings.operationMode===profile.capabilityRegistry.operationMode;
}
/** Read-only T03/T06 pre-checkout. No creation, confirmation, PSP call,
 * delivery promise or production release. Only explicit customer selections,
 * canonical prices and approved CEP ranges are accepted. */
export function foodOrderPreview(text:string,catalog:UnitCatalogRevision,profile:BusinessProfileRevision,settings?:UnitFulfillmentSettings,now=new Date().toISOString()):FoodOrderPreview|null{
 if(typeof text!=='string'||text.length>500||/[\u0000-\u001f]/.test(text)||hasInjectionMarkers(text)||classifyCommercialRisks(text).length||
  profile.tenantId!==catalog.tenantId||profile.unitId!==catalog.unitId||profile.capabilityRegistry.vertical!=='FOOD_SERVICE'||
  !profile.capabilityRegistry.capabilities.includes('ORDERING')||!Number.isSafeInteger(catalog.version)||catalog.version<1||
  !Number.isFinite(Date.parse(now))||catalog.effectiveFrom>now||!!catalog.expiresAt&&catalog.expiresAt<=now)return null;
 const match=orderPattern.exec(text.trim());if(!match)return null;
 try{
  const raw=match[1].split(';');if(raw.length<1||raw.length>10)throw Error('line limit');
  const lines=raw.map(x=>resolveLine(x,catalog.items));
  let fulfillment:OrderFulfillmentInput={kind:'PICKUP'},fulfillmentVersion:number|undefined;
  if(match[3]){
   if(!profile.capabilityRegistry.capabilities.includes('DELIVERY')||!foodFulfillmentInScope(profile,settings))return null;
   const address=match[3].trim(),cep=extractCep(address);
   const range=unique(settings.postalRanges.filter(r=>cep>=r.fromCep&&cep<=r.toCep));
   if(!range)return null;
   fulfillment={kind:'DELIVERY',zoneId:range.zoneId,address};fulfillmentVersion=settings.version;
  }
  const priced=priceOrder(catalog,{lines,fulfillment},now);
  if(priced.totalMinor<=0)return null;
  if(fulfillment.kind==='DELIVERY')assessDelivery(priced,settings!,catalog);
  const summary=priced.lines.map(line=>{
   const details=[line.size?.name,line.variant?.name,line.flavors?.map(x=>x.name).join(' / '),line.border?'borda '+line.border.name:undefined,
    line.addons?.length?'adicionais '+line.addons.map(x=>x.name).join(' / '):undefined,
    line.comboComponents?.length?line.comboComponents.map(x=>x.quantity+'× '+x.name).join(' / '):undefined].filter(Boolean);
   return line.quantity+'× '+line.name+(details.length?' ('+details.join(', ')+')':'')+' — '+money(line.totalMinor);
  });
  const reply=['Prévia do pedido (ainda não registrado):',...summary,'Subtotal: '+money(priced.subtotalMinor),
   fulfillment.kind==='DELIVERY'?'Entrega: '+money(priced.deliveryFeeMinor):'Retirada: sem taxa',
   'Total: '+money(priced.totalMinor),'Esta é uma prévia de valores. Nossa equipe precisa registrar o pedido e enviar a confirmação. Nenhuma cobrança ou preparação foi iniciada.'].join('\n');
  if(reply.length>3500)return null;
  return {lines,fulfillment,priced,catalogVersion:catalog.version,...(fulfillmentVersion===undefined?{}:{fulfillmentVersion}),text:reply};
 }catch{return null;}
}
