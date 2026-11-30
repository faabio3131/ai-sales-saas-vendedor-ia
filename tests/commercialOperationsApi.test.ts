import {afterEach,describe,expect,it,vi} from 'vitest';
import {amountInput,catalogFields,catalogRecord,changeCommercialExpansion,commercialDate,createCommercialQuote,expansionRecord,moneyText,quoteDetails,quoteRecord,quoteRequest,readCommercialChoices,readCommercialExpansions,readCommercialQuotes,saveCommercialCatalog,suggestCommercialExpansion,updateCommercialQuote,type CommercialChoices} from '../src/ui/commercialOperationsApi';
const tenant='a',at='2026-11-30T12:00:00.000Z';
const catalog={id:'p1',tenantId:tenant,type:'PRODUCT' as const,name:'Produto',active:true,priceMinor:1234,currency:'BRL' as const,description:'Descrição',externalRef:'externo/sku',createdAt:at,updatedAt:at};
const service={...catalog,id:'s1',type:'SERVICE' as const,name:'Serviço',priceMinor:2000};
const customer={id:'c1',tenantId:tenant,name:'Cliente',status:'ACTIVE' as const};
const choices:CommercialChoices={catalog:[catalog,service],customers:[customer],opportunities:[]};
const quote={id:'q1',tenantId:tenant,unitId:'unit-a',version:1,customerId:'c1',status:'DRAFT' as const,currency:'BRL' as const,subtotalMinor:4468,discountMinor:468,totalMinor:4000,createdAt:at,updatedAt:at};
const items=[{id:'item1',tenantId:tenant,unitId:'unit-a',quoteId:'q1',itemType:'PRODUCT' as const,productId:'p1',descriptionSnapshot:'Produto',quantity:2,unitPriceMinor:1234,totalMinor:2468},{id:'item2',tenantId:tenant,unitId:'unit-a',quoteId:'q1',itemType:'SERVICE' as const,serviceId:'s1',descriptionSnapshot:'Serviço',quantity:1,unitPriceMinor:2000,totalMinor:2000}];
const expansion={id:'e1',tenantId:tenant,customerId:'c1',type:'UPSELL' as const,catalogItemId:'p1',catalogItemName:'Produto',suggestedAmountMinor:1234,currency:'BRL' as const,reason:'Interesse confirmado',policyReasonCode:'ASSIST',requiresHumanApproval:true,status:'APPROVAL_REQUIRED' as const,createdAt:at,updatedAt:at};
const signal=()=>new AbortController().signal;
const ok=(data:unknown)=>({ok:true,status:200,json:async()=>({ok:true,data})});
describe('commercial operations browser boundary',()=>{
 afterEach(()=>vi.unstubAllGlobals());
 it('preserves exact BRL cents including the safe-integer boundary',()=>{
  expect(amountInput(0)).toBe('0,00');expect(amountInput(1234)).toBe('12,34');
  expect(moneyText(Number.MAX_SAFE_INTEGER)).toMatch(/90\.071\.992\.547\.409,91/);
  expect(()=>moneyText(1.5)).toThrow('CRM_RESPONSE_INVALID');
 });
 it('validates catalog price and scope while accepting existing external reference text',()=>{
  expect(catalogRecord(catalog,tenant)).toEqual(catalog);
  for(const patch of [{tenantId:'other'},{currency:'USD'},{active:'yes'},{priceMinor:1.1},{updatedAt:'bad'}])expect(()=>catalogRecord({...catalog,...patch},tenant)).toThrow();
  expect(catalogFields({type:'PRODUCT',name:'Produto',description:'',active:true,price:'',externalRef:''},catalog)).toEqual({expectedUpdatedAt:at,description:null,priceMinor:null,externalRef:null});
  expect(catalogFields({type:'PRODUCT',name:'Produto',description:'Descrição',active:true,price:'12,34',externalRef:'externo/sku'},catalog)).toEqual({expectedUpdatedAt:at});
 });
 it('loads choices in parallel with minimal directory and validates all tenant bindings',async()=>{
  const fetcher=vi.fn(async(url:string)=>ok(url==='/api/catalog'?[catalog]:url.includes('/customers')?[customer]:[]));vi.stubGlobal('fetch',fetcher);
  expect(await readCommercialChoices(tenant,signal())).toEqual({catalog:[catalog],customers:[customer],opportunities:[]});
  expect(fetcher.mock.calls.map(c=>c[0])).toEqual(['/api/catalog','/api/customers?view=directory','/api/leads/opportunities/list']);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>ok(url==='/api/catalog'?[catalog]:url.includes('/customers')?[{...customer,tenantId:'foreign'}]:[])));
  await expect(readCommercialChoices(tenant,signal())).rejects.toThrow('CRM_SCOPE_INVALID');
 });
 it('sends catalog creates with caller-owned idempotency and updates with an exact revision',async()=>{
  const fetcher=vi.fn().mockResolvedValue(ok(catalog));vi.stubGlobal('fetch',fetcher);
  await saveCommercialCatalog(tenant,{type:'PRODUCT',name:'Produto',idempotencyKey:'same-request'},signal());
  await saveCommercialCatalog(tenant,{name:'Produto',expectedUpdatedAt:at},signal(),'p1');
  expect(fetcher.mock.calls.map(c=>[c[0],c[1].method,JSON.parse(c[1].body)])).toEqual([['/api/catalog','POST',{type:'PRODUCT',name:'Produto',idempotencyKey:'same-request'}],['/api/catalog/p1','PATCH',{name:'Produto',expectedUpdatedAt:at}]]);
 });
 it('builds quote requests from catalog identities and quantities without client-owned prices/totals',()=>{
  const request=quoteRequest({customerId:'c1',opportunityId:'',items:[{catalogItemId:'p1',quantity:'2'},{catalogItemId:'s1',quantity:'1'}],discount:'4,68',validUntil:'2026-12-01T14:00-03:00'},'unit-a',choices,'same-request');
  expect(request).toEqual({unitId:'unit-a',customerId:'c1',items:[{catalogItemId:'p1',quantity:2},{catalogItemId:'s1',quantity:1}],discountMinor:468,validUntil:'2026-12-01T17:00:00.000Z',idempotencyKey:'same-request'});
  const draft={customerId:'c1',opportunityId:'',items:[{catalogItemId:'p1',quantity:'1'}],discount:'0',validUntil:''};
  for(const changed of [{...draft,customerId:'other'},{...draft,items:[{catalogItemId:'p1',quantity:'1.5'}]},{...draft,items:[{catalogItemId:'absent',quantity:'1'}]},{...draft,discount:'99'}])expect(()=>quoteRequest(changed,'unit-a',choices,'same-request')).toThrow();
  for(const bad of ['2026-02-30T12:00Z','2026-12-01T14:00','2026-12-01T25:00Z'])expect(()=>commercialDate(bad)).toThrow('CRM_DATE_INVALID');
 });
 it('rejects monetary inconsistencies, wrong units and mixed quote items instead of showing false totals',()=>{
  expect(quoteDetails({quote,items},tenant,'unit-a')).toEqual({quote,items});
  for(const changed of [{...quote,totalMinor:5000},{...quote,unitId:'other'},{...quote,version:undefined},{...quote,currency:'USD'}])expect(()=>quoteRecord(changed,tenant,'unit-a')).toThrow();
  for(const changed of [{...items[0],unitId:'other'},{...items[0],quoteId:'other'},{...items[0],quantity:3},{...items[0],tenantId:'other'},{...items[0],itemType:'SERVICE'}])expect(()=>quoteDetails({quote,items:[changed,items[1]]},tenant,'unit-a')).toThrow();
  expect(()=>quoteDetails({quote,items:[items[0]]},tenant,'unit-a')).toThrow('CRM_RESPONSE_INVALID');
 });
 it('validates quote creation receipts independent of stored item ordering',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(ok({quote,items:[...items].reverse()})));
  const request={unitId:'unit-a',customerId:'c1',items:[{catalogItemId:'p1',quantity:2},{catalogItemId:'s1',quantity:1}],discountMinor:468,idempotencyKey:'same-request'};
  expect((await createCommercialQuote(tenant,request,signal())).quote.id).toBe('q1');
  await expect(createCommercialQuote(tenant,{...request,customerId:'other'},signal())).rejects.toThrow('CRM_SCOPE_INVALID');
 });
 it('uses bounded unit-scoped quote pages and exact expectedVersion for transitions',async()=>{
  const fetcher=vi.fn(async(url:string)=>ok(url.includes('?')?{items:[quote],nextCursor:null}:{...quote,status:'SENT',version:2}));vi.stubGlobal('fetch',fetcher);
  expect((await readCommercialQuotes(tenant,'unit-a',signal(),'opaque+/=')).items).toHaveLength(1);
  await updateCommercialQuote(tenant,quote,'send',signal());
  const calls=fetcher.mock.calls as unknown as [string,RequestInit][];
  expect(calls[0][0]).toBe('/api/quotes?unitId=unit-a&limit=25&cursor=opaque%2B%2F%3D');
  expect(JSON.parse(String(calls[1][1].body))).toEqual({expectedVersion:1});
  await expect(updateCommercialQuote(tenant,{...quote,unitId:undefined,version:undefined},'accept',signal())).rejects.toThrow('CRM_REVISION_REQUIRED');
 });
 it('keeps legacy quotes readable without inferring a unit and rejects unit mismatches on current lists',()=>{
  const legacyQuote={...quote,unitId:undefined,version:undefined},legacyItems=items.map(i=>({...i,unitId:undefined}));
  expect(quoteDetails({quote:legacyQuote,items:legacyItems},tenant).quote.unitId).toBeUndefined();
  expect(()=>quoteDetails({quote:legacyQuote,items:legacyItems},tenant,'main')).toThrow('CRM_SCOPE_INVALID');
 });
 it('loads scoped offers and payments without interpreting pending payment as confirmed receipt',async()=>{
  const payment={id:'pay1',tenantId:tenant,customerId:'c1',status:'PENDING',amountMinor:5000,currency:'BRL',method:'PIX',createdAt:at};
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>ok(url.includes('payments')?[payment]:[expansion])));
  const data=await readCommercialExpansions(tenant,signal());expect(data.payments[0].status).toBe('PENDING');expect(data.expansions[0].status).toBe('APPROVAL_REQUIRED');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>ok(url.includes('payments')?[{...payment,tenantId:'other'}]:[expansion])));
  await expect(readCommercialExpansions(tenant,signal())).rejects.toThrow('CRM_SCOPE_INVALID');
 });
 it('sends governed expansion identities and revisions and validates the attribution receipt',async()=>{
  const fetcher=vi.fn(async(url:string)=>ok(url.endsWith('/attribute')?{...expansion,status:'ATTRIBUTED',attributedPaymentId:'pay1',attributedRevenueMinor:5000,attributedAt:at}:url.endsWith('/approve')?{...expansion,status:'APPROVED'}:expansion));vi.stubGlobal('fetch',fetcher);
  await suggestCommercialExpansion(tenant,{customerId:'c1',type:'UPSELL',catalogItemId:'p1',reason:'Interesse confirmado',idempotencyKey:'same-request'},signal());
  await changeCommercialExpansion(tenant,expansion,'approve',signal());
  expect((await changeCommercialExpansion(tenant,{...expansion,status:'APPROVED'},'attribute',signal(),'pay1')).attributedRevenueMinor).toBe(5000);
  const calls=fetcher.mock.calls as unknown as [string,RequestInit][];
  expect(calls.map(c=>c[0])).toEqual(['/api/revenue-expansion','/api/revenue-expansion/e1/approve','/api/revenue-expansion/e1/attribute']);
  expect(JSON.parse(String(calls[2][1].body))).toEqual({expectedUpdatedAt:at,paymentId:'pay1'});
  expect(()=>expansionRecord({...expansion,status:'ATTRIBUTED'},tenant)).toThrow();
  await expect(changeCommercialExpansion(tenant,expansion,'attribute',signal(),'other')).rejects.toThrow('CRM_SCOPE_INVALID');
 });
});
