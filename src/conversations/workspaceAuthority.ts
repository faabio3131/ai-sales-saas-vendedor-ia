import type {Firestore,Transaction} from 'firebase-admin/firestore';
import type {TenantContext} from '../types/contracts';
import type {FeatureCode,Subscription} from '../plans/model';
import {FeatureEntitlementService} from '../plans/service';
import {ApplicationError} from '../infrastructure/errors';

/** Administrative activity writes re-read their authority in the same
 * transaction as the mutation. Private governed workers keep their own gates. */
export async function assertActivityWriteAuthority(database:Firestore,tx:Transaction,context:TenantContext,tenantId:string,feature?:FeatureCode):Promise<void>{
 const denied=()=>new ApplicationError({category:'FORBIDDEN',code:'CRM_ROLE_DENIED',message:'Current administrative activity access is required.'});
 if(context.tenantId!==tenantId||!context.userId||!['OWNER','ADMIN'].includes(context.role??''))throw denied();
 const member=await tx.get(database.collection('users').doc(context.userId));
 if(member.get('tenantId')!==tenantId||member.get('status')!=='ACTIVE'||member.get('role')!==context.role)throw denied();
 if(feature){
  const subscription=await tx.get(database.collection('subscriptions').doc(tenantId));
  const entitlements=new FeatureEntitlementService({
   findByTenant:async id=>id===tenantId?(subscription.data() as Subscription|undefined)??null:null,
   upsert:async()=>{throw new Error('Activity entitlement snapshot is read-only.');},
  });
  if(!await entitlements.canUse(tenantId,feature))throw new ApplicationError({category:'FORBIDDEN',code:'ACTIVITY_FEATURE_DENIED',message:'The current subscription does not authorize this activity.'});
 }
}
