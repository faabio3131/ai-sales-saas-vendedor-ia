import {describe,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {workspacePageInput,pageAfter,finishPage} from '../src/conversations/workspacePage';
import {validateConversationMedia,type ConversationMediaAsset} from '../src/conversations/workspaceMedia';
import {InMemoryFollowUpRepository} from '../src/followups/repository';
import {FollowUpService} from '../src/followups/service';
import {ChannelService} from '../src/channels/service';
import type {ChannelInterface} from '../src/channels/contracts';

describe('Central workspace bounded contracts',()=>{
 it('cannot authorize a legacy WhatsApp adapter by adding a unit to the message DTO',async()=>{
  vi.stubEnv('NODE_ENV','production');vi.stubEnv('ATENDEVENDE_PILOT_LIVE_ENABLED','true');vi.stubEnv('ATENDEVENDE_PILOT_GO_LIVE_APPROVED','true');vi.stubEnv('ATENDEVENDE_PILOT_ALLOWED_UNITS',JSON.stringify({'tenant-a':{main:['WHATSAPP_OUTBOUND']}}));
  try{
   const sendMessage=vi.fn(async()=>({ok:true,data:{channel:'WHATSAPP' as const,externalMessageId:'fake',acceptedAt:new Date().toISOString()}}));
   const adapter:ChannelInterface={id:'WHATSAPP',sendMessage,validateWebhook:async()=>({ok:true,data:true}),normalizeInbound:async()=>({ok:true,data:[]})};
   const result=await new ChannelService([adapter]).send({tenantId:'tenant-a',unitId:'main',channel:'WHATSAPP',recipient:'5511999999999',type:'TEXT',text:'Hello',idempotencyKey:'request-01'});
   expect(result.error?.code).toBe('CHANNEL_SCOPE_UNVERIFIED');expect(sendMessage).not.toHaveBeenCalled();
  }finally{vi.unstubAllEnvs();}
 });
 it('validates page limits and binds tie-breaking cursors to tenant, feed and conversation',()=>{
  for(const query of [{limit:'0'},{limit:'51'},{limit:['25']},{cursor:'x'},{limit:'25',cursor:['x']}])expect(()=>workspacePageInput(query)).toThrow();
  expect(workspacePageInput({})).toBeUndefined();
  const scope=['t-a','messages','c-a'],at='2026-01-01T00:00:00.000Z';
  const page=finishPage(scope,[{id:'a'},{id:'b'}],{limit:1},()=>at);
  expect(page.items).toEqual([{id:'a'}]);expect(pageAfter(scope,page.nextCursor!)).toEqual({value:at,id:'a'});
  for(const other of [['t-b','messages','c-a'],['t-a','messages','c-b'],['t-a','conversations']])expect(()=>pageAfter(other,page.nextCursor!)).toThrow();
  expect(()=>pageAfter(scope,'data:text/html')).toThrow();
 });
 it('rejects active media, wrong bytes, corrupt hashes, noncanonical encodings and unsafe file names',()=>{
  const data=Buffer.from('%PDF-1.4\nsynthetic private attachment'),asset:ConversationMediaAsset={schemaVersion:1,id:'x',tenantId:'a',conversationId:'c',messageId:'m',mediaRef:'opaque',contentType:'application/pdf',fileName:'document.pdf',contentBase64:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')};
  expect(validateConversationMedia(asset)).toMatchObject({tenantId:'a',fileName:'document.pdf'});
  for(const altered of [{contentType:'text/html'},{contentType:'image/png'},{sha256:'0'.repeat(64)},{contentBase64:asset.contentBase64+' '},{fileName:'../other.pdf'},{contentBase64:'A'.repeat(800001)}])expect(()=>validateConversationMedia({...asset,...altered})).toThrow();
 });
 it('atomically deduplicates scheduling and permits only one competing final result',async()=>{
  const repository=new InMemoryFollowUpRepository(),service=new FollowUpService(repository),ctx={tenantId:'tenant-a',userId:'owner-a',requestId:'test'};
  const input={customerId:'customer-a',reason:'Contato solicitado',scheduledAt:'2026-11-30T10:00:00Z',idempotencyKey:'followup-same-key'};
  const rows=await Promise.all(Array.from({length:12},()=>service.create(ctx,input)));
  expect(new Set(rows.map(x=>x.id)).size).toBe(1);expect(await repository.listByTenant(ctx.tenantId)).toHaveLength(1);
  await expect(service.create(ctx,{...input,reason:'Outro contato'})).rejects.toMatchObject({code:'FOLLOWUP_IDEMPOTENCY_CONFLICT'});
  const current=rows[0],outcomes=await Promise.allSettled([
   service.execute(ctx,current.id,{idempotencyKey:input.idempotencyKey,expectedUpdatedAt:current.updatedAt,outcome:'COMPLETED'}),
   service.cancel(ctx,current.id,current.updatedAt),
  ]);
  expect(outcomes.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const final=await service.get(ctx,current.id);expect(['COMPLETED','CANCELLED']).toContain(final.status);
  await expect(service.execute(ctx,current.id,{idempotencyKey:input.idempotencyKey,expectedUpdatedAt:final.updatedAt,outcome:'bad' as never})).rejects.toMatchObject({code:'FOLLOWUP_OUTCOME_INVALID'});
  await expect(service.get({...ctx,tenantId:'tenant-b'},current.id)).rejects.toMatchObject({code:'FOLLOWUP_NOT_FOUND'});
 });
});
