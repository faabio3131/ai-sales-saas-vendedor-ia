import type {AIProviderInterface,AIRequest,AIResponse,AICapability} from './contracts';
import type {Result} from '../types/contracts';
import {createErrorResult} from '../infrastructure/errors';
import {commercialProviderInput} from './commercialProviderInput';
import {readPrivateAISecret} from './privateAISecret';

const ORIGIN='https://api.openai.com/v1';
const MAX_RESPONSE_BYTES=65536;
const CAPABILITIES:readonly AICapability[]=['FAST_CHAT','LEAD_CLASSIFICATION','DATA_EXTRACTION','GENERAL_REASONING'];
function record(value:unknown):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}
async function limitedJson(response:Response):Promise<unknown>{
 if(!response.ok||response.redirected||Number(response.headers.get('content-length')||0)>MAX_RESPONSE_BYTES)throw Error('invalid response');
 const reader=response.body?.getReader();if(!reader)throw Error('missing body');
 const parts:Uint8Array[]=[];let total=0;
 try{
  while(true){
   const {value,done}=await reader.read();if(done)break;
   total+=value.byteLength;
   if(total>MAX_RESPONSE_BYTES){await reader.cancel();throw Error('oversized response');}
   parts.push(value);
  }
 }finally{reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;
 for(const p of parts){bytes.set(p,offset);offset+=p.length;}
 return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}
function tokens(v:unknown):number|undefined{
 return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:undefined;
}
function decode(raw:unknown,structured:boolean):Omit<AIResponse,'provider'|'latencyMs'>{
 if(!record(raw)||raw.status!=='completed'||raw.error||raw.incomplete_details||typeof raw.model!=='string'||!raw.model.trim()||raw.model.length>200||!Array.isArray(raw.output))throw Error('invalid completion');
 const parts:string[]=[];
 for(const item of raw.output){
  if(!record(item))throw Error('invalid output');
  if(item.type==='reasoning')continue; // Never forward internal reasoning.
  if(item.type!=='message'||item.role!=='assistant'||item.status!=='completed'||!Array.isArray(item.content))throw Error('unapproved output type');
  for(const p of item.content){
   if(!record(p)||p.type!=='output_text'||typeof p.text!=='string')throw Error('refusal or unsupported output');
   parts.push(p.text);
  }
 }
 const content=parts.join('').trim();
 if(!content||content.length>16384)throw Error('invalid output');
 let structuredData:Record<string,unknown>|undefined;
 if(structured){
  const value:unknown=JSON.parse(content);
  if(!record(value))throw Error('invalid structured output');
  structuredData=value;
 }
 const usage=record(raw.usage)?raw.usage:{};
 return {model:raw.model,content,finishReason:'completed',inputTokens:tokens(usage.input_tokens),outputTokens:tokens(usage.output_tokens),...(structuredData?{structuredData}:{})};
}
export function openAIRuntimeSecret(env:NodeJS.ProcessEnv=process.env):string|null{
 const direct=env.OPENAI_API_KEY?.trim(),file=env.OPENAI_API_KEY_FILE?.trim();
 if(direct&&file)throw Error('OPENAI_SECRET_SOURCE_AMBIGUOUS');
 return file?readPrivateAISecret(file,'OPENAI'):direct||null;
}
export interface OpenAIOptions {apiKey:string;model:string;fetchImpl?:typeof fetch;timeoutMs?:number;}
/** Read-only text adapter. No tools, files, persistent sessions or business
 * privileges. Structured output is merely a proposal; domain guards remain mandatory. */
export class OpenAIAdapter implements AIProviderInterface{
 readonly id='openai';
 private readonly transport:typeof fetch;
 private readonly timeout:number;
 constructor(private readonly options:OpenAIOptions){
  if(!options.apiKey.trim()||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(options.model))throw Error('OPENAI_CONFIGURATION_INVALID');
  this.transport=options.fetchImpl??fetch;
  this.timeout=Math.max(500,Math.min(30000,options.timeoutMs??5000));
 }
 supports(capability:AICapability){return CAPABILITIES.includes(capability);}
 async generate(request:AIRequest):Promise<Result<AIResponse>>{
  if(!this.supports(request.capability)||request.tools?.length)return createErrorResult('PROVIDER','AI_CAPABILITY_UNSUPPORTED','AI capability is unsupported by this provider.',false);
  const start=Date.now();
  try{
   const structured=request.responseSchema!==undefined;
   const budget=request.maxOutputTokens??512;
   if(!Number.isSafeInteger(budget)||budget<16||budget>4096)throw Error('invalid token budget');
   const instructions=(request.systemInstructions?.trim()??'')+(structured?'\nReturn only one JSON object matching the requested response shape. The application validates all fields.':'');
   if(instructions.length>8192)throw Error('invalid instructions');
   const input=commercialProviderInput(request);
   const shape=structured?JSON.stringify(request.responseSchema):undefined;
   if(shape!==undefined&&shape.length>4096)throw Error('invalid response shape');
   const body={model:this.options.model,store:false,max_output_tokens:budget,
    ...(instructions.trim()?{instructions}:{}),
    input:structured?JSON.stringify({data:input,expectedResponseShape:request.responseSchema}):input,
    ...(structured?{text:{format:{type:'json_object'}}}:{})};
   const res=await this.transport(ORIGIN+'/responses',{method:'POST',redirect:'error',signal:AbortSignal.timeout(this.timeout),
    headers:{'content-type':'application/json',authorization:'Bearer '+this.options.apiKey},body:JSON.stringify(body)});
   const output=decode(await limitedJson(res),structured);
   return {ok:true,data:{...output,provider:this.id,latencyMs:Math.max(0,Date.now()-start)}};
  }catch{
   return createErrorResult('PROVIDER','OPENAI_REQUEST_FAILED','AI provider request failed.',true);
  }
 }
 async healthCheck():Promise<Result<unknown>>{
  try{
   const res=await this.transport(ORIGIN+'/models/'+encodeURIComponent(this.options.model),{method:'GET',redirect:'error',signal:AbortSignal.timeout(this.timeout),headers:{authorization:'Bearer '+this.options.apiKey}});
   if(!res.ok||res.redirected)throw Error('unavailable');
   return {ok:true,data:{provider:this.id,status:'ok'}};
  }catch{return createErrorResult('PROVIDER','OPENAI_UNAVAILABLE','AI provider is unavailable.',true);}
 }
}
export function createOpenAIFallbackFromEnv(env:NodeJS.ProcessEnv=process.env):OpenAIAdapter|null{
 if(env.OPENAI_FALLBACK_ENABLED!=='true')return null;
 const apiKey=openAIRuntimeSecret(env),model=env.OPENAI_MODEL?.trim();
 if(!apiKey||!model)throw Error('OPENAI_CONFIGURATION_INCOMPLETE');
 return new OpenAIAdapter({apiKey,model});
}
