import { RecoveryAction, RecoveryCandidate } from './model';

export interface RecoveryCandidateRepository {
  listByTenant(tenantId: string): Promise<RecoveryCandidate[]>;
  findById(tenantId: string, id: string): Promise<RecoveryCandidate | null>;
  findOpenByOpportunity(tenantId: string, opportunityId: string): Promise<RecoveryCandidate | null>;
  create(candidate: RecoveryCandidate): Promise<RecoveryCandidate>;
  update(candidate: RecoveryCandidate): Promise<RecoveryCandidate>;
  /** Production repositories atomically deduplicate a detected opportunity. */
  createOpenAtomic?(candidate: RecoveryCandidate): Promise<RecoveryCandidate | null>;
}

export interface RecoveryActionRepository {
  listByCandidate(tenantId: string, candidateId: string): Promise<RecoveryAction[]>;
  create(action: RecoveryAction): Promise<RecoveryAction>;
  /** Shared candidate/action transaction; in-memory contract doubles may omit. */
  prepareAtomic?(candidate: RecoveryCandidate, action: RecoveryAction): Promise<RecoveryAction>;
}
