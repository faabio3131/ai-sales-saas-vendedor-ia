import {describe,it,expect} from 'vitest';
import {machineDraftAllowed,machineConfirmAllowed} from '../src/governance/service';
import {coreConfirmationCommand} from '../src/channels/evolutionAttendance';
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
 it('requires a separate explicit confirmation allowlist and exact command',()=>{
  const id='order_'+'a'.repeat(64),text='CONFIRMO PEDIDO '+id+' TOTAL 2590 CENTAVOS';
  expect(coreConfirmationCommand(text)).toEqual({orderId:id,totalMinor:2590});
  expect(coreConfirmationCommand(text.toLowerCase())).toEqual({orderId:id,totalMinor:2590});
  for(const t of ['sim',text+' pix',text.replace('2590','0'),text.replace('2590','25.90'),text.replace(id,'order_x')])expect(coreConfirmationCommand(t)).toBeNull();
  expect(machineConfirmAllowed(policy,s,2590)).toBe(false);
  const allowed:AutonomyPolicy={...policy,allowedTools:['ORDER_CONFIRM']};
  expect(machineConfirmAllowed(allowed,s,2590)).toBe(true);
  expect(machineDraftAllowed(allowed,s,2590)).toBe(false);
  for(const p of [undefined,{...allowed,tenantId:'foreign'},{...allowed,mode:'COPILOT' as const},{...allowed,maxOrderMinor:1}])expect(machineConfirmAllowed(p,s,2590)).toBe(false);
 });
 it('is disabled by default and rejects unverified service identity, never constructs a human role',async()=>{
  expect(await EvolutionCoreDraftAuthority.fromWorkerEnvironment({})).toBeNull();
  await expect(EvolutionCoreDraftAuthority.fromWorkerEnvironment({EVOLUTION_CORE_AUTONOMY_ENABLED:'true',NODE_ENV:'production'})).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  if(process.env.T10_FIRESTORE_EMULATOR!=='true')expect(()=>EvolutionCoreDraftAuthority.forEmulator({})).toThrow();
 });
});
