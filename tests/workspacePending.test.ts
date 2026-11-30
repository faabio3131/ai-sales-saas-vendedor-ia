import {describe,expect,it} from 'vitest';
import {WorkspacePendingRequests,type PendingScope} from '../src/ui/workspacePending';
const scope:PendingScope={tenantId:'a',membershipId:'member-a',unitId:'u1',journey:'quote-create'};
describe('pending requests scoped to one authenticated workspace lifetime',()=>{
 it('retains exact request identity and payload independently of views',()=>{
  const workspace=new WorkspacePendingRequests(),request={idempotencyKey:'same-request',items:[{catalogItemId:'product',quantity:2}]};
  workspace.write(scope,request);request.items[0].quantity=4;
  expect(workspace.read(scope)).toEqual({idempotencyKey:'same-request',items:[{catalogItemId:'product',quantity:2}]});
  const recalled=workspace.read<typeof request>(scope)!;recalled.items[0].quantity=10;
  expect(workspace.read<typeof request>(scope)?.items[0].quantity).toBe(2);
 });
 it('never reuses another tenant, membership, unit, conversation or operation request',()=>{
  const workspace=new WorkspacePendingRequests();workspace.write(scope,{idempotencyKey:'private-request'});
  for(const changed of [{tenantId:'b'},{membershipId:'member-b'},{unitId:'u2'},{journey:'catalog-create' as const},{conversationId:'conversation'}])expect(workspace.read({...scope,...changed})).toBeNull();
  expect(workspace.scopes('b','member-a')).toEqual([]);expect(workspace.scopes('a','member-b')).toEqual([]);
  expect(workspace.scopes('a','member-a')).toEqual([scope]);
 });
 it('clears only a confirmed request and starts empty in another workspace session',()=>{
  const workspace=new WorkspacePendingRequests(),other={...scope,unitId:'u2'};
  workspace.write(scope,{idempotencyKey:'one'});workspace.write(other,{idempotencyKey:'two'});workspace.write(scope,null);
  expect(workspace.read(scope)).toBeNull();expect(workspace.read(other)).toEqual({idempotencyKey:'two'});
  const nextLogin=new WorkspacePendingRequests();expect(nextLogin.sessionId).not.toBe(workspace.sessionId);expect(nextLogin.read(other)).toBeNull();
 });
});
