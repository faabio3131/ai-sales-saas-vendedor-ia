import { FollowUp } from './model';
import type {WorkspacePage,WorkspacePageInput} from '../conversations/workspacePage';
import type {TenantContext} from '../types/contracts';

export interface FollowUpRepository {
  listPage?(tenantId:string,input:WorkspacePageInput):Promise<WorkspacePage<FollowUp>>;
  createAtomic?(followUp:FollowUp,operatorContext?:TenantContext):Promise<FollowUp>;
  updateIfCurrent?(followUp:FollowUp,expectedUpdatedAt:string,operatorContext?:TenantContext):Promise<FollowUp>;
  listByTenant(tenantId: string): Promise<FollowUp[]>;
  findById(tenantId: string, id: string): Promise<FollowUp | null>;
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<FollowUp | null>;
  listDue(tenantId: string, dueBefore: string): Promise<FollowUp[]>;
  create(followUp: FollowUp): Promise<FollowUp>;
  update(followUp: FollowUp): Promise<FollowUp>;
}
