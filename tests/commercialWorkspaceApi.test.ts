import {describe,it,expect,vi,afterEach} from 'vitest';
import {scopedList,scopedRecord,commercialRequest,commercialError,financeFailureMessage,isActivityRequestRejected} from '../src/ui/commercialWorkspaceApi';

describe('commercial workspace existing API contracts',()=>{
 afterEach(()=>vi.unstubAllGlobals());
 it('rejects a mixed tenant or duplicate response rather than filtering silently',()=>{
  expect(()=>scopedList([{id:'a',tenantId:'a'},{id:'b',tenantId:'b'}],'a')).toThrow('CRM_SCOPE_INVALID');
  expect(()=>scopedList([{id:'a',tenantId:'a'},{id:'a',tenantId:'a'}],'a')).toThrow('CRM_RESPONSE_INVALID');
  expect(scopedList([], 'a')).toEqual([]);
 });
 it('requires the expected entity for update responses',()=>{
  expect(()=>scopedRecord({id:'other',tenantId:'a'},'a','selected')).toThrow('CRM_SCOPE_INVALID');
  expect(()=>scopedRecord({id:'selected',tenantId:'b'},'a','selected')).toThrow('CRM_SCOPE_INVALID');
  expect(scopedRecord({id:'selected',tenantId:'a'},'a','selected')).toEqual({id:'selected',tenantId:'a'});
 });
 it('uses the existing same-origin session and tenant header, not a browser secret',async()=>{
  const fetcher=vi.fn().mockResolvedValue({ok:true,status:200,json:async()=>({ok:true,data:[]})});
  vi.stubGlobal('fetch',fetcher);
  const signal=new AbortController().signal;
  await expect(commercialRequest('a','/api/customers',signal)).resolves.toEqual([]);
  expect(fetcher).toHaveBeenCalledWith('/api/customers',{method:'GET',credentials:'same-origin',signal,headers:{'x-tenant-id':'a'}});
 });
 it('fails closed for unauthorized or failed writes without echoing server details',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,status:403}));
  await expect(commercialRequest('a','/api/customers',new AbortController().signal,'POST',{name:'synthetic'})).rejects.toThrow('CRM_AUTH_DENIED');
  expect(commercialError('sensitive backend value')).not.toContain('sensitive backend value');
 });
 it('reports a stale CRM update without exposing backend error details',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,status:409,json:async()=>({ok:false,error:{code:'CRM_CONCURRENT_STATE_CHANGED',message:'secret fixture'}})}));
  await expect(commercialRequest('a','/api/customers/c',new AbortController().signal,'PATCH',{name:'Test'})).rejects.toThrow('CRM_CONCURRENT_STATE_CHANGED');
  expect(commercialError('CRM_CONCURRENT_STATE_CHANGED')).toContain('Atualize');
  expect(commercialError('CRM_CONCURRENT_STATE_CHANGED')).not.toContain('secret fixture');
  expect(commercialError('CRM_CHANNEL_IDENTITY_IMMUTABLE')).toContain('identidade autenticada');
 });
 it('distinguishes channel preconditions from authentication and uncertain delivery',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,status:403,json:async()=>({ok:false,error:{code:'CONVERSATION_CHANNEL_UNVERIFIED',message:'private instance secret'}})}));
  await expect(commercialRequest('a','/api/conversations/c/send',new AbortController().signal,'POST',{})).rejects.toThrow('CONVERSATION_CHANNEL_UNVERIFIED');
  expect(commercialError('CONVERSATION_CHANNEL_UNVERIFIED')).toContain('vínculo verificado');
  expect(isActivityRequestRejected('CONVERSATION_CHANNEL_UNVERIFIED')).toBe(true);
  expect(isActivityRequestRejected('CONVERSATION_SEND_UNCERTAIN')).toBe(false);
  expect(isActivityRequestRejected('CONVERSATION_SEND_BUSY')).toBe(false);
  expect(isActivityRequestRejected('CRM_RESPONSE_INVALID')).toBe(false);
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,status:502,json:async()=>({ok:false,error:{code:'CONVERSATION_SEND_UNCERTAIN',message:'private instance secret'}})}));
  await expect(commercialRequest('a','/api/conversations/c/send',new AbortController().signal,'POST',{})).rejects.toThrow('CONVERSATION_SEND_UNCERTAIN');
  expect(commercialError('CONVERSATION_SEND_UNCERTAIN')).not.toContain('private instance secret');
 });
 it('explains the actual finance capability boundary without pretending to calculate totals',()=>{
  expect(financeFailureMessage('CAPABILITY_EXECUTION_NOT_AUTHORIZED')).toContain('nenhum total foi calculado');
  expect(financeFailureMessage('FINANCE_SCOPE_VIOLATION')).toContain('bloqueados');
  expect(financeFailureMessage('arbitrary secret')).not.toContain('arbitrary secret');
 });
});
