import { FollowUpRepository } from './contracts';
import { FollowUp } from './model';
import {assertCrmRevision} from '../infrastructure/crmWrites';
import {assertFollowUpRequest} from './service';

export class InMemoryFollowUpRepository implements FollowUpRepository {
  private readonly items = new Map<string, FollowUp>();

  constructor(seed: FollowUp[] = []) {
    for (const item of seed) this.items.set(item.id, structuredClone(item));
  }
  async createAtomic(item:FollowUp):Promise<FollowUp>{
    const prior=[...this.items.values()].find(x=>x.tenantId===item.tenantId&&x.idempotencyKey===item.idempotencyKey);
    if(prior){assertFollowUpRequest(prior,item);return structuredClone(prior);}
    this.items.set(item.id,structuredClone(item));return structuredClone(item);
  }
  async updateIfCurrent(item:FollowUp,expected:string):Promise<FollowUp>{
    const prior=this.items.get(item.id);
    if(!prior||prior.tenantId!==item.tenantId)throw new Error('Missing scoped follow-up');
    assertCrmRevision(prior,expected);this.items.set(item.id,structuredClone(item));return structuredClone(item);
  }

  async listByTenant(tenantId: string): Promise<FollowUp[]> {
    return [...this.items.values()]
      .filter((item) => item.tenantId === tenantId)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .map((item) => structuredClone(item));
  }

  async findById(tenantId: string, id: string): Promise<FollowUp | null> {
    const item = this.items.get(id);
    return item?.tenantId === tenantId ? structuredClone(item) : null;
  }

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<FollowUp | null> {
    const found = [...this.items.values()].find((item) => item.tenantId === tenantId && item.idempotencyKey === idempotencyKey);
    return found ? structuredClone(found) : null;
  }

  async listDue(tenantId: string, dueBefore: string): Promise<FollowUp[]> {
    return [...this.items.values()]
      .filter((item) => item.tenantId === tenantId && ['SCHEDULED', 'RETRY'].includes(item.status) && item.scheduledAt <= dueBefore)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .map((item) => structuredClone(item));
  }

  async create(followUp: FollowUp): Promise<FollowUp> {
    this.items.set(followUp.id, structuredClone(followUp));
    return structuredClone(followUp);
  }

  async update(followUp: FollowUp): Promise<FollowUp> {
    this.items.set(followUp.id, structuredClone(followUp));
    return structuredClone(followUp);
  }
}
