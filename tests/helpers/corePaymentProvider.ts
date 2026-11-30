import {vi} from 'vitest';
import type {PaymentProviderInterface} from '../../src/payments/contracts';
import type {ProviderPaymentRequest,ProviderPaymentResult} from '../../src/payments/model';

/** No network, actual credentials or usable Pix payload. Simulates the adapter
 * contract independently of any particular merchant's live capabilities. */
export function fixturePaymentProvider(tenantId:string, id='ASAAS', recipientId='fixture-recipient'){
 let last:ProviderPaymentRequest|undefined;
 const state:{issued:ProviderPaymentResult['status'];checked:ProviderPaymentResult['status'];code:string;url:string}={
  issued:'PENDING',checked:'PENDING',code:'000201010212FIXTUREONLY',url:'https://payment.example.test/fixture'
 };
 const result=(input:ProviderPaymentRequest,status:ProviderPaymentResult['status']):ProviderPaymentResult=>({
  provider:id,providerPaymentId:'fixture_psp_'+input.referenceId,status,amountMinor:input.amountMinor,
  referenceId:input.tenantId+':'+input.referenceId,pixCode:state.code,pixQrCodeBase64:'Zml4dHVyZQ==',paymentUrl:state.url,
  expiresAt:new Date(Date.now()+600000).toISOString(),
 });
 const create=async(input:ProviderPaymentRequest)=>{last=input;return result(input,state.issued);};
 const provider={
  id,tenantId,recipientId,supportedMethods:['PIX','PAYMENT_LINK','CHECKOUT'] as const,
  preflightPix:vi.fn(async(_input:ProviderPaymentRequest)=>{}),
  createPix:vi.fn(create),createPaymentLink:vi.fn(create),createCheckout:vi.fn(create),
  getPaymentStatus:vi.fn(async(_id:string)=>{if(!last)throw Error('fixture request missing');return result(last,state.checked);}),
  cancelPayment:vi.fn(async(_id:string)=>{throw Error('not supported');}),
  refundPayment:vi.fn(async(_id:string)=>{throw Error('not supported');}),
  validateWebhook:vi.fn(async()=>false),
  normalizeWebhook:vi.fn(async()=>{throw Error('not supported');}),
 } satisfies PaymentProviderInterface&{tenantId:string;recipientId:string};
 return {provider,state,last:()=>last,creates:()=>provider.createPix.mock.calls.length+provider.createCheckout.mock.calls.length+provider.createPaymentLink.mock.calls.length};
}
