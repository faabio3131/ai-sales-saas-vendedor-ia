import {afterEach,describe,expect,it,vi} from 'vitest';
import {hashRequest} from '../src/governance/validation';
import type {AutonomyPolicy,HumanApproval,ToolRequest} from '../src/governance/model';
import {governanceActor,governanceAmount,governanceApproval,governanceCommand,governanceDefiniteRejection,governanceError,governanceHash,governanceNeedsApproval,governancePolicy,governanceReceipt,governanceRequest,readGovernanceHold,writeGovernanceHold,clearGovernanceHold} from '../src/ui/governanceWorkspace';
const now=new Date().toISOString(),tenantId='tenant_alpha',unitId='main',actorId='member_alpha';
const policy:AutonomyPolicy={tenantId,unitId,version:1,mode:'COPILOT',allowedTools:['ORDER_STATUS','PAYMENT_CREATE','ORDER_DRAFT'],maxOrderMinor:10000,maxPaymentMinor:5000,updatedAt:now,updatedBy:actorId};
const command:ToolRequest={tool:'PAYMENT_CREATE',idempotencyKey:'ui_payment_123',payload:{orderId:'order_123',method:'PIX_MANUAL'}};
const approval:HumanApproval={id:'grant_123',tenantId,unitId,tool:command.tool,requestHash:hashRequest({tenantId,unitId},command),granteeUserId:actorId,approvedBy:actorId,policyVersion:1,maxAmountMinor:6000,expiresAt:new Date(Date.now()+600000).toISOString(),createdAt:now,status:'APPROVED'};
afterEach(()=>vi.unstubAllGlobals());
describe('Governance workspace boundary',()=>{
 it('rejects mixed scope and malformed policy or actor authority',()=>{
  expect(governancePolicy(policy,tenantId,unitId)).toEqual(policy);
  expect(governanceActor({tenantId,userId:actorId,role:'OWNER'},tenantId)).toBe(actorId);
  for(const bad of [{...policy,tenantId:'other'}, {...policy,unitId:'branch'}, {...policy,allowedTools:['PAYMENT_CREATE','PAYMENT_CREATE']}, {...policy,maxPaymentMinor:20000}, {...policy,mode:'AUTONOMOUS'}])expect(()=>governancePolicy(bad,tenantId,unitId)).toThrow();
  expect(()=>governanceActor({tenantId,userId:actorId,role:'OPERATOR'},tenantId)).toThrow();
  expect(()=>governanceActor({tenantId:'other',userId:actorId,role:'OWNER'},tenantId)).toThrow();
 });
 it('validates approval and receipt identity before displaying any result',()=>{
  expect(governanceApproval(approval,tenantId,unitId,approval.id)).toEqual(approval);
  expect(()=>governanceApproval({...approval,tenantId:'other'},tenantId,unitId)).toThrow();
  expect(()=>governanceApproval(approval,tenantId,unitId,'grant_other')).toThrow();
  const receipt={id:'a'.repeat(64),tenantId,unitId,actorId,tool:command.tool,idempotencyKey:command.idempotencyKey,requestHash:approval.requestHash,policyVersion:1,status:'COMPLETED',createdAt:now,updatedAt:now,result:{paymentId:'payment_123'}};
  expect(governanceReceipt(receipt,tenantId,unitId,actorId,command).result).toEqual({paymentId:'payment_123'});
  for(const changed of [{...receipt,actorId:'other'},{...receipt,idempotencyKey:'other_key'},{...receipt,unitId:'other'},{...receipt,tool:'ORDER_DRAFT'},{...receipt,approvalId:'unknown_grant'},{...receipt,status:'PAID'}])expect(()=>governanceReceipt(changed,tenantId,unitId,actorId,command)).toThrow();
 });
 it('uses exact cents and applies the existing policy approval rules',()=>{
  expect(governanceAmount('123,45')).toBe(12345);expect(governanceAmount('0.01')).toBe(1);
  for(const bad of ['-1','1e2','0.001','1000000.01','1.234,56','Infinity',''])expect(()=>governanceAmount(bad)).toThrow();
  expect(governanceNeedsApproval(policy,command,6000)).toBe(true);
  const autonomous={...policy,mode:'AUTONOMOUS_GOVERNED' as const};
  expect(governanceNeedsApproval(autonomous,command,5000)).toBe(false);
  expect(governanceNeedsApproval(autonomous,command,5001)).toBe(true);
  expect(governanceNeedsApproval(policy,{...command,tool:'ORDER_STATUS'},6000)).toBe(false);
  expect(governanceNeedsApproval({...autonomous,maxOrderMinor:0},{...command,tool:'ORDER_DRAFT'},0)).toBe(true);
 });
 it('keeps canonical command payload and hash identical to the authoritative service',async()=>{
  const payload={customerId:'customer_123',lines:[{catalogItemId:'item_123',quantity:2,addonIds:['addon_123']}],fulfillment:{kind:'PICKUP'},expectedCatalogVersion:2};
  const c=governanceCommand('ORDER_DRAFT',payload);
  payload.lines[0].quantity=99;
  expect((c.payload.lines as typeof payload.lines)[0].quantity).toBe(2);
  expect(c.idempotencyKey).toMatch(/^govui_[a-f0-9]{32}$/);
  expect(await governanceHash(tenantId,unitId,c)).toBe(hashRequest({tenantId,unitId},c));
  expect(await governanceHash(tenantId,'branch',c)).not.toBe(hashRequest({tenantId,unitId},c));
 });
 it('preserves a minimal scoped hold without payload or approval secrets',()=>{
  const values=new Map<string,string>();vi.stubGlobal('sessionStorage',{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
  writeGovernanceHold(tenantId,unitId,command,actorId,approval.requestHash);
  expect(readGovernanceHold(tenantId,unitId)).toMatchObject({key:command.idempotencyKey,tool:command.tool});
  expect(readGovernanceHold('other',unitId)).toBeNull();expect(readGovernanceHold(tenantId,'branch')).toBeNull();
  expect([...values.values()].join('')).not.toContain('order_123');expect([...values.values()].join('')).not.toContain('PIX_MANUAL');
  clearGovernanceHold(tenantId,unitId);expect(readGovernanceHold(tenantId,unitId)).toBeNull();
  writeGovernanceHold(tenantId,unitId,command,actorId,approval.requestHash);values.set([...values.keys()][0],'{}');expect(()=>readGovernanceHold(tenantId,unitId)).toThrow();
 });
 it('never classifies uncertainty, conflicting idempotency or unknown failure as safe to retry',()=>{
  expect(governanceDefiniteRejection('AUTONOMY_POLICY_VERSION_CONFLICT')).toBe(true);
  for(const value of ['AUTONOMY_EXECUTION_UNCERTAIN','AUTONOMY_REPLAY_REQUIRES_HUMAN_REVIEW','AUTONOMY_IDEMPOTENCY_CONFLICT','GOVERNANCE_SCOPE_INVALID','GOVERNANCE_RESPONSE_INVALID','GOVERNANCE_REQUEST_FAILED','unknown',null])expect(governanceDefiniteRejection(value)).toBe(false);
 });
 it('sends credentials and exact tenant with PUT CAS and hides remote details',async()=>{
  const request=vi.fn(async()=>new Response(JSON.stringify({ok:true,data:policy}),{status:200}));vi.stubGlobal('fetch',request);
  const signal=new AbortController().signal;
  expect(await governanceRequest(tenantId,'/api/autonomy/units/main/policy',signal,'PUT',{expectedVersion:0})).toEqual(policy);
  expect(request.mock.calls[0]).toEqual(['/api/autonomy/units/main/policy',expect.objectContaining({method:'PUT',credentials:'same-origin',headers:{'x-tenant-id':tenantId,'content-type':'application/json'},body:'{"expectedVersion":0}',signal})]);
  const secret='private-token-DO-NOT-RENDER';request.mockImplementation(async()=>new Response(JSON.stringify({ok:false,error:{code:secret,message:secret}}),{status:500}));
  await expect(governanceRequest(tenantId,'/api/autonomy/units/main/policy',signal)).rejects.toThrow('GOVERNANCE_REQUEST_FAILED');
  expect(governanceError(secret)).not.toContain(secret);
  request.mockImplementation(async()=>{throw Error(secret);});
  await expect(governanceRequest(tenantId,'/api/autonomy/units/main/policy',signal)).rejects.toThrow('GOVERNANCE_REQUEST_FAILED');
 });
});
