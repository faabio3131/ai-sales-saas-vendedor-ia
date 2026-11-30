import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../infrastructure/errors';
import { TenantContext } from '../types/contracts';
import { FollowUpRepository } from './contracts';
import { CreateFollowUpInput, ExecuteFollowUpInput, FollowUp, FollowUpStatus } from './model';
import {assertCrmRevision,definedFields,nextCrmRevision} from '../infrastructure/crmWrites';
import {isoTimestamp} from '../infrastructure/isoTimestamp';

function requireTenant(context: TenantContext): string {
  const tenantId = context.tenantId?.trim();
  if (!tenantId) throw new ApplicationError({ category: 'FORBIDDEN', code: 'TENANT_CONTEXT_REQUIRED', message: 'Tenant context is required.' });
  return tenantId;
}

function requireText(value: string | undefined, code: string, message: string): string {
  const normalized = typeof value==='string'?value.trim():'';
  if (!normalized) throw new ApplicationError({ category: 'VALIDATION', code, message });
  return normalized;
}

function requireIsoTimestamp(value: string | undefined, code: string): string {
  return isoTimestamp(value,code);
}

export class FollowUpService {
  constructor(private readonly repository: FollowUpRepository) {}

  async list(context: TenantContext): Promise<FollowUp[]> {
    return this.repository.listByTenant(requireTenant(context));
  }

  async get(context: TenantContext, id: string): Promise<FollowUp> {
    const tenantId = requireTenant(context);
    const item = await this.repository.findById(tenantId, requireText(id, 'FOLLOWUP_ID_REQUIRED', 'Follow-up id is required.'));
    if (!item) throw new ApplicationError({ category: 'NOT_FOUND', code: 'FOLLOWUP_NOT_FOUND', message: 'Follow-up not found.' });
    return item;
  }

  async listDue(context: TenantContext, dueBefore?: string): Promise<FollowUp[]> {
    const tenantId = requireTenant(context);
    const boundary = dueBefore ? requireIsoTimestamp(dueBefore, 'DUE_BEFORE_INVALID') : new Date().toISOString();
    return this.repository.listDue(tenantId, boundary);
  }

  async create(context: TenantContext, input: CreateFollowUpInput): Promise<FollowUp> {
    const tenantId = requireTenant(context);
    const customerId = requireText(input.customerId, 'CUSTOMER_ID_REQUIRED', 'Customer id is required.');
    const reason = requireText(input.reason, 'FOLLOWUP_REASON_REQUIRED', 'Follow-up reason is required.');
    const scheduledAt = requireIsoTimestamp(input.scheduledAt, 'FOLLOWUP_SCHEDULE_INVALID');
    const idempotencyKey = requireText(input.idempotencyKey, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key is required.');

    if(reason.length>2000||idempotencyKey.length>128||customerId.length>200)
      throw new ApplicationError({category:'VALIDATION',code:'FOLLOWUP_INPUT_INVALID',message:'Invalid follow-up fields.'});

    const now = new Date().toISOString();
    const candidate=definedFields({
      id: randomUUID(), tenantId, customerId,
      opportunityId: input.opportunityId?.trim() || undefined,
      conversationId: input.conversationId?.trim() || undefined,
      status: 'SCHEDULED', reason, scheduledAt, attempt: 0,
      idempotencyKey, createdAt: now, updatedAt: now,lastActorId:context.userId,
    } satisfies FollowUp);
    if(this.repository.createAtomic)return this.repository.createAtomic(candidate,context);
    const existing=await this.repository.findByIdempotencyKey(tenantId,idempotencyKey);
    if(existing){assertFollowUpRequest(existing,candidate);return existing;}
    return this.repository.create(candidate);
  }

  async execute(context: TenantContext, id: string, input: ExecuteFollowUpInput): Promise<FollowUp> {
    const tenantId = requireTenant(context);
    const followUp = await this.repository.findById(tenantId, requireText(id, 'FOLLOWUP_ID_REQUIRED', 'Follow-up id is required.'));
    if (!followUp) throw new ApplicationError({ category: 'NOT_FOUND', code: 'FOLLOWUP_NOT_FOUND', message: 'Follow-up not found.' });

    const executionKey = requireText(input.idempotencyKey, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key is required.');
    if (executionKey !== followUp.idempotencyKey) {
      throw new ApplicationError({ category: 'CONFLICT', code: 'IDEMPOTENCY_KEY_MISMATCH', message: 'Idempotency key does not match this follow-up.' });
    }
    assertCrmRevision(followUp,input.expectedUpdatedAt);
    if(input.outcome!==undefined&&!['COMPLETED','RETRY','FAILED'].includes(input.outcome))
      throw new ApplicationError({category:'VALIDATION',code:'FOLLOWUP_OUTCOME_INVALID',message:'Invalid follow-up outcome.'});
    if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(followUp.status)) return followUp;
    if (followUp.status === 'PROCESSING') return followUp;

    const now = nextCrmRevision(followUp);
    const outcome: Exclude<FollowUpStatus, 'SCHEDULED' | 'PROCESSING' | 'CANCELLED'> = input.outcome ?? 'COMPLETED';
    const next=definedFields({
      ...followUp,
      status: outcome,
      attempt: followUp.attempt + 1,
      lastAttemptAt: now,
      completedAt: outcome === 'COMPLETED' ? now : undefined,
      updatedAt: now,
      lastActorId:context.userId,
    });
    return this.repository.updateIfCurrent?this.repository.updateIfCurrent(next,followUp.updatedAt,context):this.repository.update(next);
  }

  async cancel(context: TenantContext, id: string,expectedUpdatedAt?:string): Promise<FollowUp> {
    const item = await this.get(context, id);
    assertCrmRevision(item,expectedUpdatedAt);
    if (item.status === 'COMPLETED' || item.status === 'FAILED') return item;
    if(item.status==='CANCELLED')return item;
    if(item.status==='PROCESSING')throw new ApplicationError({category:'CONFLICT',code:'FOLLOWUP_BUSY',message:'Follow-up is processing.'});
    const next=definedFields({ ...item, status: 'CANCELLED' as const, updatedAt:nextCrmRevision(item),lastActorId:context.userId });
    return this.repository.updateIfCurrent?this.repository.updateIfCurrent(next,item.updatedAt,context):this.repository.update(next);
  }
}

export function assertFollowUpRequest(a:FollowUp,b:FollowUp):void{
 if(['tenantId','customerId','conversationId','opportunityId','reason','scheduledAt','idempotencyKey'].some(k=>a[k as keyof FollowUp]!==b[k as keyof FollowUp]))
  throw new ApplicationError({category:'CONFLICT',code:'FOLLOWUP_IDEMPOTENCY_CONFLICT',message:'Idempotency key already identifies another follow-up.'});
}
