import {readPrivateAISecret} from './privateAISecret';

/** Single credential source; legacy Evolution mount remains supported. */
export function geminiRuntimeSecret(env:NodeJS.ProcessEnv=process.env):string|null {
 const direct=env.GEMINI_API_KEY?.trim();
 const files=[env.GEMINI_API_KEY_FILE?.trim(),env.EVOLUTION_GEMINI_SECRET_FILE?.trim()].filter(Boolean) as string[];
 if(files.length>1||(direct&&files.length))throw Error('GEMINI_SECRET_SOURCE_AMBIGUOUS');
 return files.length?readPrivateAISecret(files[0],'GEMINI'):direct||null;
}
