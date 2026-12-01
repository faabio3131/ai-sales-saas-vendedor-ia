import {readPrivateControlFile} from '../infrastructure/privateControlFile';
import type {AIPriceSnapshot} from './cognitiveFinops';
/** Private deployment projection of approved FM pricing. No default prices,
 * no external lookup, no customer-controlled input, no inference of settlement. */
export function loadAIPriceSnapshots(env:NodeJS.ProcessEnv):readonly AIPriceSnapshot[]{
 const path=env.COGNITIVE_PRICE_SNAPSHOTS_FILE?.trim();if(!path)return [];
 const invalid=():never=>{throw Error('COGNITIVE_PRICE_SNAPSHOTS_INVALID');};
 let parsed:unknown;try{parsed=JSON.parse(readPrivateControlFile(path,2,65536,invalid));}catch{return invalid();}
 if(!Array.isArray(parsed)||parsed.length>100)throw Error('COGNITIVE_PRICE_SNAPSHOTS_INVALID');
 const seen=new Set<string>(),ids=new Set<string>(),result:AIPriceSnapshot[]=[];
 for(const raw of parsed){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).sort().join(',')!=='currency,inputMicroUsdPerMillionTokens,model,outputMicroUsdPerMillionTokens,priceSnapshotId,provider')throw Error('COGNITIVE_PRICE_SNAPSHOTS_INVALID');
  const p=raw as AIPriceSnapshot,key=JSON.stringify([p.provider,p.model]);
  if(!['gemini','openai'].includes(p.provider)||typeof p.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(p.model)||typeof p.priceSnapshotId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p.priceSnapshotId)||p.currency!=='USD'||!Number.isSafeInteger(p.inputMicroUsdPerMillionTokens)||p.inputMicroUsdPerMillionTokens<0||!Number.isSafeInteger(p.outputMicroUsdPerMillionTokens)||p.outputMicroUsdPerMillionTokens<0||seen.has(key)||ids.has(p.priceSnapshotId))throw Error('COGNITIVE_PRICE_SNAPSHOTS_INVALID');
  seen.add(key);ids.add(p.priceSnapshotId);result.push(Object.freeze({...p}));
 }
 return Object.freeze(result);
}
