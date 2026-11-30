import {createServer,type IncomingHttpHeaders} from 'node:http';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import type {Order} from '../src/orders/model';
import type {OrderPayment} from '../src/orderPayments/model';

export const fiscalAt='2026-11-30T12:00:00.000Z';
export const fiscalJurisdiction={documentKind:'nfce',stateCode:'SP',municipalityIbgeCode:'3509205'} as const;
export type FiscalFixtureCall={path:string;method:string;headers:IncomingHttpHeaders;body:Record<string,unknown>};
type FixtureReply={status:number;body?:unknown;raw?:string;correlation?:string;disconnect?:boolean;location?:string};
export function capabilityReply(c:FiscalFixtureCall):FixtureReply{
 return {status:200,body:{contract_version:'1.0.0',readiness:'HOMOLOGATION_READY',capability_version:'fixture-1',
  capabilities:['nfe','nfce','issue','query','reconcile'],correlation_id:c.headers['x-correlation-id']}};
}
export function preparedReply(c:FiscalFixtureCall,status:'transmitting'|'authorized'='authorized'):FixtureReply{
 return {status:c.path==='/v1/issuances'?202:200,body:{document_id:c.body.document_id,status,replay:false,recovery_required:status!=='authorized',result_reference:status==='authorized'?'synthetic-protocol-reference':null,
 ...(c.path==='/v1/issuances'?{rejection_reason:null,rejection_message:null}:{query_status:status==='authorized'?'authorized':null})}};
}
export async function nfcoreFixture(handler:(call:FiscalFixtureCall)=>FixtureReply|Promise<FixtureReply>=c=>c.path==='/v1/capabilities/query'?capabilityReply(c):preparedReply(c)){
 const calls:FiscalFixtureCall[]=[];
 const server=createServer(async(req,res)=>{
  try{
   const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
   const call={path:req.url??'',method:req.method??'',headers:req.headers,body:JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string,unknown>};
   calls.push(call);
   const reply=await handler(call);
   if(reply.disconnect){res.destroy();return;}
   res.statusCode=reply.status;
   res.setHeader('content-type','application/json');
   res.setHeader('x-correlation-id',reply.correlation??String(call.headers['x-correlation-id']??''));
   if(reply.location)res.setHeader('location',reply.location);
   res.end(reply.raw??JSON.stringify(reply.body));
  }catch{res.destroy();}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {origin:'http://127.0.0.1:'+(server.address() as AddressInfo).port,calls,
  close:()=>new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();})};
}
export function fiscalFood(tenantId='tenant-fixture',unitId='main',id='food-order-fixture'):{order:Order;payment:OrderPayment}{
 const order:Order={id,tenantId,unitId,orderNumber:1,version:2,customerId:'customer-fixture',status:'CONFIRMED',currency:'BRL',catalogVersion:1,businessProfileVersion:1,
  operationMode:'NATIVE_OPERATIONS',lines:[{catalogItemId:'item-fixture',kind:'ITEM',name:'Produto fixture',quantity:2,unitPriceMinor:2500,totalMinor:5000}],
  fulfillment:{kind:'PICKUP'},subtotalMinor:5000,discountMinor:0,deliveryFeeMinor:0,totalMinor:5000,paymentState:'CONFIRMED',
  productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED',createdBy:'fixture',createdAt:fiscalAt,updatedAt:fiscalAt,
  customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:'fixture',totalMinor:5000,at:fiscalAt,verifiedBy:'fixture'}};
 const payment:OrderPayment={id:'pay-'+id,tenantId,unitId,orderId:id,customerId:order.customerId,version:3,method:'PIX',status:'CONFIRMED',amountMinor:5000,currency:'BRL',
  provider:'ASAAS',providerPaymentId:'psp-fixture',merchantBindingHash:'a'.repeat(64),idempotencyKey:'fixture-key',fingerprint:'b'.repeat(64),createdAt:fiscalAt,
  updatedAt:fiscalAt,createdBy:'fixture',confirmedAt:fiscalAt,verificationSource:'PSP_GET'};
 return {order,payment};
}
