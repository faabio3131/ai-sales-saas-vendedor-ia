import {afterEach,describe,expect,it,vi} from 'vitest';
import {parseActivityRows,parseActivityMessages,readActivity,readActivityMessages} from '../src/ui/activityWorkspace';
const tenant='tenant-a',customer={id:'customer-a',tenantId:tenant,name:'Cliente sintético'};
const conversation={id:'conversation-a',tenantId:tenant,customerId:customer.id,status:'OPEN',channel:'WHATSAPP',handlingMode:'HANDOFF',lastMessageAt:'2026-11-29T10:00:00Z'};
const message={id:'message-a',tenantId:tenant,conversationId:conversation.id,customerId:customer.id,direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',occurredAt:'2026-11-29T10:00:00Z',text:'Olá'};
describe('commercial activity read-only workspace',()=>{
 afterEach(()=>vi.unstubAllGlobals());
 it('maps existing contracts and strips internal references from the display projection',()=>{
  expect(parseActivityRows('conversations',[{...conversation,externalConversationId:'private'}],[customer],tenant)).toEqual([{id:conversation.id,customerId:customer.id,customerName:customer.name,status:'Aberto',date:conversation.lastMessageAt,summary:'WhatsApp · Transferência para humano'}]);
  expect(parseActivityRows('followups',[{id:'f',tenantId:tenant,customerId:customer.id,status:'SCHEDULED',reason:'Retornar',scheduledAt:conversation.lastMessageAt,idempotencyKey:'private'}],[customer],tenant)[0]).toMatchObject({status:'Agendado',summary:'Retornar'});
  expect(parseActivityRows('recovery',[{id:'r',tenantId:tenant,customerId:customer.id,status:'ACTION_PREPARED',reason:'LOST_OPPORTUNITY',strategy:'Verificar interesse',detectedAt:conversation.lastMessageAt}],[customer],tenant)[0]).toMatchObject({status:'Ação preparada',summary:'Oportunidade perdida — Verificar interesse'});
  expect(parseActivityMessages([{...message,externalMessageId:'private',mediaRef:'private'}],tenant,conversation)).toEqual([{id:message.id,occurredAt:message.occurredAt,direction:'INBOUND',sender:'Cliente',type:'Texto',text:'Olá'}]);
 });
 it('blocks entire mixed-tenant collections and messages from another conversation or customer',()=>{
  expect(()=>parseActivityRows('conversations',[conversation,{...conversation,id:'b',tenantId:'foreign'}],[customer],tenant)).toThrow('CRM_SCOPE_INVALID');
  expect(()=>parseActivityRows('conversations',[conversation],[{...customer,tenantId:'foreign'}],tenant)).toThrow('CRM_SCOPE_INVALID');
  for(const changes of [{tenantId:'foreign'},{conversationId:'foreign'},{customerId:'foreign'}])expect(()=>parseActivityMessages([{...message,...changes}],tenant,conversation)).toThrow('CRM_SCOPE_INVALID');
  expect(()=>parseActivityMessages([message,message],tenant,conversation)).toThrow('CRM_RESPONSE_INVALID');
 });
 it('fails closed for malformed status, direction, date and payload',()=>{
  expect(()=>parseActivityRows('conversations',[{...conversation,status:'unknown'}],[customer],tenant)).toThrow();
  expect(()=>parseActivityRows('conversations',[{...conversation,lastMessageAt:'not-a-date'}],[customer],tenant)).toThrow();
  expect(()=>parseActivityMessages([{...message,direction:'unknown'}],tenant,conversation)).toThrow();
  expect(()=>parseActivityMessages([{...message,text:{html:'bad'}}],tenant,conversation)).toThrow();
  expect(parseActivityRows('conversations',[],[customer],tenant)).toEqual([]);
 });
 it('only uses authenticated GET endpoints, and never treats denial as an empty result',async()=>{
  const fetcher=vi.fn(async(url:string)=>({status:200,ok:true,json:async()=>({ok:true,data:url==='/api/customers'?[customer]:url.endsWith('/messages')?[message]:url==='/api/conversations'?[conversation]:[]})}));
  vi.stubGlobal('fetch',fetcher);const signal=new AbortController().signal;
  await readActivity('conversations',tenant,signal);await readActivity('followups',tenant,signal);await readActivity('recovery',tenant,signal);await readActivityMessages(tenant,conversation,signal);
  expect(fetcher.mock.calls.map(x=>x[0])).toEqual(['/api/conversations','/api/customers','/api/followups','/api/customers','/api/recovery','/api/customers','/api/conversations/conversation-a/messages']);
  for(const call of fetcher.mock.calls as unknown as [string,RequestInit][]){
   expect(call[1]).toEqual({method:'GET',credentials:'same-origin',signal,headers:{'x-tenant-id':tenant}});
  }
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({status:403,ok:false}));
  await expect(readActivity('recovery',tenant,signal)).rejects.toThrow('CRM_AUTH_DENIED');
 });
});
