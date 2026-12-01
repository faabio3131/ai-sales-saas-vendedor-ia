import {describe,it,expect} from 'vitest';
import {parseUsageQuotaSnapshot} from '../src/ui/UsageQuotaPanel';
const snapshot={tenantId:'tenant-a',periodKey:'2026-12',metrics:[
 {metric:'aiActions',used:70,limit:100,remaining:30,thresholds:[70],blocked:false},
 {metric:'followUps',used:90,limit:100,remaining:10,thresholds:[70,90],blocked:false},
 {metric:'recoveryActions',used:10,limit:10,remaining:0,thresholds:[70,90,100],blocked:true},
]};
describe('C05 tenant usage UI projection',()=>{
 it('validates thresholds and never projects internal costs',()=>{
  const source={...snapshot,metrics:snapshot.metrics.map(r=>({...r,modelCostMicroUsd:123}))};
  const result=parseUsageQuotaSnapshot(source,'tenant-a');
  expect(result).toEqual(snapshot);expect(JSON.stringify(result)).not.toContain('modelCost');
 });
 it('rejects cross-tenant, duplicated metric and fabricated thresholds',()=>{
  expect(()=>parseUsageQuotaSnapshot(snapshot,'tenant-b')).toThrow();
  expect(()=>parseUsageQuotaSnapshot({...snapshot,metrics:[snapshot.metrics[0],snapshot.metrics[0],snapshot.metrics[2]]},'tenant-a')).toThrow();
  expect(()=>parseUsageQuotaSnapshot({...snapshot,metrics:[{...snapshot.metrics[0],thresholds:[90]},...snapshot.metrics.slice(1)]},'tenant-a')).toThrow();
 });
});
