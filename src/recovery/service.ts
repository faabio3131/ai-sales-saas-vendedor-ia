import { randomUUID } from 'crypto';
import { ApplicationError } from '../infrastructure/errors';
import { OpportunityRepository } from '../leads/contracts';
import { Opportunity } from '../leads/model';
import { PolicyEngine } from '../policies/policyEngine';
import { AutonomyMode, PolicyEngineInterface } from '../sales/contracts';
import { TenantContext } from '../types/contracts';
import { RecoveryActionRepository, RecoveryCandidateRepository } from './contracts';
import { RecoveryAction, RecoveryCandidate } from './model';
import {assertCrmRevision,nextCrmRevision} from '../infrastructure/crmWrites';

export interface RecoveryAutonomyResolver {
  resolve(tenantId: string): Promise<AutonomyMode>;
}

export class SafeRecoveryAutonomyResolver implements RecoveryAutonomyResolver {
  async resolve(): Promise<AutonomyMode> { return 'ASSIST'; }
}

function tenant(context: TenantContext): string {
  const id = context.tenantId?.trim();
  if (!id) throw new ApplicationError({ category: 'FORBIDDEN', code: 'TENANT_CONTEXT_REQUIRED', message: 'Tenant context is required.' });
  return id;
}

export function detectRecoverySignal(opportunity: Opportunity, now: Date): { reason: string; evidence: string[]; strategy: string } | null {
  if (opportunity.stage === 'FECHADO') return null;
  if (opportunity.stage === 'PERDIDO') {
    return {
      reason: 'LOST_OPPORTUNITY',
      evidence: [`stage:${opportunity.stage}`, ...(opportunity.lostReason ? [`lostReason:${opportunity.lostReason}`] : [])],
      strategy: 'Reabrir contato de forma contextual e validar se a necessidade ainda existe.',
    };
  }
  if (opportunity.stage === 'RECUPERACAO') {
    return { reason: 'RECOVERY_STAGE', evidence: ['stage:RECUPERACAO'], strategy: 'Retomar a negociação a partir do último contexto comercial conhecido.' };
  }
  if (opportunity.nextActionAt) {
    const due = new Date(opportunity.nextActionAt);
    if (!Number.isNaN(due.getTime()) && due.getTime() < now.getTime()) {
      return {
        reason: 'OVERDUE_NEXT_ACTION',
        evidence: [`nextActionAt:${due.toISOString()}`, `stage:${opportunity.stage}`],
        strategy: opportunity.nextAction?.trim() || 'Retomar contato e confirmar a próxima ação comercial.',
      };
    }
  }
  return null;
}

/** Shared preparation semantics. No sender or execution port exists here. */
export function buildRecoveryAction(candidate:RecoveryCandidate,id:string,reasonCode:string,approval:boolean,at:string):RecoveryAction{
 return {id,tenantId:candidate.tenantId,candidateId:candidate.id,customerId:candidate.customerId,opportunityId:candidate.opportunityId,
  strategy:candidate.strategy,policyReasonCode:reasonCode,requiresHumanApproval:approval,status:approval?'APPROVAL_REQUIRED':'PREPARED',createdAt:at,updatedAt:at};
}
export class RecoveryService {
  constructor(
    private readonly opportunities: OpportunityRepository,
    private readonly candidates: RecoveryCandidateRepository,
    private readonly actions: RecoveryActionRepository,
    private readonly policy: PolicyEngineInterface = new PolicyEngine(),
    private readonly autonomy: RecoveryAutonomyResolver = new SafeRecoveryAutonomyResolver(),
  ) {}

  async list(context: TenantContext): Promise<RecoveryCandidate[]> {
    return this.candidates.listByTenant(tenant(context));
  }

  // The administrative HTTP facade supplies operatorContext; the private
  // governed gateway retains its existing, separately verified authority.
  async detect(context: TenantContext, now = new Date(),operatorContext?:TenantContext): Promise<RecoveryCandidate[]> {
    const tenantId = tenant(context);
    const opportunities = await this.opportunities.listByTenant(tenantId);
    const created: RecoveryCandidate[] = [];
    for (const opportunity of opportunities) {
      const signal = detectRecoverySignal(opportunity, now);
      if (!signal) continue;
      if (await this.candidates.findOpenByOpportunity(tenantId, opportunity.id)) continue;
      const timestamp = now.toISOString();
      const candidate: RecoveryCandidate = {
        id: randomUUID(), tenantId, customerId: opportunity.customerId, opportunityId: opportunity.id,
        ...(opportunity.leadId ? {leadId: opportunity.leadId} : {}), reason: signal.reason, evidence: signal.evidence, strategy: signal.strategy,
        status: 'OPEN', detectedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
      };
      const saved = this.candidates.createOpenAtomic ? await this.candidates.createOpenAtomic(candidate,operatorContext) : await this.candidates.create(candidate);
      if(saved)created.push(saved);
    }
    return created;
  }

  async prepareAction(context: TenantContext, candidateId: string,expectedUpdatedAt?:string,operatorContext?:TenantContext): Promise<RecoveryAction> {
    const tenantId = tenant(context);
    const id = candidateId?.trim();
    if (!id) throw new ApplicationError({ category: 'VALIDATION', code: 'RECOVERY_CANDIDATE_ID_REQUIRED', message: 'Recovery candidate id is required.' });
    const candidate = await this.candidates.findById(tenantId, id);
    if (!candidate) throw new ApplicationError({ category: 'NOT_FOUND', code: 'RECOVERY_CANDIDATE_NOT_FOUND', message: 'Recovery candidate not found.' });
    assertCrmRevision(candidate,expectedUpdatedAt);
    if (candidate.status === 'RECOVERED' || candidate.status === 'DISMISSED') {
      throw new ApplicationError({ category: 'CONFLICT', code: 'RECOVERY_CANDIDATE_CLOSED', message: 'Recovery candidate is closed.' });
    }
    const existing = await this.actions.listByCandidate(tenantId, candidate.id);
    const active = existing.find(a => a.status === 'PREPARED' || a.status === 'APPROVAL_REQUIRED' || a.status === 'APPROVED');
    if (active) return active;

    const autonomyMode = await this.autonomy.resolve(tenantId);
    const evaluated = await this.policy.evaluate({ tenantId, action: 'RECOVER', autonomyMode });
    if (!evaluated.ok || !evaluated.data || !evaluated.data.allowed) {
      throw new ApplicationError({ category: 'FORBIDDEN', code: 'RECOVERY_POLICY_BLOCKED', message: 'Recovery action is not allowed by policy.' });
    }
    const timestamp = nextCrmRevision(candidate);
    const action = buildRecoveryAction(candidate, randomUUID(), evaluated.data.reasonCode, evaluated.data.requiresHumanApproval, timestamp);
    if(this.actions.prepareAtomic)return this.actions.prepareAtomic(candidate,action,operatorContext);
    const saved=await this.actions.create(action);
    await this.candidates.update({ ...candidate, status: 'ACTION_PREPARED', updatedAt: timestamp });
    return saved;
  }
}
