import {describe,it,expect,vi} from 'vitest';
import {EvolutionProvisioningBackend,GoogleEvolutionProvisioningWriter,PrivateEvolutionProvisioningProvider} from '../src/channels/evolutionProvisioningRuntime';
import {provisionPhone,provisionView,type ProvisionRequest} from '../src/channels/evolutionProvisioning';
import {evolutionInstance,evolutionSecretId,type EvolutionCredential} from '../src/channels/evolutionClient';
const job:ProvisionRequest={tenantId:'tenant-test-a',unitId:'main',userId:'owner-a',expectedOwnerPhone:'5511999999999',status:'PROCESSING',createdAt:'2026-11-29T00:00:00Z',updatedAt:'2026-11-29T00:00:00Z',leaseId:'fixture',leaseUntil:1000};
const c:EvolutionCredential={tenantId:job.tenantId,unitId:job.unitId,expectedOwnerPhone:job.expectedOwnerPhone,instanceName:evolutionInstance(job.tenantId,job.unitId),apiKey:'A'.repeat(48),webhookToken:'B'.repeat(48)};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
describe('Evolution self-service internal contract',()=>{
 it('normalizes only the canonical phone contract and blocks an expired lease',()=>{
  expect(provisionPhone(job.expectedOwnerPhone)).toBe(job.expectedOwnerPhone);
  for(const bad of [null,123,'11999999999','+5511999999999','55119999999999999'])expect(()=>provisionPhone(bad)).toThrow();
  expect(provisionView(job,999)).toBe('PENDING');expect(provisionView(job,1000)).toBe('BLOCKED');
  expect(provisionView({...job,status:'READY'},1000)).toBe('READY');
 });
 it('shows recoverable interrupted checkpoints as pending and blocks unknown or exhausted phases',()=>{
  expect(provisionView({...job,checkpoint:'AUTHORIZING',attempts:1},1000)).toBe('PENDING');
  expect(provisionView({...job,checkpoint:'REMOTE_VERIFIED',attempts:2},1000)).toBe('PENDING');
  expect(provisionView({...job,checkpoint:'REMOTE_STARTED',attempts:1},1000)).toBe('BLOCKED');
  expect(provisionView({...job,checkpoint:'AUTHORIZING',attempts:3},1000)).toBe('BLOCKED');
 });
 it('reconciles completed remote phase using only verified secret, IAM and unpaired instance GETs',async()=>{
  const id=evolutionSecretId(job.tenantId,job.unitId);
  const binding={role:'roles/secretmanager.secretAccessor',members:['serviceAccount:runtime@demo-evolution-ci.iam.gserviceaccount.com']};
  const secret=vi.fn<typeof fetch>().mockResolvedValueOnce(response({labels:{managed_by:'atendevende-evolution',scope:id.slice(6)}}))
   .mockResolvedValueOnce(response({name:'projects/fixture/secrets/'+id+'/versions/1',payload:{data:Buffer.from(JSON.stringify(c)).toString('base64')}}))
   .mockResolvedValueOnce(response({bindings:[binding]}));
  const settings={syncFullHistory:false,readMessages:false,readStatus:false,groupsIgnore:true,alwaysOnline:false,rejectCall:false};
  const provider=vi.fn<typeof fetch>().mockResolvedValueOnce(response({instance:{instanceName:c.instanceName,state:'close'}}))
   .mockResolvedValueOnce(response([{name:c.instanceName,ownerJid:null}])).mockResolvedValueOnce(response(settings));
  const writer=new GoogleEvolutionProvisioningWriter('demo-evolution-ci','runtime@demo-evolution-ci.iam.gserviceaccount.com',secret,async()=> 'fixture-token');
  const backend=new EvolutionProvisioningBackend(writer,new PrivateEvolutionProvisioningProvider('Z'.repeat(48),provider));
  await backend.verify(job);
  expect(secret.mock.calls).toHaveLength(3);expect(provider.mock.calls).toHaveLength(3);
  expect([...secret.mock.calls,...provider.mock.calls].every(x=>x[1]?.method==='GET')).toBe(true);
  expect(provider.mock.calls.every(x=>new Headers(x[1]?.headers).get('apikey')===c.apiKey)).toBe(true);
  secret.mockResolvedValueOnce(response({labels:{managed_by:'atendevende-evolution',scope:id.slice(6)}}))
   .mockResolvedValueOnce(response({name:'projects/fixture/secrets/'+id+'/versions/2',payload:{data:Buffer.from(JSON.stringify(c)).toString('base64')}}));
  await expect(backend.verify(job)).rejects.toThrow();
  expect(provider.mock.calls).toHaveLength(3);
 });
 it('never grants runtime access until the exact unpaired instance has been verified',async()=>{
  const vault={ensureCredential:vi.fn(async()=>c),grantRuntime:vi.fn(async()=>{})};
  const provider={ensureUnpaired:vi.fn(async()=>{})};
  const service=new EvolutionProvisioningBackend(vault,provider);
  provider.ensureUnpaired.mockRejectedValueOnce(Error('provider'));
  await expect(service.ensure(job)).rejects.toThrow();expect(vault.grantRuntime).not.toHaveBeenCalled();
  vault.ensureCredential.mockResolvedValueOnce({...c,tenantId:'foreign'});
  await expect(service.ensure(job)).rejects.toThrow();expect(provider.ensureUnpaired).toHaveBeenCalledTimes(1);
  await service.ensure(job);expect(vault.grantRuntime).toHaveBeenCalledWith(c);
  expect(provider.ensureUnpaired.mock.invocationCallOrder.at(-1)!).toBeLessThan(vault.grantRuntime.mock.invocationCallOrder[0]);
 });
 it('creates only the deterministic unpaired instance and verifies safe settings with the instance credential',async()=>{
  const settings={syncFullHistory:false,readMessages:false,readStatus:false,groupsIgnore:true,alwaysOnline:false,rejectCall:false};
  const f=vi.fn<typeof fetch>().mockResolvedValueOnce(response([])).mockResolvedValueOnce(response({instance:{instanceName:c.instanceName}}))
   .mockResolvedValueOnce(response({instance:{instanceName:c.instanceName,state:'close'}})).mockResolvedValueOnce(response([{name:c.instanceName,ownerJid:null}]))
   .mockResolvedValueOnce(response(settings)).mockResolvedValueOnce(response(settings));
  const provider=new PrivateEvolutionProvisioningProvider('Z'.repeat(48),f);
  await provider.ensureUnpaired(c);
  expect(f.mock.calls.map(x=>[x[1]?.method,String(x[0]).replace('http://evolution-provider:8080','')])).toEqual([
   ['GET','/instance/fetchInstances?instanceName='+c.instanceName],['POST','/instance/create'],['GET','/instance/connectionState/'+c.instanceName],
   ['GET','/instance/fetchInstances?instanceName='+c.instanceName],['POST','/settings/set/'+c.instanceName],['GET','/settings/find/'+c.instanceName]]);
  expect(JSON.parse(String(f.mock.calls[1][1]?.body))).toEqual({instanceName:c.instanceName,token:c.apiKey,integration:'WHATSAPP-BAILEYS',qrcode:false});
  expect(f.mock.calls.slice(2).every(x=>new Headers(x[1]?.headers).get('apikey')===c.apiKey)).toBe(true);
  f.mockResolvedValueOnce(response([{name:'foreign'}]));await expect(provider.ensureUnpaired(c)).rejects.toThrow();
  expect(f).toHaveBeenCalledTimes(7);
 });
 it('refuses already paired provider state and does not modify settings',async()=>{
  const f=vi.fn<typeof fetch>().mockResolvedValueOnce(response([{name:c.instanceName}]))
   .mockResolvedValueOnce(response({instance:{instanceName:c.instanceName,state:'open'}}))
   .mockResolvedValueOnce(response([{name:c.instanceName,ownerJid:'fixture'}]));
  await expect(new PrivateEvolutionProvisioningProvider('Z'.repeat(48),f).ensureUnpaired(c)).rejects.toThrow();
  expect(f).toHaveBeenCalledTimes(3);
 });
 it('does not adopt an unlabelled/manual secret or overwrite another IAM binding',async()=>{
  const f=vi.fn<typeof fetch>().mockResolvedValueOnce(response({labels:{}}))
   .mockResolvedValueOnce(response({etag:'tag',bindings:[{role:'roles/owner',members:['user:fixture@example.invalid']}]}));
  const writer=new GoogleEvolutionProvisioningWriter('demo-evolution-ci','runtime@demo-evolution-ci.iam.gserviceaccount.com',f,async()=> 'fixture-token');
  await expect(writer.ensureCredential(job)).rejects.toThrow();
  await expect(writer.grantRuntime(c)).rejects.toThrow();
  expect(f.mock.calls.every(x=>x[1]?.method==='GET')).toBe(true);
  expect(String(f.mock.calls[0][0])).toContain(evolutionSecretId(job.tenantId,job.unitId));
 });
 it('creates one credential version and checks exact readback before handing it to the worker',async()=>{
  let payload='';
  const f=vi.fn<typeof fetch>(async(url,init)=>{
   const path=String(url),method=init?.method;
   if(method==='GET'&&path.endsWith('/secrets/'+evolutionSecretId(job.tenantId,job.unitId)))return response({},404);
   if(method==='POST'&&path.includes('/secrets?secretId='))return response({name:'fixture'});
   if(method==='POST'&&path.endsWith(':addVersion')){
    payload=JSON.parse(String(init?.body)).payload.data;
    return response({name:'projects/fixture/secrets/'+evolutionSecretId(job.tenantId,job.unitId)+'/versions/1'});
   }
   if(method==='GET'&&path.endsWith('/versions/latest:access'))return response({payload:{data:payload}});
   throw Error('unexpected fixture request');
  });
  const writer=new GoogleEvolutionProvisioningWriter('demo-evolution-ci','runtime@demo-evolution-ci.iam.gserviceaccount.com',f,async()=> 'fixture-token');
  const result=await writer.ensureCredential(job);
  expect(result).toMatchObject({tenantId:job.tenantId,unitId:job.unitId,instanceName:c.instanceName,expectedOwnerPhone:job.expectedOwnerPhone});
  expect(result.apiKey).toMatch(/^[a-f0-9]{96}$/);expect(result.webhookToken).toMatch(/^[a-f0-9]{96}$/);
  expect(result.apiKey).not.toBe(result.webhookToken);
  expect(f.mock.calls.filter(x=>String(x[0]).endsWith(':addVersion'))).toHaveLength(1);
  expect(f.mock.calls.every(x=>!String(x[0]).includes(job.expectedOwnerPhone))).toBe(true);
 });
 it('grants only the existing app service account on one secret and verifies readback',async()=>{
  const binding={role:'roles/secretmanager.secretAccessor',members:['serviceAccount:runtime@demo-evolution-ci.iam.gserviceaccount.com']};
  const f=vi.fn<typeof fetch>().mockResolvedValueOnce(response({etag:'tag'})).mockResolvedValueOnce(response({bindings:[binding]})).mockResolvedValueOnce(response({bindings:[binding]}));
  const writer=new GoogleEvolutionProvisioningWriter('demo-evolution-ci','runtime@demo-evolution-ci.iam.gserviceaccount.com',f,async()=> 'fixture-token');
  await writer.grantRuntime(c);expect(JSON.parse(String(f.mock.calls[1][1]?.body))).toEqual({policy:{version:3,etag:'tag',bindings:[binding]}});
  expect(f.mock.calls.every(x=>String(x[0]).includes('/secrets/'+evolutionSecretId(job.tenantId,job.unitId)))).toBe(true);
 });
});
