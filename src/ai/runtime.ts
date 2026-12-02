import { AICapability, AIProviderInterface, AIRouterInterface } from './contracts';
import { GeminiAdapter } from './geminiAdapter';
import { createGeminiHttpTransportFromEnv } from './geminiHttpTransport';
import { CognitiveServiceAdapter, cognitiveSettingsFromEnv } from './cognitiveServiceAdapter';
import { FirestoreCognitiveMeteringSink } from './cognitiveFinops';
import type { CognitiveMeteringSink } from './cognitiveFinops';
import { ResilientAIRouter } from './resilientRouter';
import {createOpenAIFallbackFromEnv} from './openaiAdapter';
import {FirestoreCognitiveQuota,type CognitiveQuotaPort} from './quota';
import {loadAIPriceSnapshots} from './priceSnapshots';

export const GEMINI_RUNTIME_CAPABILITIES: readonly AICapability[] = [
  'FAST_CHAT',
  'LEAD_CLASSIFICATION',
  'DATA_EXTRACTION',
  'GENERAL_REASONING',
];

/** Dedicated operational smoke: never route to a fallback and call it Gemini. */
export function createGeminiSmokeRouter(env:NodeJS.ProcessEnv=process.env,quota:CognitiveQuotaPort=new FirestoreCognitiveQuota()):AIRouterInterface {
  const transport=createGeminiHttpTransportFromEnv(env);
  return new ResilientAIRouter(transport?[new GeminiAdapter(transport,GEMINI_RUNTIME_CAPABILITIES)]:[],{timeoutMs:15000,quota,priceSnapshots:loadAIPriceSnapshots(env)});
}

/** Gemini primary, opt-in OpenAI text fallback, then deterministic S2S baseline. Preserve the explicit COGNITIVE_FIRST test mode. */
export function createRuntimeAIRouter(
  env:NodeJS.ProcessEnv=process.env,
  meter?:CognitiveMeteringSink,
  quota:CognitiveQuotaPort=new FirestoreCognitiveQuota(),
):AIRouterInterface {
  const providers:AIProviderInterface[]=[];
  const cognitive=cognitiveSettingsFromEnv(env);
  const cognitiveAdapter=cognitive?new CognitiveServiceAdapter(cognitive):null;
  const geminiTransport=createGeminiHttpTransportFromEnv(env);
  const geminiAdapter=geminiTransport?new GeminiAdapter(geminiTransport,GEMINI_RUNTIME_CAPABILITIES):null;
  // Preserve an already-connected Gemini provider by default. The read-only
  // Python baseline is a safe fallback until a model-backed route is approved.
  if (env.COGNITIVE_ROUTE_PRIORITY==='COGNITIVE_FIRST' && cognitiveAdapter) providers.push(cognitiveAdapter);
  if (geminiAdapter) providers.push(geminiAdapter);
  const openai=createOpenAIFallbackFromEnv(env);
  if(openai)providers.push(openai);
  if (cognitiveAdapter && !providers.includes(cognitiveAdapter)) providers.push(cognitiveAdapter);
  return new ResilientAIRouter(providers,{
    quota,priceSnapshots:loadAIPriceSnapshots(env),
    meter:meter??(env.COGNITIVE_METERING_ENABLED==='true'?new FirestoreCognitiveMeteringSink():undefined),
  });
}
