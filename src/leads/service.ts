import {aiQuotaIdentity} from '../ai/quota';
import { randomUUID } from 'crypto';
import { AIRouterInterface } from '../ai/contracts';
import { ConversationRepository } from '../conversations/contracts';
import { CustomerRepository } from '../customers/contracts';
import { ApplicationError } from '../infrastructure/errors';
import {crmInput,crmId,definedFields,assertCrmRevision,nextCrmRevision} from '../infrastructure/crmWrites';
import { TenantContext } from '../types/contracts';
import { LeadRepository, OpportunityRepository } from './contracts';
import { FUNNEL_STAGES, FunnelStage, Lead, LeadCandidate, Opportunity } from './model';

function tenantId(context: TenantContext): string {
  const id = context.tenantId?.trim();
  if (!id) throw new ApplicationError({ category: 'FORBIDDEN', code: 'TENANT_CONTEXT_REQUIRED', message: 'Tenant context is required.' });
  return id;
}

function validStage(value: unknown): value is FunnelStage {
  return typeof value === 'string' && (FUNNEL_STAGES as readonly string[]).includes(value);
}

function optionalString(value: unknown, max = 500): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_AI_OUTPUT_INVALID', message: 'Lead intelligence output is invalid.' });
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_AI_OUTPUT_INVALID', message: 'Lead intelligence output is invalid.' });
  return normalized;
}

export function validateLeadCandidate(value: unknown): LeadCandidate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_AI_OUTPUT_INVALID', message: 'Lead intelligence output is invalid.' });
  }
  const raw = value as Record<string, unknown>;
  const confidence = raw.confidence === undefined ? undefined : raw.confidence;
  if (confidence !== undefined && (typeof confidence!=='number'||!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
    throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_AI_OUTPUT_INVALID', message: 'Lead intelligence output is invalid.' });
  }
  const budgetMinor = raw.budgetMinor === undefined ? undefined : raw.budgetMinor;
  if (budgetMinor !== undefined && (typeof budgetMinor!=='number'||!Number.isSafeInteger(budgetMinor) || budgetMinor < 0)) {
    throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_AI_OUTPUT_INVALID', message: 'Lead intelligence output is invalid.' });
  }
  return {
    interest: optionalString(raw.interest),
    purchaseIntent: optionalString(raw.purchaseIntent, 100),
    urgency: optionalString(raw.urgency, 100),
    budgetMinor,
    objection: optionalString(raw.objection),
    sentiment: optionalString(raw.sentiment, 100),
    nextAction: optionalString(raw.nextAction),
    confidence,
  };
}

const CANDIDATE_FIELDS=['interest','purchaseIntent','urgency','budgetMinor','objection','sentiment','nextAction','confidence'] as const;
function opportunityText(value:unknown,max:number):string|undefined{
 if(value===undefined||value==='')return undefined;
 if(typeof value!=='string'||value.trim().length>max)throw new ApplicationError({category:'VALIDATION',code:'CRM_INPUT_INVALID',message:'Invalid opportunity field.'});
 return value.trim()||undefined;
}
function opportunityTime(value:unknown):string|undefined{
 if(value===undefined)return undefined;
 if(typeof value!=='string'||!value.trim()||!Number.isFinite(Date.parse(value)))throw new ApplicationError({category:'VALIDATION',code:'OPPORTUNITY_NEXT_ACTION_AT_INVALID',message:'Opportunity next action timestamp is invalid.'});
 return new Date(value).toISOString();
}
function validateValue(value:unknown):void{
 if(value!==undefined&&(typeof value!=='number'||!Number.isSafeInteger(value)||value<0))throw new ApplicationError({category:'VALIDATION',code:'OPPORTUNITY_VALUE_INVALID',message:'Opportunity value is invalid.'});
}
export class LeadService {
  constructor(
    private readonly leads: LeadRepository,
    private readonly opportunities: OpportunityRepository,
    private readonly customers: CustomerRepository,
    private readonly conversations: ConversationRepository,
    private readonly ai?: AIRouterInterface,
  ) {}

  listLeads(context: TenantContext): Promise<Lead[]> {
    return this.leads.listByTenant(tenantId(context));
  }

  listOpportunities(context: TenantContext): Promise<Opportunity[]> {
    return this.opportunities.listByTenant(tenantId(context));
  }

  async getLead(context: TenantContext, id: string): Promise<Lead> {
    const lead = await this.leads.findById(tenantId(context), crmId(id));
    if (!lead) throw new ApplicationError({ category: 'NOT_FOUND', code: 'LEAD_NOT_FOUND', message: 'Lead not found.' });
    return lead;
  }

  async getOpportunity(context: TenantContext, id: string): Promise<Opportunity> {
    const opportunity = await this.opportunities.findById(tenantId(context), crmId(id));
    if (!opportunity) throw new ApplicationError({ category: 'NOT_FOUND', code: 'OPPORTUNITY_NOT_FOUND', message: 'Opportunity not found.' });
    return opportunity;
  }

  async createLead(context: TenantContext, input: { customerId: string; conversationId?: string; stage?: FunnelStage; candidate?: LeadCandidate }): Promise<Lead> {
    const tenant = tenantId(context);
    crmInput(input,['customerId','conversationId','stage','candidate']);
    const customerId = crmId(input.customerId);
    if (!customerId || !(await this.customers.findById(tenant, customerId))) {
      throw new ApplicationError({ category: 'NOT_FOUND', code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
    }
    const conversationId = input.conversationId===undefined||input.conversationId===''?undefined:crmId(input.conversationId);
    if (conversationId) {
      const conversation = await this.conversations.findById(tenant, conversationId);
      if (!conversation || conversation.customerId !== customerId) {
        throw new ApplicationError({ category: 'NOT_FOUND', code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found.' });
      }
    }
    const stage = input.stage === undefined ? 'NOVO' : input.stage;
    if (!validStage(stage)) throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_STAGE_INVALID', message: 'Lead stage is invalid.' });
    if(input.candidate!==undefined)crmInput(input.candidate,CANDIDATE_FIELDS);
    const candidate=input.candidate===undefined?{}:definedFields(validateLeadCandidate(input.candidate));
    const existing = await this.leads.findActiveByCustomer(tenant, customerId);
    if (existing) return existing;
    const now = new Date().toISOString();
    return this.leads.create(definedFields({ id: randomUUID(), tenantId: tenant, customerId, conversationId, stage, ...candidate, createdAt: now, updatedAt: now }));
  }

  async updateLead(context: TenantContext, id: string, input: Partial<Omit<Lead, 'id'|'tenantId'|'customerId'|'conversationId'|'createdAt'|'updatedAt'|'budgetMinor'>> & {expectedUpdatedAt?:string;budgetMinor?:number|null}): Promise<Lead> {
    crmInput(input,['stage','expectedUpdatedAt',...CANDIDATE_FIELDS]);
    const current = await this.getLead(context, id);
    assertCrmRevision(current,input.expectedUpdatedAt);
    if (input.stage !== undefined && !validStage(input.stage)) {
      throw new ApplicationError({ category: 'VALIDATION', code: 'LEAD_STAGE_INVALID', message: 'Lead stage is invalid.' });
    }
    const candidate = validateLeadCandidate({
      interest: input.interest,
      purchaseIntent: input.purchaseIntent,
      urgency: input.urgency,
      budgetMinor: input.budgetMinor===null?undefined:input.budgetMinor,
      objection: input.objection,
      sentiment: input.sentiment,
      nextAction: input.nextAction,
      confidence: input.confidence,
    });
    // PATCH changes only supplied fields. A stage-only edit must not erase
    // or resubmit commercial intelligence from an older browser snapshot.
    const patch=Object.fromEntries(CANDIDATE_FIELDS.filter(k=>Object.prototype.hasOwnProperty.call(input,k)).map(k=>[k,candidate[k]]));
    return this.leads.update(definedFields({ ...current, ...patch, ...(input.stage ? { stage: input.stage } : {}), updatedAt: nextCrmRevision(current) }),current);
  }

  async analyzeConversation(context: TenantContext, conversationId: string): Promise<LeadCandidate> {
    const tenant = tenantId(context);
    const conversation = await this.conversations.findById(tenant, conversationId.trim());
    if (!conversation) throw new ApplicationError({ category: 'NOT_FOUND', code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found.' });
    if (!this.ai) throw new ApplicationError({ category: 'PROVIDER', code: 'AI_ROUTER_UNAVAILABLE', message: 'AI service is unavailable.', retryable: true });
    const result = await this.ai.execute({
      tenantId: tenant,
      capability: 'LEAD_CLASSIFICATION',
      systemInstructions: 'Extract only supported commercial lead signals. Never invent price, product, budget or permission.',
      input: { conversationId: conversation.id, customerId: conversation.customerId },
      responseSchema: { interest: 'string?', purchaseIntent: 'string?', urgency: 'string?', budgetMinor: 'integer?', objection: 'string?', sentiment: 'string?', nextAction: 'string?', confidence: 'number 0..1?' },
      quotaScope:{operationId:aiQuotaIdentity('lead',context.userId??'',context.requestId,conversation.id)},
      metadata: { source: 'BLK-080_LEAD_INTELLIGENCE' },
    });
    if (!result.ok || !result.data) {
      throw new ApplicationError({ category: 'PROVIDER', code: result.error?.code || 'LEAD_AI_FAILED', message: 'Lead intelligence failed.', retryable: result.error?.retryable ?? true });
    }
    return validateLeadCandidate(result.data.structuredData);
  }

  async createOpportunity(context: TenantContext, input: { leadId: string; title?: string; estimatedValueMinor?: number; nextAction?: string; nextActionAt?: string }): Promise<Opportunity> {
    crmInput(input,['leadId','title','estimatedValueMinor','nextAction','nextActionAt']);
    const lead = await this.getLead(context, input.leadId);
    validateValue(input.estimatedValueMinor);
    const nextActionAt=opportunityTime(input.nextActionAt);
    const now = new Date().toISOString();
    return this.opportunities.create(definedFields({
      id: randomUUID(), tenantId: lead.tenantId, customerId: lead.customerId, leadId: lead.id,
      stage: lead.stage, title: opportunityText(input.title,160), estimatedValueMinor: input.estimatedValueMinor,
      currency: 'BRL', nextAction: opportunityText(input.nextAction,500) || lead.nextAction,
      nextActionAt, createdAt: now, updatedAt: now,
    }));
  }

  async updateOpportunity(context: TenantContext, id: string, input: { stage?: FunnelStage; title?: string|null; estimatedValueMinor?: number|null; nextAction?: string|null; nextActionAt?: string|null; lostReason?: string|null; expectedUpdatedAt?:string }): Promise<Opportunity> {
    crmInput(input,['stage','title','estimatedValueMinor','nextAction','nextActionAt','lostReason','expectedUpdatedAt']);
    const current = await this.getOpportunity(context, id);
    assertCrmRevision(current,input.expectedUpdatedAt);
    if (input.stage !== undefined && !validStage(input.stage)) throw new ApplicationError({ category: 'VALIDATION', code: 'OPPORTUNITY_STAGE_INVALID', message: 'Opportunity stage is invalid.' });
    validateValue(input.estimatedValueMinor===null?undefined:input.estimatedValueMinor);
    // Explicit null clears an optional administrative field. Omission and the
    // historical empty-string behavior retain it; identity/currency stay fixed.
    return this.opportunities.update(definedFields({
      ...current,stage:input.stage??current.stage,estimatedValueMinor:input.estimatedValueMinor===null?undefined:input.estimatedValueMinor??current.estimatedValueMinor,
      nextActionAt:input.nextActionAt===null?undefined:opportunityTime(input.nextActionAt)??current.nextActionAt,
      title:input.title===null?undefined:opportunityText(input.title,160)??current.title,
      nextAction:input.nextAction===null?undefined:opportunityText(input.nextAction,500)??current.nextAction,
      lostReason:input.lostReason===null?undefined:opportunityText(input.lostReason,500)??current.lostReason,updatedAt:nextCrmRevision(current)
    }),current);
  }
}
