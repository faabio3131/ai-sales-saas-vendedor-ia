import {afterEach,describe,expect,it,vi} from 'vitest';
import {changeActivityHandling,createActivityFollowup,detectActivityRecovery,followupSchedule,parseActivityRows,parseActivityMessages,prepareActivityRecovery,readActivity,readActivityConversation,readActivityMedia,readActivityMessages,sendActivityMessage,updateActivityFollowup} from '../src/ui/activityWorkspace';
const tenant='tenant-a',customer={id:'customer-a',tenantId:tenant,name:'Cliente sintético'};
const conversation={id:'conversation-a',tenantId:tenant,customerId:customer.id,status:'OPEN',channel:'WHATSAPP',handlingMode:'HANDOFF',lastMessageAt:'2026-11-29T10:00:00Z',updatedAt:'2026-11-29T10:00:00Z'};
const message={id:'message-a',tenantId:tenant,conversationId:conversation.id,customerId:customer.id,direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',occurredAt:'2026-11-29T10:00:00Z',text:'Olá'};
const view=()=>parseActivityRows('conversations',[conversation],[customer],tenant)[0];
const response=(data:unknown)=>({status:200,ok:true,json:async()=>({ok:true,data})});
const signal=()=>new AbortController().signal;
describe('commercial activity operational workspace',()=>{
 afterEach(()=>vi.unstubAllGlobals());
 it('projects labels and revisions without exposing provider or idempotency references',()=>{
  expect(parseActivityRows('conversations',[{...conversation,externalConversationId:'private'}],[customer],tenant)).toEqual([{id:conversation.id,customerId:customer.id,customerName:customer.name,status:'Aberto',rawStatus:'OPEN',handlingMode:'HANDOFF',updatedAt:conversation.updatedAt,date:conversation.lastMessageAt,summary:'WhatsApp · Transferência para humano'}]);
  expect(parseActivityRows('followups',[{id:'f',tenantId:tenant,customerId:customer.id,status:'SCHEDULED',reason:'Retornar',scheduledAt:conversation.lastMessageAt,updatedAt:conversation.updatedAt,idempotencyKey:'private'}],[customer],tenant)[0]).toMatchObject({status:'Agendado',summary:'Retornar'});
  expect(parseActivityRows('recovery',[{id:'r',tenantId:tenant,customerId:customer.id,status:'ACTION_PREPARED',reason:'LOST_OPPORTUNITY',strategy:'Verificar interesse',detectedAt:conversation.lastMessageAt,updatedAt:conversation.updatedAt}],[customer],tenant)[0]).toMatchObject({status:'Ação preparada',summary:'Oportunidade perdida — Verificar interesse'});
  expect(parseActivityMessages([{...message,type:'IMAGE',externalMessageId:'private',mediaRef:'private'}],tenant,conversation)).toEqual([{id:message.id,occurredAt:message.occurredAt,direction:'INBOUND',sender:'Cliente',type:'Imagem',text:'Olá',hasMedia:true}]);
 });
 it('blocks entire mixed-tenant collections and wrong conversation/customer message bindings',()=>{
  expect(()=>parseActivityRows('conversations',[conversation,{...conversation,id:'b',tenantId:'foreign'}],[customer],tenant)).toThrow('CRM_SCOPE_INVALID');
  expect(()=>parseActivityRows('conversations',[conversation],[{...customer,tenantId:'foreign'}],tenant)).toThrow('CRM_SCOPE_INVALID');
  for(const changes of [{tenantId:'foreign'},{conversationId:'foreign'},{customerId:'foreign'}])expect(()=>parseActivityMessages([{...message,...changes}],tenant,conversation)).toThrow('CRM_SCOPE_INVALID');
  expect(()=>parseActivityMessages([message,message],tenant,conversation)).toThrow('CRM_RESPONSE_INVALID');
 });
 it('fails closed for unknown status, missing revision, invalid dates and payloads',()=>{
  for(const changes of [{status:'unknown'},{lastMessageAt:'not-a-date'},{updatedAt:undefined},{handlingMode:'UNKNOWN'}])expect(()=>parseActivityRows('conversations',[{...conversation,...changes}],[customer],tenant)).toThrow();
  for(const changes of [{direction:'unknown'},{text:{html:'bad'}},{mediaRef:{url:'bad'}}])expect(()=>parseActivityMessages([{...message,...changes}],tenant,conversation)).toThrow();
  expect(parseActivityRows('conversations',[],[],tenant)).toEqual([]);
 });
 it('requests bounded server pages and page-local customer names with an opaque cursor',async()=>{
  const fetcher=vi.fn(async(url:string)=>response(url.includes('/messages?')?{items:[message],nextCursor:null}:{items:[conversation],customers:[customer],nextCursor:'next+/='}));
  vi.stubGlobal('fetch',fetcher);const requestSignal=signal();
  expect((await readActivity('conversations',tenant,requestSignal)).nextCursor).toBe('next+/=');
  await readActivity('conversations',tenant,requestSignal,'next+/=');await readActivityMessages(tenant,conversation,requestSignal,'older+/=');
  expect(fetcher.mock.calls.map(x=>x[0])).toEqual(['/api/conversations?limit=25','/api/conversations?limit=25&cursor=next%2B%2F%3D','/api/conversations/conversation-a/messages?limit=25&cursor=older%2B%2F%3D']);
  for(const call of fetcher.mock.calls as unknown as [string,RequestInit][]){
   expect(call[1]).toEqual({method:'GET',credentials:'same-origin',signal:requestSignal,headers:{'x-tenant-id':tenant}});
  }
 });
 it('rejects unbounded/malformed pages and never treats denial as an empty collection',async()=>{
  for(const data of [[conversation],{items:[conversation],customers:[customer]},{items:[conversation],customers:[customer],nextCursor:42},{items:Array.from({length:26},(_,i)=>({...conversation,id:String(i)})),customers:[customer],nextCursor:null}]){
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response(data)));await expect(readActivity('conversations',tenant,signal())).rejects.toThrow('CRM_RESPONSE_INVALID');
  }
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({status:403,ok:false}));
  await expect(readActivity('recovery',tenant,signal())).rejects.toThrow('CRM_AUTH_DENIED');
 });
 it('reads the selected conversation with identity verification',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response({...conversation,handlingMode:'HUMAN'})));
  expect((await readActivityConversation(tenant,view(),signal())).handlingMode).toBe('HUMAN');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response({...conversation,customerId:'foreign'})));
  await expect(readActivityConversation(tenant,view(),signal())).rejects.toThrow('CRM_SCOPE_INVALID');
 });
 it('submits revision-guarded handoff and human send with a caller-owned idempotency key',async()=>{
  const fetcher=vi.fn(async(url:string)=>response(url.endsWith('/handling')?{...conversation,handlingMode:'HUMAN'}:{status:'SENT',duplicate:true,message:{...message,direction:'OUTBOUND',senderType:'HUMAN',text:'Resposta humana'},conversation}));
  vi.stubGlobal('fetch',fetcher);const requestSignal=signal();
  await changeActivityHandling(tenant,view(),'HUMAN',requestSignal);
  await sendActivityMessage(tenant,view(),'Resposta humana','same-key',requestSignal);
  const calls=fetcher.mock.calls as unknown as [string,RequestInit][];
  expect(JSON.parse(String(calls[0][1].body))).toEqual({handlingMode:'HUMAN',expectedUpdatedAt:conversation.updatedAt});
  expect(JSON.parse(String(calls[1][1].body))).toEqual({text:'Resposta humana',idempotencyKey:'same-key',expectedUpdatedAt:conversation.updatedAt});
  expect(calls.every(([,init])=>init.method==='POST'&&init.credentials==='same-origin')).toBe(true);
 });
 it('does not accept a sent receipt from another message/customer or a false success',async()=>{
  for(const data of [{status:'PENDING',duplicate:false,message,conversation},{status:'SENT',duplicate:false,message:{...message,customerId:'foreign'},conversation},{status:'SENT',duplicate:false,message:{...message,direction:'OUTBOUND',senderType:'AI'},conversation}]){
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response(data)));
   await expect(sendActivityMessage(tenant,view(),'Olá','key',signal())).rejects.toThrow();
  }
 });
 it('creates a contextual followup and records/cancels a result without passing internal keys',async()=>{
  const followup={id:'f',tenantId:tenant,customerId:customer.id,conversationId:conversation.id,status:'SCHEDULED',reason:'Retornar',scheduledAt:conversation.lastMessageAt,updatedAt:conversation.updatedAt};
  const fetcher=vi.fn(async()=>response(followup));vi.stubGlobal('fetch',fetcher);
  await createActivityFollowup(tenant,view(),{reason:'Retornar',scheduledAt:'2026-12-01T14:00-03:00',idempotencyKey:'new-key'},signal());
  const row=parseActivityRows('followups',[followup],[customer],tenant)[0];
  await updateActivityFollowup(tenant,row,'execute','RETRY',signal());await updateActivityFollowup(tenant,row,'cancel','RETRY',signal());
  const calls=fetcher.mock.calls as unknown as [string,RequestInit][];
  expect(JSON.parse(String(calls[0][1].body))).toEqual({customerId:customer.id,conversationId:conversation.id,reason:'Retornar',scheduledAt:'2026-12-01T17:00:00.000Z',idempotencyKey:'new-key'});
  expect(JSON.parse(String(calls[1][1].body))).toEqual({expectedUpdatedAt:conversation.updatedAt,outcome:'RETRY'});
  expect(JSON.parse(String(calls[2][1].body))).toEqual({expectedUpdatedAt:conversation.updatedAt});
  for(const invalid of ['2026-12-01','2026-12-01T14:00','2026-02-30T12:00Z','abc'])expect(()=>followupSchedule(invalid)).toThrow('CRM_DATE_INVALID');
 });
 it('keeps recovery preparation distinct from execution and validates candidate binding',async()=>{
  const candidate={id:'r',tenantId:tenant,customerId:customer.id,status:'OPEN',reason:'LOST_OPPORTUNITY',strategy:'Retomar',detectedAt:conversation.lastMessageAt,updatedAt:conversation.updatedAt};
  const row=parseActivityRows('recovery',[candidate],[customer],tenant)[0];
  const action={id:'action',tenantId:tenant,customerId:customer.id,candidateId:'r',requiresHumanApproval:true,status:'APPROVAL_REQUIRED'};
  const fetcher=vi.fn(async(url:string)=>response(url.endsWith('/detect')?[candidate]:action));vi.stubGlobal('fetch',fetcher);
  expect(await detectActivityRecovery(tenant,signal())).toBe(1);
  expect(await prepareActivityRecovery(tenant,row,signal())).toContain('aprovação humana');
  expect((fetcher.mock.calls as unknown as [string,RequestInit][]).map(c=>c[0])).toEqual(['/api/recovery/detect','/api/recovery/r/actions']);
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response({...action,candidateId:'other'})));
  await expect(prepareActivityRecovery(tenant,row,signal())).rejects.toThrow('CRM_SCOPE_INVALID');
 });
 it('loads only scoped controlled media and rejects active types, raw URLs and filenames with paths',async()=>{
  const media={tenantId:tenant,conversationId:conversation.id,messageId:message.id,contentType:'image/png',contentBase64:'aGVsbG8=',fileName:'foto.png'};
  const fetcher=vi.fn().mockResolvedValue(response(media));vi.stubGlobal('fetch',fetcher);
  const result=await readActivityMedia(tenant,conversation.id,message.id,signal());expect(new TextDecoder().decode(result.bytes)).toBe('hello');
  expect(fetcher.mock.calls[0][0]).toBe('/api/conversations/conversation-a/messages/message-a/media');
  for(const changes of [{tenantId:'other'},{conversationId:'other'},{messageId:'other'},{contentType:'image/svg+xml'},{contentType:'text/html'},{contentBase64:'https://untrusted.invalid/a'},{fileName:'../a.png'}]){
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response({...media,...changes})));
   await expect(readActivityMedia(tenant,conversation.id,message.id,signal())).rejects.toThrow();
  }
 });
});
