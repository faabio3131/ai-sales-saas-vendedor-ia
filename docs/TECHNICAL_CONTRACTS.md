# CONTRATOS TÉCNICOS E INTERFACES — v1.0

**Status:** CANÔNICO PARA IMPLEMENTAÇÃO — cópia operacional.

## Princípios
- domínio não conhece SDKs externos;
- adapters normalizam provedores;
- interfaces pequenas, explícitas e testáveis;
- resultados e erros tipados;
- toda operação multitenant recebe `TenantContext`/`tenantId` validado;
- IA não inventa preço, produto, desconto ou permissão.

## Base
```ts
interface TenantContext {
  tenantId: string;
  userId?: string;
  role?: string;
  requestId: string;
  correlationId?: string;
}

type AppErrorCategory =
  | 'VALIDATION' | 'AUTH' | 'FORBIDDEN' | 'NOT_FOUND'
  | 'CONFLICT' | 'PROVIDER' | 'RATE_LIMIT' | 'INTERNAL';

interface Result<T> {
  ok: boolean;
  data?: T;
  error?: {
    category: AppErrorCategory;
    code: string;
    message: string;
    retryable?: boolean;
  };
}
```

## Universal AI
Capabilities:
`FAST_CHAT | LEAD_CLASSIFICATION | DATA_EXTRACTION | GENERAL_REASONING | ADVANCED_REASONING | VISION | AUDIO | TOOL_USE`

```ts
interface AIRequest {
  tenantId: string;
  capability: string;
  systemInstructions?: string;
  input: unknown;
  context?: unknown;
  responseSchema?: unknown;
  tools?: unknown[];
  temperature?: number;
  maxOutputTokens?: number;
  metadata?: Record<string, unknown>;
}

interface AIResponse {
  content?: string;
  structuredData?: unknown;
  toolCalls?: unknown[];
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  estimatedCost?: number;
  finishReason?: string;
  error?: unknown;
}

interface AIProviderInterface {
  generate(input: AIRequest): Promise<Result<AIResponse>>;
  supports(capability: string): boolean;
  healthCheck(): Promise<Result<unknown>>;
}

interface AIRouterInterface {
  resolveProvider(capability: string): Promise<Result<string>>;
  execute(input: AIRequest): Promise<Result<AIResponse>>;
}
```

Regra: business/application nunca chama `GeminiAdapter` diretamente.

## Lead Intelligence
Entrada contém tenant, customer, conversation, mensagens recentes, memória e catálogo relevante. Resultado estruturado pode conter `customerName`, `interest`, `productIds`, `serviceIds`, `purchaseIntent`, `urgency`, `budget`, `objection`, `sentiment`, `nextAction`, `confidence`. Validar antes de mutar o domínio.

## Sales Engine
Ações normalizadas: `RESPOND`, `QUALIFY`, `FOLLOW_UP`, `CREATE_QUOTE`, `REQUEST_HUMAN`, `RECOVER`, `OFFER_UPSELL`, `OFFER_CROSS_SELL`, `CREATE_PAYMENT`, `NO_ACTION`.

Toda decisão sensível deve informar motivo e se exige aprovação humana.

## Policy Engine
Ações governadas: `SEND_FOLLOWUP`, `CREATE_QUOTE`, `OFFER_UPSELL`, `OFFER_CROSS_SELL`, `CREATE_PAYMENT`, `NEGOTIATE`, `APPLY_DISCOUNT`, `AUTO_SEND_MESSAGE`.

Saída deve indicar `allowed`, `requiresHumanApproval`, `reasonCode`, `effectiveLimits`.

## Feature Entitlements
Features: `AI_CHAT`, `CRM_AUTO`, `FOLLOW_UP`, `SALES_RECOVERY`, `QUOTE`, `UPSELL`, `CROSS_SELL`, `CART_RECOVERY`, `PAYMENTS`, `AUTONOMOUS_SALES`, `ADVANCED_ANALYTICS`.

Contrato central: `canUse()` e `getLimits()`. Plano e autonomia são dimensões diferentes.

## Channel
Mensagens inbound/outbound devem ser normalizadas. `ChannelInterface` expõe `sendMessage`, `normalizeInbound`, `validateWebhook`. Primeiro adapter: WhatsApp.

## Payment
Dinheiro em menor unidade monetária (`amountMinor`) e moeda inicialmente BRL.

`PaymentProviderInterface`: `createPix`, `createPaymentLink`, `createCheckout`, `getPaymentStatus`, `cancelPayment`, `refundPayment`, `validateWebhook`, `normalizeWebhook`.

`PaymentConfirmed` só após validação server-side. Webhooks devem possuir event id/deduplicação.

## Repositories
Todos os repositories são tenant-scoped salvo entidade global explicitamente autorizada.

Principais contratos:
- CustomerRepository;
- ConversationRepository;
- LeadRepository;
- OpportunityRepository;
- QuoteRepository;
- PaymentRepository;
- FollowUpRepository;
- AIActionRepository.

Firestore é adapter de persistência, não contrato do domínio.

## Jobs
`JobPayload` inclui jobId, tenantId, type, entityId, scheduledAt, attempt, correlationId e metadata. Handlers devem ser idempotentes quando repetição for possível.

## Eventos
`DomainEvent` inclui eventId, eventType, tenantId, aggregateType, aggregateId, occurredAt, version, correlationId, causationId opcional e payload. Publicação via `EventPublisherInterface`.

## Quotes
Itens e totais calculados deterministicamente pelo domínio. IA pode sugerir/interpretar, nunca calcular como fonte de verdade comercial.

## API Boundary
Frontend não executa chamadas sensíveis a provedores. Backend valida sessão, tenant, input e autorização. DTO externo não é entidade de domínio. Erros são sanitizados. Operações críticas carregam request/correlation/idempotency keys quando aplicável.

## Testes de contrato obrigatórios
- resposta normalizada de IA;
- normalização de canal;
- webhook de pagamento duplicado idempotente;
- isolamento tenant em repositories;
- policy bloqueando ação não autorizada;
- entitlement bloqueando feature;
- quote determinístico sem IA.

## Mudança de contrato
Executor não altera assinatura canônica apenas para facilitar implementação. Mudanças com impacto em arquitetura, produto, segurança, custo ou escopo exigem revisão e aprovação.

## Extensão Financeiro Horizontal — ADR aprovada em 30/11/2026

Novos compromissos comerciais devem persistir tenantId, unitId explícito validado por membership, perfil vigente, capability e entitlement, com vínculo imutável e versão monotônica. Novas cotações e respectivos itens são atômicos; pagamentos herdam o vínculo da cotação aceita, nunca do corpo isoladamente. Legados sem unidade comprovada permanecem não atribuídos. Recebimentos PSP, registros manuais, estornos e valores comerciais têm semânticas distintas. A projeção horizontal não substitui T05 até paridade e verificação. Operação integrada não implica dados externos verificados. Regras de acesso e gates de release existentes preservados.

## T13.7 — edição de campos CRM

PATCH de lead e oportunidade mantém `expectedUpdatedAt` para concorrência otimista no painel, omissão preserva campos; `null` explícito limpa orçamento de lead e campos opcionais administrativos de oportunidade (título, valor estimado, próxima ação, data e motivo de perda), sem alterar identidade, moeda ou vínculo. Valores são centavos inteiros seguros BRL. O painel exige data com fuso explícito e não altera confiança da classificação de IA. A política aprovada em 30/11/2026 consta em `PROPOSTA_ADR_T13_7_CRM_RBAC.md`. OWNER/ADMIN administram CRM, incluindo dashboard e decisão baseada em lead. Os papéis operacionais aprovados recebem DTO mínimo em GET /api/customers (ou view=directory para todos os papéis autorizados); view=food&unitId=... retorna apenas contato ativo autenticado Evolution da unidade para os papéis existentes de operação alimentar. A unidade da consulta não representa grant RBAC novo. PATCH administrativo de cliente/lead/oportunidade requer expectedUpdatedAt; memória legada GET retorna revision (null se ausente), PATCH exige expectedUpdatedAt igual à revisão ou null para criação atômica. T02 mantém contrato e consentimento próprios. HTTP 403 antes de consulta/mutação de domínio para papel negado; 400 para revisão ausente/inválida e 409 para conflito de revisão.
