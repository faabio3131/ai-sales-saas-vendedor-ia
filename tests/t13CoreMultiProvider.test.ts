import type {CognitiveQuotaPort} from '../src/ai/quota';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,writeFileSync,chmodSync,rmSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AIRequest} from '../src/ai/contracts';
import {OpenAIAdapter,createOpenAIFallbackFromEnv,openAIRuntimeSecret} from '../src/ai/openaiAdapter';
import {createRuntimeAIRouter,createGeminiSmokeRouter} from '../src/ai/runtime';
import {GeminiHttpTransport} from '../src/ai/geminiHttpTransport';
import {commercialProviderInput} from '../src/ai/commercialProviderInput';
const SECRET='synthetic-openai-fixture-only-123456789';
const MODEL='openai-fixture';
const req:AIRequest={tenantId:'tenant-a',capability:'FAST_CHAT',systemInstructions:'Classifique somente a pergunta.',input:{question:'Qual horário?',phone:'5511999999999',apiKey:'do-not-transmit'},responseSchema:{factId:'string',confidence:'number'},maxOutputTokens:512};
const quota:CognitiveQuotaPort={
 reserve:async request=>({id:'fixture',tenantId:request.tenantId,metric:'aiActions',operationId:'fixture',amount:1,state:'RESERVED',periodKey:'2026-12',createdAt:'2026-12-01T00:00:00.000Z',subscriptionId:'fixture',limit:10,capability:request.capability}),
 begin:async()=>{},record:async()=>{},finish:async()=>{},
};
const content=JSON.stringify({factId:'hours',confidence:0.97});
const good=()=>({model:MODEL,status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:content}]}],usage:{input_tokens:5,output_tokens:7}});
const reply=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
const env={GEMINI_API_KEY:'fixture-gemini',GEMINI_MODEL:'gemini-fixture',OPENAI_FALLBACK_ENABLED:'true',OPENAI_API_KEY:SECRET,OPENAI_MODEL:MODEL};
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
describe('T13.7 multi-provider cognitive runtime',()=>{
 it('uses the fixed stateless Responses endpoint and returns only validated structured output',async()=>{
  const transport=vi.fn(async (_:RequestInfo|URL,init?:RequestInit)=>{expect(init?.signal).toBeInstanceOf(AbortSignal);return reply(good());});
  const adapter=new OpenAIAdapter({apiKey:SECRET,model:MODEL,fetchImpl:transport});
  const result=await adapter.generate(req);
  expect(result).toMatchObject({ok:true,data:{provider:'openai',model:MODEL,structuredData:{factId:'hours',confidence:0.97},finishReason:'completed',inputTokens:5,outputTokens:7}});
  const [url,init]=transport.mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/responses');expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer '+SECRET);
  const body=JSON.parse(String(init?.body));
  expect(body).toMatchObject({store:false,model:MODEL,max_output_tokens:512,text:{format:{type:'json_object'}}});
  expect(body).not.toHaveProperty('tools');expect(body).not.toHaveProperty('previous_response_id');
  expect(String(init?.body)).not.toContain('5511999999999');expect(String(init?.body)).not.toContain('do-not-transmit');expect(String(init?.body)).not.toContain(SECRET);
  expect(await adapter.healthCheck()).toMatchObject({ok:true,data:{provider:'openai'}});
  expect(transport.mock.calls[1][0]).toBe('https://api.openai.com/v1/models/'+MODEL);
 });
 it('rejects incomplete, refusal, tool calls, non-object JSON, malformed and oversized responses without leaking details',async()=>{
  const output=(p:unknown)=>[{type:'message',role:'assistant',status:'completed',content:[p]}];
  for(const raw of [{...good(),status:'incomplete'},{...good(),output:output({type:'refusal',refusal:SECRET})},{...good(),output:[{type:'function_call',name:'charge'}]},{...good(),output:output({type:'output_text',text:'[]'})},{...good(),output:output({type:'output_text',text:'not-json'})},{...good(),output:output({type:'output_text',text:'a'.repeat(70000)})},{...good(),model:''}]){
   const adapter=new OpenAIAdapter({apiKey:SECRET,model:MODEL,fetchImpl:async()=>reply(raw)});
   const result=await adapter.generate(req);expect(result).toMatchObject({ok:false,error:{code:'OPENAI_REQUEST_FAILED'}});expect(JSON.stringify(result)).not.toContain(SECRET);
  }
  const transport=vi.fn(async()=>reply({error:SECRET},429));const adapter=new OpenAIAdapter({apiKey:SECRET,model:MODEL,fetchImpl:transport});
  expect((await adapter.generate(req)).ok).toBe(false);expect((await adapter.healthCheck()).ok).toBe(false);
  transport.mockClear();expect((await adapter.generate({...req,capability:'VISION'})).ok).toBe(false);expect((await adapter.generate({...req,tools:[{name:'refund'}]})).ok).toBe(false);expect(transport).not.toHaveBeenCalled();
 });
 it('preserves Gemini priority and falls back on incomplete structured or failed primary, without relabeling the provider',async()=>{
  for(const status of ['completed','incomplete','failed']){
   const fetcher=vi.fn(async (url:RequestInfo|URL)=>{
    if(String(url).startsWith('https://generativelanguage.googleapis.com/'))return status==='failed'?reply({},503):reply({model:'gemini-fixture',status,output_text:content});
    return reply(good());
   });
   vi.stubGlobal('fetch',fetcher);
   const router=createRuntimeAIRouter(env,undefined,quota);expect(await router.resolveProvider('FAST_CHAT')).toMatchObject({ok:true,data:'gemini'});
   const r=await router.execute(req);
   expect(r).toMatchObject({ok:true,data:{provider:status==='completed'?'gemini':'openai',structuredData:{factId:'hours'}}});
   expect(fetcher).toHaveBeenCalledTimes(status==='completed'?1:2);
   if(status!=='completed')expect(fetcher.mock.calls[1][0]).toBe('https://api.openai.com/v1/responses');
  }
 });
 it('requires opt-in and private, unambiguous credentials; dedicated Gemini smoke never falls back',async()=>{
  expect(createOpenAIFallbackFromEnv({...env,OPENAI_FALLBACK_ENABLED:'false'})).toBeNull();
  expect(()=>createOpenAIFallbackFromEnv({OPENAI_FALLBACK_ENABLED:'true'})).toThrow('OPENAI_CONFIGURATION_INCOMPLETE');
  const dir=mkdtempSync(join(tmpdir(),'openai-fixture-'));
  try{
   const file=join(dir,'key'),link=join(dir,'link');writeFileSync(file,SECRET,{mode:0o600});symlinkSync(file,link);
   expect(openAIRuntimeSecret({OPENAI_API_KEY_FILE:file})).toBe(SECRET);
   expect(()=>openAIRuntimeSecret({OPENAI_API_KEY:SECRET,OPENAI_API_KEY_FILE:file})).toThrow('OPENAI_SECRET_SOURCE_AMBIGUOUS');
   expect(()=>openAIRuntimeSecret({OPENAI_API_KEY_FILE:link})).toThrow('OPENAI_SECRET_FILE_INVALID');
   chmodSync(file,0o644);expect(()=>openAIRuntimeSecret({OPENAI_API_KEY_FILE:file})).toThrow('OPENAI_SECRET_FILE_INVALID');
  }finally{rmSync(dir,{recursive:true,force:true});}
  const fetcher=vi.fn(async()=>reply({},503));vi.stubGlobal('fetch',fetcher);
  expect((await createGeminiSmokeRouter(env,quota).execute(req)).ok).toBe(false);expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await createRuntimeAIRouter({...env,OPENAI_FALLBACK_ENABLED:'false'},undefined,quota).execute(req)).ok).toBe(false);expect(fetcher).toHaveBeenCalledTimes(2);
 });
 it('transmits scoped T02 evidence to both providers but rejects foreign or fake evidence before network',async()=>{
  const input:AIRequest={...req,context:{unitId:'main',evidence:[{id:'business:hours',tenantId:'tenant-a',unitId:'main',trusted:true,origin:'OWNER_APPROVED',body:'Aberto das 8h às 18h.'}]}};
  const decoded=JSON.parse(commercialProviderInput(input));
  expect(decoded.trustedBusinessEvidence).toContain('Aberto das 8h às 18h.');
  expect(decoded.untrustedCustomerInput.phone).toBe('[REDACTED]');
  const transport=vi.fn(async (_:RequestInfo|URL,init?:RequestInit)=>{
   expect(String(init?.body)).toContain('Aberto das 8h às 18h.');expect(String(init?.body)).not.toContain('5511999999999');
   return reply({model:'gemini-fixture',status:'completed',output_text:content});
  });
  const gemini=new GeminiHttpTransport({apiKey:'fixture',model:'gemini-fixture',fetchImpl:transport});
  await expect(gemini.generate(input)).resolves.toMatchObject({structuredData:{factId:'hours'}});
  const openTransport=vi.fn(async (_:RequestInfo|URL,init?:RequestInit)=>{expect(String(init?.body)).toContain('Aberto das 8h às 18h.');return reply(good());});
  const openai=new OpenAIAdapter({apiKey:SECRET,model:MODEL,fetchImpl:openTransport});
  expect((await openai.generate(input)).ok).toBe(true);
  for(const patch of [{tenantId:'foreign'},{unitId:'foreign'},{trusted:false}]){
   const evidence={...((input.context as {evidence:Record<string,unknown>[]}).evidence[0]),...patch};
   const foreign={...input,context:{unitId:'main',evidence:[evidence]}};
   await expect(gemini.generate(foreign)).rejects.toThrow();
   expect((await openai.generate(foreign)).ok).toBe(false);
  }
  expect(transport).toHaveBeenCalledTimes(1);expect(openTransport).toHaveBeenCalledTimes(1);
 });
});
