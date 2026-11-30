import type {UnitCatalogItem,UnitCatalogRevision} from '../commerce/model';
import {normalizedQuestion} from '../business/service';

const money=(n:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n/100);
const safeMoney=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0;
const MAX=3500;
const heading='Cardápio disponível (valores unitários):';
const footer='Valores sujeitos à confirmação do pedido. Para montar seu pedido, informe itens, quantidades e se prefere entrega ou retirada; nossa equipe confere os detalhes.';
function describe(item:UnitCatalogItem):string[]{
 if(item.kind==='PIZZA'&&item.pizza){
  const p=item.pizza,lines=[item.name+' — tamanhos e sabores:'];
  for(const size of p.sizes.filter(x=>x.active)){
   const choices=p.flavors.filter(x=>x.active&&safeMoney(x.pricesBySize[size.id])).map(x=>size.name+' · '+x.name+' '+money(x.pricesBySize[size.id]));
   lines.push(...choices);
  }
  if(lines.length===1)return [];
  if(p.maxFlavors===2)lines.push('Até dois sabores. Meio a meio: '+(p.halfHalfPricing==='MAX_FLAVOR'?'valor do sabor mais caro.':'média dos sabores, arredondada para cima em centavos.'));
  for(const [name,options] of [['Bordas',p.borders],['Adicionais',p.addons]] as const){
   for(const size of p.sizes.filter(x=>x.active)){
    const choices=options.filter(x=>x.active&&safeMoney(x.pricesBySize[size.id])).map(x=>x.name+' '+money(x.pricesBySize[size.id]));
    if(choices.length)lines.push(name+' ('+size.name+'): '+choices.join('; '));
   }
  }
  return lines;
 }
 if(!safeMoney(item.priceMinor))return [];
 const lines=[item.name+' — '+money(item.priceMinor)];
 if(item.variants?.length)lines.push('Variações (preço unitário por variação): '+item.variants.filter(x=>x.active).map(x=>x.name+' '+money(x.priceMinor)).join('; '));
 if(item.addons?.length)lines.push('Adicionais: '+item.addons.filter(x=>x.active).map(x=>x.name+' '+money(x.priceMinor)).join('; '));
 return lines;
}
/** Read-only, deterministic responses. No model-generated price, stock, ETA,
 * order confirmation, allergen or payment statement. Ambiguity -> human. */
export function foodCatalogReply(text:string,catalog:UnitCatalogRevision):string|null{
 const q=normalizedQuestion(text);
 const menu=/^(cardapio|menu|ver cardapio|quero ver o cardapio|qual o cardapio|manda o cardapio|me manda o cardapio|me envie o cardapio)$/.test(q);
 const exact=/^(?:preco de|preco do|preco da|quanto custa|valor de|valor do|valor da) (.+)$/.exec(q)?.[1];
 if(!menu&&!exact)return null;
 const available=catalog.items.filter(x=>x.active&&(x.kind!=='COMBO'||!!x.components?.length&&x.components.every(c=>catalog.items.some(i=>i.id===c.itemId&&i.active&&i.kind==='ITEM'))));
 const matching=menu?available:available.filter(x=>normalizedQuestion(x.name)===exact);
 if(!menu&&!matching.length){
  // A pizza catalog may hold dozens of flavors under a single SKU.
  // Resolve only one unambiguous active flavor and list its size-specific values.
  const flavors=available.flatMap(item=>item.pizza?item.pizza.flavors.filter(x=>x.active&&normalizedQuestion(x.name)===exact).map(flavor=>({item,flavor})):[]);
  if(flavors.length!==1)return null;
  const {item,flavor}=flavors[0],p=item.pizza!;
  const prices=p.sizes.filter(s=>s.active&&safeMoney(flavor.pricesBySize[s.id])).map(s=>s.name+' · '+flavor.name+' '+money(flavor.pricesBySize[s.id]));
  if(!prices.length)return null;
  const response=item.name+'\n'+prices.join('\n')+'\n\n'+footer;
  return response.length<=MAX?response:null;
 }
 if(!matching.length||!menu&&matching.length!==1)return null;
 let body=heading,printed=0,partial=false;
 for(const item of matching){
  const lines=describe(item);
  if(!lines.length)continue;
  let itemPrinted=false;
  for(const line of lines){
   const block='\n'+line;
   if(body.length+block.length+footer.length+150>MAX){partial=true;continue;}
   body+=block;itemPrinted=true;
  }
  if(itemPrinted)printed++;
 }
 if(!printed)return null;
 if(partial)body+='\n\nExibição parcial. Peça o preço de um item pelo nome ou consulte a equipe para as demais opções.';
 return body+'\n\n'+footer;
}
