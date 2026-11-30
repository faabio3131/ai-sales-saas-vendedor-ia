import {fiscalFood} from './nfcoreBridgeSupport';
import {foodSource} from '../src/fiscal/nfcoreSource';

/** Synthetic commercial facts, produced by the actual consumer source builder. */
export function governedFoodFixture(id='governed-journal-e2e',tenantId='commercial-tenant',unitId='commercial-unit'){
 const {order,payment}=fiscalFood(tenantId,unitId,id);
 order.lines=[{...order.lines[0],unitPriceMinor:500,totalMinor:1000}];
 order.subtotalMinor=1000;order.totalMinor=1000;
 if(order.customerConfirmation)order.customerConfirmation.totalMinor=1000;
 payment.amountMinor=1000;
 const snapshot=foodSource(order,payment);
 return {order,payment,snapshot,source:{tenant_id:snapshot.tenantId,unit_id:snapshot.unitId,
  snapshot_id:snapshot.id,fingerprint:snapshot.sourceFingerprint,amount_minor:1000,currency:'BRL' as const}};
}
