import { RevenueExpansion } from './model';
import type {TenantContext} from '../types/contracts';

export interface RevenueExpansionRepository {
  createAtomic?(expansion:RevenueExpansion,context:TenantContext):Promise<RevenueExpansion>;
  updateAtomic?(expansion:RevenueExpansion,expectedUpdatedAt:string,context:TenantContext,action:'APPROVE'|'ATTRIBUTE'):Promise<RevenueExpansion>;
  listByTenant(tenantId: string): Promise<RevenueExpansion[]>;
  findById(tenantId: string, id: string): Promise<RevenueExpansion | null>;
  findByPaymentId(tenantId: string, paymentId: string): Promise<RevenueExpansion | null>;
  create(expansion: RevenueExpansion): Promise<RevenueExpansion>;
  update(expansion: RevenueExpansion): Promise<RevenueExpansion>;
}
