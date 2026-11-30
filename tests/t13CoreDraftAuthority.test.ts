import {describe,it,expect} from 'vitest';
import {machineDraftAllowed} from '../src/governance/service';
import {EvolutionCoreDraftAuthority} from '../src/governance/evolutionCoreDraft';
import type {AutonomyPolicy} from '../src/governance/model';
const s={tenantId:'tenant-a',unitId:'main'};
const policy:AutonomyPolicy={...s,version:1,mode:'AUTONOMOUS_GOVERNED',allowedTools:['ORDER_DRAFT'],maxOrderMinor:10000,maxPaymentMinor:0,updatedBy:'owner',updatedAt:'2026-11-29T00:00:00Z'};
describe('private core authority policy',()=>{
 it('only permits a valid scoped policy and bounded positive draft amount',()=>{
  expect(machineDraftAllowed(policy,s,10000)).toBe(true);
  for(const p of [undefined,{...policy,tenantId:'foreign'},{...policy,unitId:'foreign'},{...policy,version:0},{...policy,mode:'ASSIST' as const},{...policy,mode:'COPILOT' as const},{...policy,allowedTools:[]},{...policy,maxOrderMinor:0},{...policy,maxOrderMinor:100000001}])expect(machineDraftAllowed(p,s,1)).toBe(false);
  for(const amount of [0,-1,1.5,10001,NaN])expect(machineDraftAllowed(policy,s,amount)).toBe(false);
 });
 it('is disabled by default and rejects unverified service identity, never constructs a human role',async()=>{
  expect(await EvolutionCoreDraftAuthority.fromWorkerEnvironment({})).toBeNull();
  await expect(EvolutionCoreDraftAuthority.fromWorkerEnvironment({EVOLUTION_CORE_AUTONOMY_ENABLED:'true',NODE_ENV:'production'})).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  if(process.env.T10_FIRESTORE_EMULATOR!=='true')expect(()=>EvolutionCoreDraftAuthority.forEmulator({})).toThrow();
 });
});
