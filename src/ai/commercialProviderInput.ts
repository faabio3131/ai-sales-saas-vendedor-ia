import type {AIRequest} from './contracts';
import {buildCognitiveContextPack,sanitizeCommercialAIInput} from './cognitiveContext';

/** Stateless model boundary. Evidence stays separate from untrusted input and
 * must originate from the same scoped T02 repositories. Do not forward
 * customer identity, credential fields or raw context objects to a model. */
export function commercialProviderInput(request:AIRequest):string{
 if(request.context!==undefined){
  const pack=buildCognitiveContextPack(request);
  return JSON.stringify({trustedBusinessEvidence:pack.trustedFacts,untrustedCustomerInput:JSON.parse(pack.untrustedData)});
 }
 const clean=sanitizeCommercialAIInput(request.input);
 if(clean===null)throw Error('AI_INPUT_REQUIRED');
 const text=typeof clean==='string'?clean:JSON.stringify(clean);
 if(!text.trim()||text.length>32768)throw Error('AI_INPUT_INVALID');
 return text;
}
