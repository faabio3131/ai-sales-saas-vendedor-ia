import {describe,it,expect} from 'vitest';
import {verifyEvolutionOrderEvidence,evolutionCustomerPhone} from '../src/orders/evolutionEvidence';
import {attendanceIds,attendanceHash} from '../src/channels/evolutionAttendance';
import type {Order} from '../src/orders/model';
const s={tenantId:'tenant-a',unitId:'main'},phone='5511999999999',owner='5511888888888',epoch='01234567-89ab-4def-8abc-0123456789ab';
const at='2026-11-29T16:00:01.000Z',now=Date.parse(at)+1000;
const event={externalMessageId:'fixture-proof',sender:phone,text:'CONFIRMO PEDIDO order_abc123 TOTAL 2590 CENTAVOS',occurredAt:at};
const ids=attendanceIds(s,event);
const before:Order={...s,id:'order_abc123',orderNumber:1,version:1,customerId:ids.customerId,status:'DRAFT',currency:'BRL',catalogVersion:1,businessProfileVersion:1,operationMode:'NATIVE_OPERATIONS',lines:[],fulfillment:{kind:'PICKUP'},subtotalMinor:2590,discountMinor:0,deliveryFeeMinor:0,totalMinor:2590,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED',createdAt:'2026-11-29T16:00:00.000Z',updatedAt:'2026-11-29T16:00:00.000Z',createdBy:'owner'};
const next:Order={...before,status:'CONFIRMED',version:2,customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:'conversation:'+ids.conversationId+':'+ids.messageId,totalMinor:2590,at,verifiedBy:'owner'}};
const customer={id:ids.customerId,tenantId:s.tenantId,status:'ACTIVE',phone,externalIdentities:[{source:'evolution',value:'main:'+phone}]};
const conversation={id:ids.conversationId,tenantId:s.tenantId,customerId:ids.customerId,channel:'WHATSAPP',externalConversationId:ids.conversationId};
const message={id:ids.messageId,tenantId:s.tenantId,customerId:ids.customerId,conversationId:ids.conversationId,externalMessageId:ids.id,direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',text:event.text,occurredAt:at};
const receipt={...s,...ids,...event,receivedAt:at,provider:'EVOLUTION',state:'RECEIVED',sessionEpoch:epoch};
const binding={...s,instanceName:ids.instanceName,status:'CONNECTED',ownerPhone:owner,leaseUntil:0,sessionEpoch:epoch};
const claim={...s,instanceName:ids.instanceName,ownerPhone:owner};
const verify=(overrides:Partial<{before:Order;next:Order;customer:typeof customer;conversation:typeof conversation;message:typeof message;receipt:Record<string,unknown>|undefined;binding:Record<string,unknown>;claim:Record<string,unknown>;meta:Record<string,unknown>}>={})=>verifyEvolutionOrderEvidence(overrides.before??before,overrides.next??next,overrides.customer??customer,overrides.conversation??conversation,overrides.message??message,Object.hasOwn(overrides,'receipt')?overrides.receipt:receipt,overrides.binding??binding,overrides.claim??claim,overrides.meta,now);
describe('Evolution authenticated food order evidence',()=>{
 it('accepts only the exact persisted message, scope and verified session',()=>{expect(()=>verify()).not.toThrow();expect(evolutionCustomerPhone(before,customer)).toBe(phone);});
 it('rejects generic API messages, wrong unit, old session, wrong amount and stale draft',()=>{
  for(const change of [{receipt:undefined},{receipt:{...receipt,unitId:'foreign'}},{receipt:{...receipt,provider:'META'}},{binding:{...binding,sessionEpoch:'11234567-89ab-4def-8abc-0123456789ab'}},{message:{...message,text:'sim'}},{next:{...next,totalMinor:1}},{before:{...before,updatedAt:'2026-11-29T16:00:02.000Z'}},{meta:{status:'ACTIVE'}},{claim:{...claim,ownerPhone:phone}},{binding:{...binding,reconciliationRequired:true}}])expect(()=>verify(change)).toThrow();
  expect(()=>evolutionCustomerPhone({...before,unitId:'foreign'},customer)).toThrow();
 });
});
