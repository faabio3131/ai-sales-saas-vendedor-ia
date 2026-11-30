import {describe,it,expect} from 'vitest';
import {NFCoreBridge} from '../src/fiscal/nfcoreBridge';
import {foodSource} from '../src/fiscal/nfcoreSource';
import {buildSalesPreparation,parseSalesPreparationReceipt,SALES_PREPARATION_CONTRACT,type SaleCommercialFacts,type ReviewedSaleFacts} from '../src/fiscal/nfcoreSaleContract';
import {fiscalFood,nfcoreFixture,fiscalAt} from './nfcoreBridgeSupport';
import schema from './fixtures/nfcore-v1/sales-preparation.schema.json';

const {order,payment}=fiscalFood(),source=foodSource(order,payment);
const facts:SaleCommercialFacts={method:'PIX',lines:order.lines.map(l=>({sourceItemId:l.catalogItemId,quantity:l.quantity,unitPriceMinor:l.unitPriceMinor,totalMinor:l.totalMinor})),discountMinor:0,freightMinor:0};
const review:ReviewedSaleFacts={sourceSnapshotId:source.id,sourceFingerprint:source.sourceFingerprint,documentKind:'nfce',stateCode:'SP',municipalityIbgeCode:'3509205',policySha256:'c'.repeat(64),issuedAt:fiscalAt,recipient:null,
 lineMappings:facts.lines.map(l=>({sourceItemId:l.sourceItemId,fiscalProductId:'fiscal-product',discountMinor:0,freightMinor:0}))};
const receiptBody=(body:Record<string,unknown>)=>({contract_version:SALES_PREPARATION_CONTRACT,source:body.source,document_kind:body.document_kind,document_id:'native-sale-'+'d'.repeat(40),status:'ready_to_transmit',replay:false,environment:'homologation',transmitted:false});
describe('NFCore versioned source-bound sales preparation',()=>{
 it('constructs the exact pinned extension, preserving integer minor amounts and explicit mappings',()=>{
  const request=buildSalesPreparation(source,facts,review);
  expect(Object.keys(request).sort()).toEqual([...schema.$defs.request.required].sort());
  expect(schema['x-http']).toMatchObject({path:'/v1/sales/preparations',capability:'fiscal.sale.prepare',environment:'homologation'});
  expect(request).toMatchObject({contract_version:'nfcore.sales-preparation/v1',source:{tenant_id:source.tenantId,unit_id:source.unitId,snapshot_id:source.id,fingerprint:source.sourceFingerprint,amount_minor:5000,currency:'BRL'},
   document_kind:'nfce',recipient:null,payments:[{method:'pix',amount:'50.00'}],change_amount:'0.00',items:[{product_id:'fiscal-product',quantity:'2',unit_price:'25.00',discount:'0.00',freight:'0.00',other:'0.00'}]});
 });
 it('requires line allocation to conserve actual discount and delivery fee',()=>{
  const adjusted={...source,amountMinor:4900};
  const adjustedFacts={...facts,discountMinor:300,freightMinor:200};
  const allocated={...review,lineMappings:[{...review.lineMappings[0],discountMinor:300,freightMinor:200}]};
  expect(buildSalesPreparation(adjusted,adjustedFacts,allocated).items[0]).toMatchObject({discount:'3.00',freight:'2.00'});
  expect(()=>buildSalesPreparation(adjusted,adjustedFacts,review)).toThrow();
 });
 it('blocks manual, unverified, unsupported, zero, stale and altered facts',()=>{
  for(const method of ['CASH','PIX_MANUAL','PAYMENT_LINK',undefined])expect(()=>buildSalesPreparation(source,{...facts,method},review)).toThrow();
  expect(()=>buildSalesPreparation({...source,settlement:'OPERATOR_RECORDED'},facts,review)).toThrow();
  expect(()=>buildSalesPreparation({...source,domain:'SERVICE_BOOKING'},facts,review)).toThrow();
  expect(()=>buildSalesPreparation({...source,amountMinor:0},facts,review)).toThrow();
  expect(()=>buildSalesPreparation(source,{...facts,lines:[{...facts.lines[0],quantity:3}]},review)).toThrow();
  for(const invalid of [{...review,sourceFingerprint:'e'.repeat(64)},{...review,sourceSnapshotId:'e'.repeat(64)},{...review,documentKind:'nfse'},{...review,documentKind:'nfe'},{...review,stateCode:'RJ'},{...review,issuedAt:'2099-01-01T00:00:00.000Z'},{...review,policySha256:'bad'},
   {...review,lineMappings:[{...review.lineMappings[0],sourceItemId:'foreign'}]},{...review,lineMappings:[]},{...review,extra:true}])
   expect(()=>buildSalesPreparation(source,facts,invalid)).toThrow();
 });
 it('requires complete explicit NF-e recipient, never infers it from CRM',()=>{
  const recipient={document:'12345678000195',name:'Synthetic',street:'Rua Sintetica',number:'1',district:'Centro',municipality_name:'Cajamar',municipality_ibge_code:'3509205',state:'SP',postal_code:'07750000',ie_indicator:9 as const,final_consumer:true};
  expect(buildSalesPreparation(source,facts,{...review,documentKind:'nfe',recipient}).recipient).toEqual(recipient);
  expect(()=>buildSalesPreparation(source,facts,{...review,documentKind:'nfe',recipient:{...recipient,postal_code:'bad'}})).toThrow();
 });
 it('verifies the exact preparation receipt and denies false issuance or scope mismatches',()=>{
  const request=buildSalesPreparation(source,facts,review),body=receiptBody(request as unknown as Record<string,unknown>);
  expect(parseSalesPreparationReceipt(body,request,'corr')).toMatchObject({preparedDocumentId:body.document_id,transmitted:false,status:'ready_to_transmit',source:request.source});
  for(const change of [{source:{...request.source,tenant_id:'foreign'}},{source:{...request.source,amount_minor:1}},{source:{...request.source,fingerprint:'e'.repeat(64)}},{document_kind:'nfe'},{environment:'production'},{transmitted:true},{document_id:'bad'},{status:'draft'},{unexpected:1}])
   expect(()=>parseSalesPreparationReceipt({...body,...change},request,'corr')).toThrow();
 });
 it('uses HTTP with exact scoped identity and stable idempotency, while keeping real issue/reconcile blocked',async()=>{
  const request=buildSalesPreparation(source,facts,review);
  const fixture=await nfcoreFixture(c=>({status:200,body:receiptBody(c.body)}));
  try{
   const opts={origin:fixture.origin,scope:source,credentialId:'fixture-sales',secret:'s'.repeat(40)};
   await expect(new NFCoreBridge(opts).prepareSale(source,request,'same-key')).rejects.toMatchObject({code:'NFCORE_SALES_PREPARATION_DISABLED'});
   const bridge=new NFCoreBridge({...opts,salesPreparationEnabled:true});
   const result=await bridge.prepareSale(source,request,'same-key');
   expect(result.transmitted).toBe(false);
   expect(fixture.calls).toHaveLength(1);
   expect(fixture.calls[0]).toMatchObject({path:'/v1/sales/preparations',method:'POST',body:request});
   expect(fixture.calls[0].headers).toMatchObject({'x-fm-tenant-id':source.tenantId,'x-fm-unit-id':source.unitId,'x-fm-environment':'homologation','idempotency-key':'same-key','x-fm-host-namespace':'fm.vendedor-ia'});
   await expect(bridge.prepareSale(source,{...request,source:{...request.source,unit_id:'other'}},'same-key')).rejects.toMatchObject({code:'NFCORE_SALE_REVIEW_BINDING_INVALID'});
   await expect(bridge.prepared(source,{documentKind:'nfce',stateCode:'SP'},result.preparedDocumentId,'issue','issue')).rejects.toMatchObject({code:'NFCORE_MUTATION_DISABLED'});
   expect(fixture.calls).toHaveLength(1);
  }finally{await fixture.close();}
 });
});
