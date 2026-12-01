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

### Licenciamento nativo C04 com FM Command

A [ADR-018](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md), D1–D4 aprovadas pelo
Diretor em 30/11/2026, define o contrato de escrita independente
`atendevendeia.command.license.apply.v1` e sua consulta de recibo. O Command
comprova liquidação e janela comercial; o Atende aplica somente plano T12
congelado, escopo autorizado e revisão/fingerprint esperados, em transação.
Credenciais C08 não concedem esta autoridade. Adoção exige aprovação específica;
licença não cria identidade, membership, unidade ou autonomia. Contrato estrito,
fixtures comuns e limites estão em `src/command/licenseContract.ts`. Operação
privada e dry-run: [runbook C04](RUNBOOK_COMMAND_C04_NATIVE_LICENSE.md).

### Conexão C08 com FM Command

O contrato `atendevendeia.command.read.v1` oferece leitura autenticada de saúde,
assinaturas locais e uso cognitivo persistido. A implementação em `src/command`
fica desabilitada por padrão, usa bindings privados por fonte/empresa/produto,
HMAC nos dois sentidos e reserva durável de nonce. Não substitui a autenticação
Firebase nem concede licença, quota ou autoridade financeira. A especificação
de bytes assinados, DTOs, limites e aceite está em
[COMMAND_C08_READ_INTEGRATION.md](COMMAND_C08_READ_INTEGRATION.md).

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

## T13.7 — central de atendimentos e operações comerciais

O painel administrativo usa sessão autenticada e OWNER/ADMIN. As escritas revalidam a membership na transação que modifica o domínio. Conversas e atividades legadas continuam no escopo canônico da empresa; uma unidade informada pela interface não cria autoridade sobre elas. Respostas anteriores são descartadas ao trocar empresa, unidade, conversa ou página.

As consultas paginadas de conversas, mensagens, follow-ups e recuperação usam `limit` de 1 a 50 e cursor vinculado à consulta e ao tenant (também à conversa no histórico). O cursor é uma posição, nunca uma credencial. A consulta Firestore continua filtrada pelo escopo autorizado. O painel usa páginas de 25 registros, com os clientes mínimos da página. Índices declarativos estão em `deploy/t13-activity.firestore-indexes.json`.

`POST /api/conversations/:id/handling` e PATCH da conversa exigem `expectedUpdatedAt`. `POST /:id/send` exige texto, a mesma revisão e `idempotencyKey`; destinatário, unidade e canal são derivados no servidor. Uma resposta humana requer conversa aberta/HUMAN. WEB registra o envio interno; WhatsApp exige inbox Evolution autenticada, mesma sessão, janela vigente, consentimento, exclusividade, flags e reserva de envio. A API genérica não aceita criar mensagens inbound nem conversas de provedor. Reserva, fence e auditoria impedem envio duplicado. Resultado incerto torna-se UNKNOWN/HANDOFF; reconsulta usa a mesma chave e nunca dispara novamente. Reserva expirada após interrupção também exige reconsulta explícita e nunca vira autorização para retransmitir.

`GET /api/conversations/:id/messages/:messageId/media` entrega somente asset interno privado com vínculo exato empresa/conversa/mensagem, hash e tipo verificados, sob leitura auditada e `no-store`. Não retorna referência de provedor, URL, segredo ou caminho interno. Referência opaca sem asset materializado fica indisponível. O contrato não adiciona download automático do provedor, upload público ou transcrição. A interface cria uma URL Blob temporária e a revoga na troca de contexto.

Follow-ups podem ser registrados, concluídos ou cancelados com revisão e vínculo; a conclusão registra o resultado informado, sem representar entrega de mensagem. A preparação humana de recuperação detecta fontes existentes e registra estratégia segundo plano/política. Ela não atesta consentimento nem autoriza envio. O comando governado RECOVERY_PREPARE e seu worker mantêm as verificações próprias de consentimento e prova canônica. Preparação não é envio nem aprovação fiscal ou financeira.

| Operação | Contrato de escrita e efeito |
|---|---|
| Catálogo genérico | POST exige `idempotencyKey`; PATCH exige `expectedUpdatedAt`. Omissão preserva opcionais, `null` limpa descrição/referência/preço; tipo e identidade são imutáveis. Criação/edição e auditoria são atômicas. |
| Orçamento | POST exige unidade explícita, cliente, itens do catálogo e chave idempotente. Valores e desconto são calculados no domínio. Plano, perfil, capability, membership e fontes são revalidados na transação. |
| Apresentação/aceite | `POST /api/quotes/:id/send` e `/accept` exigem `expectedVersion`. SENT registra apresentação; não entrega mensagem. ACCEPTED registra aceite humano; não cria cobrança. Versões são imutáveis. |
| Listagem de orçamentos | `GET /api/quotes?unitId=...&limit=25&cursor=...` retorna `{items,nextCursor}`. Unidade faz parte do cursor e da consulta. Orçamento legado sem vínculo de unidade permanece somente leitura. |
| Upsell/cross-sell | Sugestão usa item ativo, preço vigente, plano e política. Aprovação exige revisão. Atribuição exige pagamento CONFIRMED da mesma empresa e cliente, valor positivo em BRL e reserva transacional única por pagamento, inclusive comparação com registros anteriores ao índice. Não cria receita ou cobrança. |

## T13.7 — workspace fiscal multitenant

Um processo pode resolver vínculos privados independentes de empresa/unidade usando `atendevende.nfcore-workspace-bindings/v1`. Descoberta retorna somente as unidades do tenant autenticado; configuração local não concede grant no NFCore. Cada chamada remota relê o vínculo e a credencial e bloqueia remoção, expiração ou rotação no meio do comando. Não há fallback para credencial de outra unidade. Contrato, controles dos arquivos e ensaio de duas contas fiscais sintéticas estão em `NFCORE_MULTITENANT_WORKSPACE_RUNBOOK.md`.

O consumidor propõe cadastros/revisões; o NFCore é autoridade de aprovação. Preparação NF-e/NFC-e requer revisão aprovada e fonte atual. Reconsulta de PREPARED revalida a autoridade remota com chave HTTP distinta e exige replay da mesma referência, preservando o ACK histórico em caso de revogação. Serviços têm cadastro/classificação governados; preparação/transmissão NFS-e não é autorizada pelo pack sales. Nenhuma dessas operações equivale a emissão fiscal.

## T13.7 — política, aprovações e reconsulta de exceções

O painel de governança usa os contratos T07 existentes para política com CAS, aprovação vinculada a comando/hash/operador/versão/limite/prazo, revogação e execução de ORDER_STATUS, ORDER_DRAFT, ORDER_CONFIRM, PAYMENT_CREATE, PRODUCTION_RELEASE e RECOVERY_PREPARE. Não cria ferramentas, modos de autoridade ou permissões. Formulários usam registros atuais; a confirmação de pedido é escolhida no histórico e sua prova autenticada é novamente validada pelo servidor. Aprovação e execução são ações humanas distintas.

`GET /api/autonomy/units/:unitId/receipts/:key` consulta somente o recibo do mesmo ator humano, tenant e unidade. Não chama nenhum port de execução. Um marcador mínimo de incerteza na sessão do navegador guarda chave, ferramenta, hash, ator e referência de aprovação, sem payload do cliente. Somente recibo COMPLETED correspondente libera o marcador; ausência, RESERVED, REVIEW_REQUIRED ou resposta divergente mantêm o bloqueio. Essa reconsulta permite confirmar um resultado já gravado cuja resposta HTTP foi perdida, sem repetir a operação.

As solicitações pendentes de criação comercial, envio e follow-up preservam chave e payload em memória da instância autenticada do workspace, separados por membership/tenant/jornada/unidade/conversa. Trocar aba ou rota não gera outra solicitação; sair da sessão ou recarregar integralmente encerra essa memória. Isso não substitui os recibos e fences persistidos no servidor. Nenhum segredo é armazenado pelo frontend.
