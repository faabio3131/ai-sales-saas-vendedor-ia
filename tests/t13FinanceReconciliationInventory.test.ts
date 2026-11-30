import {describe,it,expect} from 'vitest';
import {reconcileInventory,type InventorySource} from '../src/finance/reconciliationInventory';
import {providerIdentityKey,type PaymentIdentityOwner} from '../src/payments/providerIdentity';
const t='tenant-a',provider='ASAAS',pid='raw-reference-not-exposed';
const owner=(domain:PaymentIdentityOwner['domain'],sourceId:string,unitId:string|null='main'):PaymentIdentityOwner=>({tenantId:t,unitId,domain,sourceId});
const source=(o:PaymentIdentityOwner,status='PENDING',reference=pid):InventorySource=>({owner:o,provider,providerPaymentId:reference,status,version:2});
describe('FH-02 inventory identity and attribution',()=>{
 it('never counts collisions, quarantines legacy and retains deterministic review identity',()=>{
  const a=source(owner('QUOTE_PAYMENT','q',null)),b=source(owner('ORDER_PAYMENT','o','branch')),c=source(owner('RETAIL','r')),d=source(owner('BOOKING_DEPOSIT','b','other'));
  const rows=[a,b,c,d],claim={id:providerIdentityKey(t,provider,pid),provider,owner:b.owner};
  const result=reconcileInventory(t,rows,[claim]);
  expect(result).toMatchObject({officialLedger:false,legacyAttribution:'EXCLUDED_UNTIL_PROVEN',counts:{sources:4,unattributed:1,collisions:1}});
  expect(result.issues.filter(i=>i.code==='PROVIDER_IDENTITY_COLLISION')).toHaveLength(4);
  expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'LEGACY_UNIT_UNATTRIBUTED',unitId:null})]));
  expect(JSON.stringify(result)).not.toContain(pid);
  expect(reconcileInventory(t,[...rows].reverse(),[claim])).toEqual(result);
 });
 it('separates provider namespace and does not invent a receipt for an offline payment',()=>{
  const a=source(owner('RETAIL','r')),b={...source(owner('BOOKING_DEPOSIT','b')),provider:'EFI'},c:InventorySource={owner:owner('QUOTE_PAYMENT','manual'),provider:'OFFLINE',status:'PENDING'};
  const result=reconcileInventory(t,[a,b,c],[]);
  expect(result.counts.collisions).toBe(0);
  expect(result.issues.filter(i=>i.code==='PROVIDER_INDEX_NOT_MATERIALIZED')).toHaveLength(2);
  expect(result.sources.find(x=>x.owner.sourceId==='manual')?.providerIdentity).toBeNull();
 });
 it('detects orphan, mismatched and missing identity, uncertain state and rejects cross-tenant sources',()=>{
  const a=source(owner('RETAIL','r'),'REVIEW_REQUIRED'),b:InventorySource={owner:owner('BOOKING_DEPOSIT','b'),provider,status:'CONFIRMED'};
  const claim={id:providerIdentityKey(t,provider,pid),provider,owner:owner('ORDER_PAYMENT','wrong')},orphan={id:providerIdentityKey(t,provider,'orphan'),provider,owner:owner('QUOTE_PAYMENT','orphan',null)};
  const result=reconcileInventory(t,[a,b],[claim,orphan]);
  expect(result.issues.map(x=>x.code)).toEqual(expect.arrayContaining(['PROVIDER_INDEX_ORPHAN','PROVIDER_INDEX_OWNER_MISMATCH','PAYMENT_OUTCOME_REVIEW_REQUIRED','PROVIDER_REFERENCE_MISSING']));
  expect(()=>reconcileInventory(t,[{...a,owner:{...a.owner,tenantId:'foreign'}}],[])).toThrow();
  expect(()=>reconcileInventory(t,[a,a],[])).toThrow();
  expect(()=>reconcileInventory(t,[],[claim,claim])).toThrow();
 });
 it('rejects malformed provider identities without exposing raw values',()=>{
  const a={...source(owner('RETAIL','r')),provider:'OFFLINE'};
  expect(reconcileInventory(t,[a],[]).issues).toEqual([expect.objectContaining({code:'PROVIDER_IDENTITY_INVALID'})]);
  expect(()=>providerIdentityKey(t,provider,' ')).toThrow();
  expect(()=>providerIdentityKey(t,'OFFLINE',pid)).toThrow();
 });
});
