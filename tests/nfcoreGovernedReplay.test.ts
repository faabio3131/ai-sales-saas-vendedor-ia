import {describe,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {NFCoreGovernedSalePreparationService,type FirestoreNFCoreJournal} from '../src/fiscal/nfcoreJournal';
import {NFCoreBridge,fiscalError} from '../src/fiscal/nfcoreBridge';
import {GOVERNANCE_CONTRACT} from '../src/fiscal/nfcoreGovernanceContract';
import {governedFoodFixture} from './nfcoreGovernedJournalSupport';

function fixture(){
 const {snapshot,source}=governedFoodFixture(),scope={tenantId:snapshot.tenantId,unitId:snapshot.unitId};
 const review={external_id:snapshot.id,version:2,pin:'a'.repeat(64)};
 const request={documentKind:'nfce',request:{contract_version:GOVERNANCE_CONTRACT,source,review}};
 const receipt={correlationId:randomUUID(),preparedDocumentId:'native-sale-'+'a'.repeat(40),documentKind:'nfce',
  source,status:'ready_to_transmit',environment:'homologation',transmitted:false,replay:false,review};
 const attempt={id:'attempt',...scope,sourceSnapshotId:snapshot.id,sourceFingerprint:snapshot.sourceFingerprint,
  idempotencyKey:'nfcore-prepare-existing',phase:'PREPARED',receipt};
 const capture=vi.fn(async()=>snapshot),reserveGovernedSale=vi.fn(async()=>({attempt,request,dispatch:false}));
 const prepareGovernedSale=vi.fn(async(..._args:Parameters<NFCoreBridge['prepareGovernedSale']>)=>({...receipt,correlationId:randomUUID(),replay:true}));
 const journal={capture,reserveGovernedSale,acknowledgeGovernedSale:vi.fn(),saleUnconfirmed:vi.fn()};
 const bridge={assertGovernedSales:vi.fn(),prepareGovernedSale};
 const service=new NFCoreGovernedSalePreparationService(journal as unknown as FirestoreNFCoreJournal,bridge as unknown as NFCoreBridge);
 const selector={...scope,domain:'FOOD_ORDER' as const,recordId:'payment'};
 return {service,selector,attempt,receipt,journal,bridge,snapshot};
}
describe('governed preparation replay remains current at both authorities',()=>{
 it('revalidates remotely with a separate HTTP key, rereads commercial facts and preserves the original durable ACK',async()=>{
  const f=fixture();
  expect(await f.service.prepare(f.selector,{})).toBe(f.attempt);
  expect(f.bridge.prepareGovernedSale.mock.calls[0][2]).toMatch(/^nfcore-revalidate-[a-f0-9-]{36}$/);
  expect(f.bridge.prepareGovernedSale.mock.calls[0][2]).not.toBe(f.attempt.idempotencyKey);
  expect(f.journal.capture).toHaveBeenCalledWith(f.selector);
  expect(f.journal.acknowledgeGovernedSale).not.toHaveBeenCalled();
  expect(f.journal.saleUnconfirmed).not.toHaveBeenCalled();
  expect(f.attempt.receipt.replay).toBe(false);
 });
 it('propagates remote revocation without presenting a historical ACK as current authorization',async()=>{
  const f=fixture();f.bridge.prepareGovernedSale.mockImplementation(async()=>fiscalError('NFCORE_REMOTE_CONFLICT','CONFLICT'));
  await expect(f.service.prepare(f.selector,{})).rejects.toMatchObject({code:'NFCORE_REMOTE_CONFLICT'});
  expect(f.journal.capture).not.toHaveBeenCalled();expect(f.journal.saleUnconfirmed).not.toHaveBeenCalled();
  expect(f.attempt.phase).toBe('PREPARED');
 });
 it('rejects a different preparation or a non-replay response instead of silently replacing the historical reference',async()=>{
  for(const altered of [{preparedDocumentId:'native-sale-'+'b'.repeat(40),replay:true},{replay:false}]){
   const f=fixture();f.bridge.prepareGovernedSale.mockResolvedValue({...f.receipt,...altered});
   await expect(f.service.prepare(f.selector,{})).rejects.toMatchObject({code:'NFCORE_GOVERNED_RECEIPT_INVALID'});
   expect(f.journal.capture).not.toHaveBeenCalled();expect(f.journal.acknowledgeGovernedSale).not.toHaveBeenCalled();
  }
 });
 it('refuses a commercial source changed during the remote replay check',async()=>{
  const f=fixture();f.journal.capture.mockResolvedValue({...f.snapshot,sourceFingerprint:'c'.repeat(64)});
  await expect(f.service.prepare(f.selector,{})).rejects.toMatchObject({code:'NFCORE_SOURCE_CHANGED'});
  expect(f.journal.acknowledgeGovernedSale).not.toHaveBeenCalled();expect(f.attempt.receipt).toEqual(f.receipt);
 });
 it('does not dispatch concurrently when another attempt still owns the active lease',async()=>{
  const f=fixture();f.journal.reserveGovernedSale.mockResolvedValue({attempt:{...f.attempt,phase:'SENDING',receipt:null},request:{},dispatch:false} as never);
  expect(await f.service.prepare(f.selector,{})).toMatchObject({phase:'SENDING',receipt:null});
  expect(f.bridge.prepareGovernedSale).not.toHaveBeenCalled();expect(f.journal.capture).not.toHaveBeenCalled();
 });
});
