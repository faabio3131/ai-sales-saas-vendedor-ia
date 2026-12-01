# ADR-018 — C04: entrega de licença nativa do Command ao AtendeVendeIA

**Data:** 30/11/2026 (America/Sao_Paulo).

**Estado:** `APROVADA — IMPLEMENTADA NA CANDIDATA — GATES NOS SHAS EXATOS`.

**Unidade do cronograma:** reconciliação C01–C03 e construção interna da C04 nativa. Não cria uma tarefa T14.

**Repositório consumidor:** `faabio3131/ai-sales-saas-vendedor-ia`.

**Contraparte comercial:** `faabio3131/FM-CONTROL-CENTER`.

**Decisão humana registrada para esta ADR:** D1–D4 aprovadas expressamente pelo Diretor Fábio nesta sessão em 30/11/2026, pela resposta **“sim aprovo”** à pergunta sobre implementar a C04 no AtendeVendeIA e na contraparte Command. Objeto do aceite: [PR #47](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/47), revisão `f7328026ddcc42cd24fc713a05ac4fbe7ba3964f` desta ADR. Este registro documenta a decisão recebida na conversa; não atribui ao Diretor um comentário GitHub inexistente.

O inventário de entrada e a decisão arquitetural estão concluídos. A implementação está nas candidatas dos dois projetos; a seção 10 descreve o contrato executável e os gates. A entrega interna exige a matriz aprovada e CI verde nos SHAs exatos, registrada nas PRs. As seções de inventário preservam a situação das bases anteriores para evitar reinterpretação histórica. Nenhuma seção constitui prova de runtime produtivo ou configuração real ativa.

## Conciliação dos trabalhos concorrentes antes da ativação

Durante a construção aprovada, o commit
[`3452fa46`](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/commit/3452fa46c132dff6c5643048947c6d5faef79565)
publicou na PR #47 um receptor limitado à primeira concessão paga. A contraparte
foi publicada no Command em
[`09a7f756`](https://github.com/faabio3131/FM-CONTROL-CENTER/commit/09a7f75677a5d133be99890c469fb1bdca88aac2),
PR #236. Esses commits permanecem ancestrais da entrega consolidada. A referência
histórica a D1–D4 ainda propostas naquela candidata não revoga o aceite expresso
registrado nesta sessão.

Os candidatos reutilizavam URLs e literais `.v1`, mas divergiam no escopo,
payload financeiro, assinatura de resposta e persistência. A consolidação escolhe
**um único contrato completo**, em `src/command/licenseContract.ts`, compartilhado
byte a byte com o Command. O receptor limitado `src/commandLicense/*` e suas
instruções operacionais foram substituídos; não há fallback por tentativa de parse,
router concorrente ou adaptação silenciosa de corpos já assinados.

| Contribuição publicada preservada | Forma final |
| --- | --- |
| Snapshot T12 dos quatro planos | Mesmos 1.061 bytes, versão `atendevendeia.t12.v1`, SHA-256 `b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918` |
| Leitura privada compartilhada com C08 | `src/infrastructure/privateControlFile.ts`, acrescida de rejeição a symlinks ancestrais |
| Autorização antes das leituras do tenant | Binding validado antes de assinatura, estado e inbox; revalidação por tentativa transacional |
| Testes de concorrência, revogação e catálogo | Portados para as suítes do receptor completo, com cenários reais de Firestore |
| Primeiro vetor de contrato | Fixture `superseded-first-paid.json` mantida apenas como prova negativa de incompatibilidade |
| Diagnóstico C01–C03 e proteção DNS/TLS no Command | Reaproveitados sem manter outro caminho de concessão |

A referência de origem final da assinatura é `source: COMMAND_C04` com `catalogRef`.
Os marcadores candidatos `commandCatalog`/`commandLicense`, referências órfãs ou
qualquer estado incompatível falham fechados. Não são tratados como registros
legados e não recebem conversão automática. Nenhuma configuração produtiva ou
migração de registros reais foi realizada nesta conciliação.

## 1. Problema e base verificada

A leitura C08/C07 permite ao Command observar a assinatura local e o consumo registrado. Não permite entregar uma licença. Hoje o Atende lê `subscriptions/{tenantId}` e aplica o catálogo T12, mas não há um fluxo runtime nativo que receba do Command uma concessão paga e a aplique atomicamente nesse documento.

| Base examinada | Evidência | Resultado observado |
| --- | --- | --- |
| Atende `1601c2c042f597e3aa49ed3b6046213dcf1a4404` | [PR #46](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/46) | C08/C07 integrado após T13.7/PR #44 |
| Atende, mesmo SHA | [Project Validation](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46544851637) | SUCCESS, 50/50 etapas |
| Atende, mesmo SHA | [Qualificação NFCore](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46544851630) | SUCCESS, 17/17 etapas |
| Command `3f784a698bdf15132fc6378af386fb6729ed70bf` | [PR #206](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/206) | Contraparte nativa de leitura integrada |

Essas evidências certificam seus escopos anteriores. Não são testes de C04, homologação comercial ou prova de configuração produtiva. Não foram consultados bancos de produção; o inventário abaixo verifica capacidades e lacunas do código, não a existência de clientes, produtos ou assinaturas reais reconciliados.

### 1.1 Fronteira de identidade

`atendevendeia` / `ATENDEVENDEIA` identifica este SaaS. `vendeatendeia` / `VENDEATENDEIA` identifica o Assistant Base/Core legado. Não são aliases. O contrato legado de planos e licenças do Assistant não pode ser ligado a este produto apenas trocando a URL.

O contrato [C08 do Atende](COMMAND_C08_READ_INTEGRATION.md) mantém a autoridade observada como `LOCAL_SUBSCRIPTION_SNAPSHOT` / `LOCAL_VALIDITY_ONLY`. O binding de leitura não concede autoridade para escrever assinatura, criar usuário ou alterar vigência. O [padrão genérico do Command](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/docs/architecture/FMCC_COMMAND_SAAS_INTEGRATION_STANDARD_DRAFT_2026-10-19.md) está marcado como design candidato e não constitui endpoint nativo implementado.

### 1.2 Por que esta decisão precisa ser explícita

[AGENTS.md](../AGENTS.md), [regras de autoridade](00_AUTHORITY_AND_EXECUTION_RULES.md), [System Design](SYSTEM_DESIGN.md) e [mudança de contrato](TECHNICAL_CONTRACTS.md) reservam ao Diretor alterações de autoridade comercial, arquitetura e segurança. Retomar o cronograma autoriza a reconciliação e a preparação da engenharia; não resolve por inferência quem pode substituir a fonte atual de direito, qual oferta compra qual entitlement ou como adotar assinaturas existentes.

HMAC, nonce, transação, ordenação, testes e organização dos adapters são decisões técnicas desta implementação. O aceite de autoridade comercial foi recebido para as quatro decisões da seção 3; não se pede nova aprovação para cada detalhe de engenharia.

## 2. Reconciliação C01–C03: reutilização e lacunas

| Área | Evidência existente | Uso proposto em C04 | Lacuna a fechar |
| --- | --- | --- | --- |
| C01 — identidade do produto | Registry nativo C08 com produto ativo e slug exato `atendevendeia` | Reutilizar o produto canônico existente | Validar o ID do produto no binding de escrita; não derivar do nome exibido |
| C02 — cliente e tenant consumidor | `billingCustomers` e `billingCustomerBindings` no Command | Reutilizar cliente e vínculo comercial | Provar correspondência com `tenants/{id}` já existente e sua identidade; identificador externo informado não basta |
| C03 — plano, assinatura e cobrança | `ProductBillingAuthorityService`, `PostgresProductBillingAuthorityRepository`, `billingSubscriptions`, `billingInvoices`, pagamentos | Command continua com o domínio financeiro/comercial | Criar mapping imutável para o catálogo T12 e derivação explícita da vigência; nenhum preço inventado |
| Assinatura consumida no Atende | `src/plans/model.ts`, `service.ts`, `firestoreRepository.ts` | Manter `subscriptions/{tenantId}` como projeção corrente de entitlement | Receptor transacional, revisão, origem, recibo, auditoria e adoção controlada |
| Leitura e transporte existentes | `src/command/*`, C08 do Command | Reutilizar padrões auditados de assinatura, escopo e proteção de rede | Contrato e chaves próprios para escrita; não ampliar silenciosamente C08 |
| Entrega durável | Outboxes IRON e Assistant legado no Command | Reutilizar o padrão de engenharia | Não existe outbox nativa Atende; exige adapter e migração próprios |

Fontes do Command: [serviço comercial](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/src/application/billing/product-billing-authority-service.ts), [repositório comercial](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/src/infrastructure/billing/postgres-product-billing-authority-repository.ts) e [schema de billing](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/src/infrastructure/db/billing-schema.ts), no SHA auditado acima.

### 2.1 Achados que condicionam a implementação

1. O `upsertPlan` genérico do Command pode alterar a oferta com o mesmo `planCode`; o tratamento imutável encontrado é específico de IRON. Um nome de plano mutável não é evidência suficiente do direito vendido ao cliente.
2. `billingSubscriptions` tem `paidThrough`; a fatura tem `periodEnd`. Isso não fornece, sozinho, uma política nativa aprovada de início de vigência do Atende. A implementação deve persistir a janela de direito com origem rastreável, sem assumir que a data de criação da fatura é o início contratado.
3. `FirestoreSubscriptionRepository.upsert()` usa `set(..., {merge:false})`; não tem CAS, inbox ou auditoria. A busca no snapshot não encontrou um chamador de produção que provisione ou renove a assinatura por esse método. `/api/plans` oferece consultas GET. `src/subscriptions/index.ts` é placeholder, não o domínio implementado.
4. `FeatureEntitlementService` exige `ACTIVE`, tenant correspondente e `periodStart <= agora < periodEnd`. Seus limites efetivos fazem merge de `effectiveLimits` com o catálogo. O ingresso novo precisa validar o snapshot; não pode aceitar limites arbitrários só porque o modelo possui esse campo.
5. O helper legado `isVendeAtendeProductSlug` aceita os dois slugs, mas não foram encontrados consumidores dele no snapshot do Command. O serviço ativo de catálogo Assistant usa o guard estrito `vendeatendeia`. Registrar como inconsistência latente a não reutilizar, sem afirmar concessão cruzada ativa.
6. Os arquivos de regras incluem um perfil server-only em `deploy/t13-server-only.firestore.rules`. Sua presença no Git não prova publicação de regras ou IAM reais. O Admin SDK depende dos controles server-side; uma nova coleção não deve ficar acessível pelo cliente.

Fontes locais: [modelo](../src/plans/model.ts), [catálogo](../src/plans/catalog.ts), [entitlements](../src/plans/service.ts), [persistência](../src/plans/firestoreRepository.ts), [rotas](../src/plans/routes.ts), [onboarding](../src/onboarding/firestoreRepository.ts), [regras declarativas](../deploy/t13-server-only.firestore.rules). O helper legado está em [assistant-consumption-plan.ts](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/src/domain/billing/assistant-consumption-plan.ts).

### 2.2 Catálogo preservado

| Plano T12 | Ações IA/mês | Follow-ups/mês | Recuperações/mês |
| --- | ---: | ---: | ---: |
| BASIC | 500 | 0 | 0 |
| STANDARD | 2.000 | 500 | 0 |
| PRO | 10.000 | 3.000 | 1.000 |
| PREMIUM | 50.000 | 15.000 | 5.000 |

As features continuam as de `src/plans/catalog.ts`; a tabela não substitui esse contrato. `PAYMENTS` começa em STANDARD. `AUTONOMOUS_SALES` no PREMIUM indica elegibilidade comercial e não ativa autonomia, permissões de usuário, canais ou operação real. Esses fatos já são canônicos e não são escolhas reabertas pela ADR.

## 3. Decisões D1–D4 aprovadas pelo Diretor

| ID | Decisão aprovada | Efeito da aprovação |
| --- | --- | --- |
| D1 — fonte de licença | Command autoriza a entrega de licença **paga e canonicamente liquidada**; Atende valida o comando e aplica o entitlement local. A primeira versão não cria trials, gratuidades ou concessões administrativas. | Autoriza construir o novo caminho de escrita, com identidade nativa própria, separado da leitura C08 |
| D2 — oferta e direito imutáveis | Cada revisão de oferta comercial aponta explicitamente para uma versão/hash do catálogo T12 e um dos quatro planos existentes. Preço, moeda e periodicidade ficam no Command. | Impede que editar o cadastro comercial ou publicar outro catálogo mude silenciosamente direitos já concedidos |
| D3 — vigência explícita | Entregar início e fim do direito derivados do contrato comercial persistido. Sem “30 dias a partir do recebimento”, carência, prorrata ou renovação implícitas. C04 admite ativação e extensão paga do mesmo plano, sem encurtar o período corrente. | Define a janela aceita pelo consumidor; automação de cobrança, troca de plano, suspensão e cancelamento dependem de C06 |
| D4 — adoção de registros atuais | Não converter assinaturas locais em Command em massa. Primeira vinculação com registro existente exige adoção específica, identidade comprovada e fingerprint esperado; divergência preserva o registro e bloqueia a entrega. | Evita sobrescrever uma assinatura existente ou atribuir-lhe pagamento/origem não comprovados |

**Pacote de aceite recebido:** D1–D4 aprovadas para construção interna C04 nos dois repositórios, preservando o catálogo T12 e as fronteiras existentes. O aceite e a revisão aprovada estão identificados no início desta ADR. Aprovação de arquitetura não constitui, por si só, autorização de cadastro real, pagamento, implantação ou ativação; merge segue a autorização aplicável e seus gates de engenharia.

## 4. Identidade, mapping e adoção aprovados

### 4.1 Binding de escrita independente

O binding nativo de licença associa explicitamente: organização Command, produto nativo, fonte emissora, customer, customer binding, assinatura comercial e tenant local existente. Nenhum desses IDs pode ser inferido de outro, de um e-mail ou de um slug aproximado. A relação deve ser única e auditada; duas assinaturas comerciais não podem concorrer pela mesma projeção corrente sem uma transição aprovada.

O controle possui uma permissão específica de entrega e consulta de recibo, com chaves independentes de C08. O registro privado de chaves autentica a origem; um binding versionado no Firestore autoriza a escrita no tenant. Sua versão, estado e geração/key IDs autorizados são lidos na mesma transação que aplica a licença, para que revogação do binding ou de uma chave concorra de forma segura com a aplicação. O procedimento de revogação deve atualizar esse controle transacional; remover somente um arquivo de chave não é prova de cancelamento de requisições já autenticadas. Body ou header não criam bindings.

Provisionar ou revogar esse binding exige procedimento administrativo restrito, auditado e com expectativa de versão. A V1 não adiciona um endpoint público de autoaprovação de vínculo. A implementação deve oferecer fixtures e validação local sem depender de cadastro real.

### 4.2 Snapshot de oferta e de catálogo

O mapping imutável contém `mapping_id`, `mapping_revision`, IDs comerciais, código/revisão da oferta, plano T12, versão do catálogo e digest SHA-256. Sua publicação exige validação de identidade e unicidade no Command. Mudança da oferta ou dos direitos cria uma revisão nova; uma fatura/entrega referencia a revisão efetivamente contratada, não o cadastro mutável atual.

A primeira versão do catálogo congelado deve ser uma reprodução verificável de `src/plans/catalog.ts`, sem alterar features ou limites. O digest usa bytes de uma serialização canônica definida no contrato e fixtures iguais nos dois projetos. A ordem de propriedades/arrays não pode produzir duas interpretações do mesmo snapshot.

O consumidor valida uma versão local aprovada; não aceita features ou limites enviados livremente. A assinatura gerida pelo Command deve carregar uma referência explícita ao catálogo imutável. `FeatureEntitlementService` e todos os leitores diretos de plano devem resolver essa referência: incluir o T12, o envio em `src/channels/evolutionAttendanceStore.ts` e a observação em `src/command/readModel.ts`. Inventariar todos os usos de `getPlanDefinition` e leituras de `subscriptions` antes de fechar a implementação. Conferir o hash apenas na entrada e depois usar o catálogo mutável por `planCode` seria insuficiente. Referência desconhecida ou inválida falha fechada.

Assinaturas locais anteriores permanecem no comportamento atual até adoção explícita. A nova licença usa os limites canônicos do plano. Uma assinatura anterior com `effectiveLimits` divergentes não é normalizada nem perde direitos automaticamente; sua adoção fica bloqueada para reconciliação específica. Não introduzir ofertas personalizadas por inferência.

### 4.3 Primeira vinculação

- Sem assinatura local: tenant e binding válidos, `expected_revision = 0`, fingerprint esperado `null`; a transação comprova ausência antes de criar.
- Com assinatura local sem origem Command: requer registro de adoção aprovado para o tenant, assinatura comercial, mapping e fingerprint exatos. Ler e validar esse registro, sua versão/estado e seu consumo na mesma transação da aplicação; uma aprovação consultada somente antes da transação é insuficiente. Preservar ID e `createdAt` locais. C04 só adota assinatura `ACTIVE` e atualmente vigente, com o mesmo plano, limites canônicos e janela coberta pelo direito comprovado, sem reduzir o direito corrente. Registro inativo, fora de vigência ou incompatível exige reconciliação/transição específica de C06. Adoção não é atalho para reativação, troca de plano ou invenção de histórico de pagamentos.
- Com assinatura já gerida pelo Command: conferir licença, IDs comerciais, revisão e fingerprint da projeção corrente. Mudança externa ou conflito interrompe a aplicação.
- Mudança de fonte, tenant, produto, customer ou assinatura comercial não é renovação. Exige transição específica; esta ADR não autoriza reatribuição silenciosa.

O fingerprint de adoção/projeção deve cobrir todos os campos reconhecidos da assinatura e a referência de catálogo/origem. Campos inesperados exigem reconciliação, não descarte por `merge:false`. Codificação e normalização serão determinísticas nos fixtures do contrato.

## 5. Protocolo C04 nativo

### 5.1 Rotas e envelope

Rotas implementadas, desabilitadas por padrão:

- `POST /internal/v1/command/licenses/apply`: entrega de uma revisão de licença paga.
- `POST /internal/v1/command/licenses/receipt`: consulta autenticada da tentativa exata, sem mutação da assinatura.

Método/caminho exatos, sem query string, JSON UTF-8, sem compressão, no máximo 16 KiB por requisição e resposta. Parser estrito rejeita campos desconhecidos, chaves duplicadas, tipos ambíguos e strings de IDs fora dos limites. Usar uma única chamada por licença; não há batch multitenant.

| Campo lógico do `apply` | Regra do contrato |
| --- | --- |
| `schema_version` | Literal `atendevendeia.command.license.apply.v1` |
| `product_code` | Literal `ATENDEVENDEIA` |
| `command_id` | UUID estável da operação; idempotência de negócio, preservado em retries |
| `scope` | Organização, produto, source, customer, customer binding, assinatura comercial e tenant local; todos conferidos com o binding autorizado |
| `license_id` | Identidade estável da licença; não substitui IDs comerciais ou locais |
| `revision`, `expected_revision` | Inteiros seguros; primeira revisão 1/0; uma aplicação nova requer exatamente a sucessora da revisão atual |
| `expected_projection_sha256` | Digest esperado da assinatura corrente; `null` apenas para ausência comprovada |
| `plan_binding` | ID/revisão do mapping, oferta/revisão comercial, plano T12, versão/hash do catálogo local aprovado |
| `period_start`, `period_end` | UTC RFC3339 com milissegundos, `start < end`; origem comercial persistida e rastreável |
| `settlement_reference` | Referência opaca à decisão financeira canônica e à fatura, conferida no Command; não contém credenciais ou dados do pagador |
| `adoption_reference` | `null` para vínculo novo ou já gerido; referência aprovada exata quando adota registro local existente |

O corpo não permite `status`, `features`, `effectiveLimits`, `role`, usuário ou grants arbitrários. Uma aplicação admitida projeta somente `ACTIVE` com o plano e janela validados. Os estados locais `PAST_DUE`, `CANCELLED`, `EXPIRED` continuam existentes, mas não são comandados por este contrato C04.

### 5.2 Autenticação, antirreplay e rede

Reutilizar a disciplina auditada do C08: HMAC-SHA256 com comparação em tempo constante, hash dos bytes exatos do body, tenant/produto/source/key ID e geração nos cabeçalhos, timestamp Unix em segundos, tolerância de 300 s no passado e 30 s no futuro, nonce aleatório de 128 bits, retenção durável contra replay. Domínios separados `ATENDEVENDEIA-COMMAND-LICENSE-APPLY-V1`, `ATENDEVENDEIA-COMMAND-LICENSE-RECEIPT-V1` e respectivos domínios de resposta.

A string assinada segue a mesma ordem do contrato C08: domínio, método, caminho, organização, produto, source, key ID, geração decimal canônica, timestamp, nonce e SHA-256 do corpo, separados por LF. Cada rota tem seu domínio; credenciais C08 não são admitidas. A resposta assina domínio próprio, nonce da requisição, status HTTP e hash dos bytes da resposta. O sender verifica assinatura, scope, comando e digest antes de interpretar resultado.

HTTPS com origem exata permitida, TLS normal, sem redirects, limite de bytes e deadline total. Chaves em arquivos privados, sem symlinks finais ou ancestrais, fora do Git e dos logs; validar/reler configuração como no C08. Autenticação precede consulta de domínio. Nonce identifica tentativa de transporte; nova tentativa usa novo nonce e conserva `command_id` e body de negócio. Rotação de chave não reinicia idempotência, revisão ou escopo da licença.

Além do antirreplay, o binding de escrita versionado da seção 4 deve ser validado dentro da transação. Desligar/revogar o binding não depende de aguardar expiração de nonce. ACK armazenado não pode ser exposto a uma origem revogada.

### 5.3 Regras de vigência aprovadas

O recebimento não começa nem estende o período por conta própria. Na primeira aplicação, `period_start <= agora < period_end`. Uma janela futura não é aplicada antecipadamente; a preparação atual exige uma janela vigente e não introduz agendamento implícito de concessão. Uma janela já expirada é rejeitada e não cria carência.

Para uma nova operação de extensão, a transação exige assinatura já gerida pelo Command, `status === ACTIVE` e `periodStart <= agora < periodEnd` da projeção **corrente**, além do mesmo plano/mapping. O novo fim deve ser explicitamente autorizado e posterior ao atual, com cobertura financeira contígua comprovada, com o início da janela nova paga exatamente igual ao fim anterior, sem reduzir ou interromper o direito já concedido. O consumidor conserva o início vigente. Um novo período com lacuna, uma troca de plano/mapping, redução, suspensão, cancelamento ou reativação exige política C06 específica. Uma projeção com período encerrado requer reativação C06 mesmo que seu status persistido ainda seja `ACTIVE`; não se permite contornar isso com uma extensão retroativa. Nenhum retry calcula datas novas. Duplicatas já aplicadas seguem o ramo de recibo histórico da seção 6.1.

A outbox deve manter o período original comprovado e a projeção solicitada, quando uma extensão acumula janelas contíguas, para que o histórico permaneça auditável. A regra financeira que produz a janela deve ser explícita e testada no Command; `paidThrough` ou a hora do webhook, isoladamente, não a inventam.

## 6. Persistência e entrega confiável

### 6.1 Transação no consumidor

Preservar `subscriptions/{tenantId}` como documento de entitlement corrente. Estruturas auxiliares propostas: `commandLicenseBindings` (autorização versionada), `commandLicenseAdoptions` (autorizações de adoção específicas e consumíveis), `commandLicenseInbox` (recibo por operação), `commandLicenseState` (revisão/origem/fingerprint, sem catálogo paralelo), `commandLicenseAudit` e `commandLicenseNonces`.

Após autenticação/antirreplay, uma transação Firestore deve:

1. Ler tenant canônico, binding de escrita, recibo da operação, estado de entrega e assinatura corrente.
2. Validar a autorização atual, versão/estado do binding e o escopo completo da requisição e do eventual recibo. A origem revogada não consulta recibos.
3. Para recibo existente com o mesmo hash de negócio e escopo, devolver o resultado persistido sem reescrever assinatura. O mesmo ID com outro hash é conflito. O hash de negócio é o hash dos bytes imutáveis do corpo; o sender persiste esses bytes e não os reserializa em retries.
4. Somente para operação nova, validar mapping/catálogo, adoção, vigência, revisão e fingerprint. Ler a autorização específica de adoção quando necessária e registrar seu consumo atomicamente. Gravar assinatura, estado de origem/revisão, recibo e auditoria na mesma transação. Nenhuma escrita parcial é sucesso.
5. Responder somente após commit confirmado; assinar a resposta para a tentativa atual. IDs/timestamps locais existentes são preservados conforme adoção; novos são gerados de forma determinística ou antes de uma transação que possa repetir.

Uma operação já aplicada continua reconhecível após outra revisão ou o fim da vigência histórica. Precondições de uma aplicação nova — revisão corrente, fingerprint, janela ativa e mapping ainda disponível para concessões novas — não invalidam o recibo exato. A autorização atual continua obrigatória. O ACK distingue a aplicação histórica da operação da revisão corrente; não reaplica uma licença antiga.

Recibos e estado de ordenação não usam TTL de nonce. Perder um recibo não pode reabrir o direito de aplicar uma operação velha. Qualquer compactação futura exige outra política explícita. Rejeições autenticadas são auditáveis, sem divulgar assinaturas de outro tenant. Não criar uma segunda fonte autoritativa de assinatura nem usar o `upsert` não transacional como atalho.

### 6.2 Outbox no Command

Uma transação PostgreSQL admite a entrega somente após validar produto nativo, vínculo de cliente, assinatura/fatura, pagamento canonicamente reconciliado, janela comercial e mapping imutável. Persiste comando, body/digest imutáveis, IDs de correlação e outbox no mesmo commit. A mesma evidência financeira/operação não pode originar duas concessões.

Worker com claim por CAS, lease e fence, revalidação financeira e do vínculo antes da rede, orçamento de tentativas e backoff limitado. Flags de entrega começam desligadas. O término do lease não autoriza gerar outro comando de negócio. IDs e payload permanecem estáveis mesmo em timeout ou reinício.

Estados mínimos de entrega: pendente, em processamento, aplicada, resultado incerto e bloqueada para reconciliação. Separar entrega aplicada, validade comercial e situação financeira. Um ACK atesta o que foi persistido no consumidor; não atesta go-live ou ausência de posterior estorno.

Não existe transação distribuída atômica entre PostgreSQL, rede e Firestore. Uma alteração financeira durante a rede deve ser registrada e reconciliada; não declarar garantia de rollback remoto. A ação comercial posterior pertence à política C06, sem apagar o recibo histórico da aplicação.

### 6.3 ACK e resultado incerto

O recibo assinado identifica schema, escopo, `command_id`, hash de negócio, licença/revisão aplicada, horário de commit e fingerprint aplicado. A consulta também retorna a revisão/fingerprint correntes, ou conflito de integridade, sem PII. Aplicação histórica e estado atual são campos distintos.

`APPLIED` e `ALREADY_APPLIED` exigem o recibo durável exato. `NOT_FOUND` na consulta significa somente ausência observada naquele instante; uma requisição anterior ainda pode estar em trânsito. Timeout, resposta truncada, assinatura inválida ou falta de ACK tornam o resultado incerto, nunca sucesso presumido nem rejeição definitiva.

Reconciliar a tentativa exata. Se uma repetição for admissível após revalidar vínculo/autoridade financeira, reenviar somente o mesmo comando e bytes com novo nonce; inbox e CAS tornam essa repetição sem novo efeito. Não criar um novo ID para escapar de conflito. Conflito de hash, revisão, fingerprint, binding ou mapping exige bloqueio e análise; uma operação mais nova não deve ultrapassar uma aplicação de resultado ainda desconhecido.

Erros distinguem payload inválido, autenticação negada, domínio desabilitado, conflito de precondição e indisponibilidade temporária. Os DTOs e códigos finais devem ser congelados em fixtures compartilhadas antes dos adapters; mensagens são sanitizadas. Não interpretar um HTTP 200 sem assinatura/recibo válidos como licença concedida.

## 7. Fronteiras preservadas e cobertura futura

| Fronteira | Comportamento obrigatório |
| --- | --- |
| Usuários e tenants | Licença não cria tenant, membership, sessão, role ou permissão humana |
| Onboarding e unidades | Onboarding T12 continua exigindo OWNER/ADMIN e assinatura válida; não ativa unidade/capability grant por receber uma licença |
| Autonomia e ferramentas | Plano elegível não ativa política de autonomia, Tool Gateway, WhatsApp, PSP ou emissão fiscal |
| Finanças | Command trata FM→cliente do SaaS; pagamentos da loja→consumidor continuam em seu domínio próprio |
| C08/C07 | Readback continua observação local; não vira ACK C04 nem prova de cobrança |
| C05 | Contagem observada não é reserva/enforcement. `UsageService.increment()` atual não é transacional; a entrega C04 não certifica correção dessa corrida |
| C06 | Expiração já barra novas operações T12, preservando conclusão/cancelamento/reconciliação existentes. Compatibilidade de unidades T01–T11 não permite afirmar bloqueio universal do legado |
| Produção | Código e fixtures não publicam regras, configuram IAM ou ativam conexões reais |

Referências: [T12 System Design](T12_MULTISECTOR_SYSTEM_DESIGN.md), [serviço de planos](../src/plans/service.ts), [capabilities](../src/capabilities/firestoreRepository.ts), [BLK-170](blocks/BLK-170_CLOSURE.md). C05 e C06 exigem suas unidades completas; C04 não as declara encerradas.

## 8. Plano de implementação aprovado

1. Registrar o aceite D1–D4, congelar a revisão contratual e reconciliar novamente os SHAs dos dois projetos. Preservar o trabalho paralelo no Command; atribuir a contraparte explicitamente ao executor responsável.
2. Definir fixtures comuns e tipos/parser estritos, snapshot versionado T12 e sua resolução nos leitores existentes. Inventariar migração/adaptação dos consumidores diretos de assinatura.
3. Implementar mapping/validação comercial, outbox e sender nativos no Command, sem reutilizar identidade/endpoint Assistant e sem duplicar billing.
4. Implementar binding de escrita, receptor, transação, recibo/readback e auditoria no Atende. Migrar/adotar somente fixtures na construção; oferecer dry-run para reconciliação futura.
5. Executar contrato cruzado real entre os adapters, PostgreSQL descartável e Firestore Emulator, incluindo falhas de rede, concorrência e reinício. Mock isolado não encerra a integração.
6. Fechar regressão, segurança, build/typecheck, revisão e CI do SHA exato de ambas as candidatas. Uma PR consolidada de engenharia por repositório; não fragmentar C04 em entregas declaradas completas por conveniência.
7. Registrar merge autorizado e gates pós-merge quando realizados. Certificação independente integral Claude Code continua reservada ao fim da construção V1.0.

## 9. Matriz de aceite obrigatório da implementação C04

**Matriz obrigatória da C04 aprovada.** Os casos foram implementados nas suítes relacionadas na seção 10; seu aceite depende dos gates cumulativos do par final de SHAs registrados nas PRs. Testes antigos de C08/T12 continuam sendo regressão e não substituem essa evidência C04.

| Caso | Evidência exigida |
| --- | --- |
| Produto nativo e legado | Rejeitar `VENDEATENDEIA`, alias, produto inativo e ID divergente; zero escrita de assinatura |
| Dois tenants independentes | Rejeitar troca de tenant, customer, assinatura, binding ou source; nenhuma consulta/resposta cruzada |
| Autorização separada | Chave C08, binding só de leitura, binding revogado/expirado e flag OFF não concedem licença |
| Parser e assinatura | Corpo adulterado, chave duplicada, schema desconhecido, HMAC incorreto, replay, relógio fora da janela e excesso de bytes falham fechados |
| Snapshot imutável | Mapping desconhecido/mutável, catálogo/hash incompatível e limites injetados são rejeitados; deploy de catálogo novo não muda concessão antiga |
| Liquidação | Webhook isolado, conta sandbox, fatura pendente, vínculo divergente e revisão comercial não congelada não criam outbox elegível |
| Vigência | Datas inválidas, janela futura/expirada, redução e lacuna não ativam; nenhuma extensão calculada a partir do recebimento; `ACTIVE` com período encerrado não reativa por extensão retroativa |
| Adoção | Sem autorização ou fingerprint incorreto preserva assinatura local; autorização e consumo são transacionais; adoção não reativa assinatura local inativa/expirada; caso válido mantém IDs/histórico e não inventa pagamentos |
| Idempotência | Duplicatas concorrentes com mesmo ID/body produzem um efeito; mesmo ID/body diferente gera conflito |
| Recibo histórico | Retry após expiração, revisão posterior ou consumo da adoção retorna o recibo exato sem novas escritas de assinatura; autorização atual segue obrigatória |
| Revisão | Ordem invertida, salto, revisão antiga e troca de origem não sobrescrevem; recibo histórico segue reconhecido |
| Atomicidade | Falha induzida antes/depois do commit comprova ausência de assinatura sem recibo ou recibo sem assinatura aplicada |
| Concorrência de revogação | Mudança da versão do binding durante aplicação impede commit sob autorização antiga |
| Resultado incerto | Perda de ACK e reinício reconciliam a operação exata; `NOT_FOUND` não autoriza novo comando cego |
| Resposta | Assinatura/escopo/comando/digest inválidos não concluem outbox; recibo histórico não é confundido com direito vigente |
| Regressão T12 | Quatro planos, features, limites, onboarding, compatibilidade e cleanup de obrigações preservados |
| Fronteiras humanas | Licença não cria membership, role, unidade, canal ou autonomia |
| Regras declarativas | Perfil server-only preservado; testes de negação em `subscriptions` e novas coleções privadas para cliente anônimo e Firebase autenticado sem privilégios administrativos; não alegar implantação real |
| Integração cruzada | Sender Command e receptor Atende executados com DBs descartáveis, duas identidades e fixtures compartilhadas |
| Gates | Build, typecheck, segurança e CI cumulativa do SHA exato nos dois projetos; nenhuma redução de gates |

## 10. Implementação e evidência da candidata

A aprovação humana refere-se à revisão documental `f7328026` da PR #47; a implementação posterior não reabre D1–D4. O código foi construído sobre Atende `1601c2c042f597e3aa49ed3b6046213dcf1a4404` e Command `3f784a698bdf15132fc6378af386fb6729ed70bf`. Os commits paralelos `3452fa46` (Atende) e `09a7f756` (Command) foram reconciliados conforme a seção inicial, preservando histórico e contribuições úteis.

### 10.1 Contrato executável

| Fronteira | Implementação |
| --- | --- |
| Tipos, JSON e HMAC | `src/command/licenseContract.ts`, idêntico byte a byte à cópia do Command; fixtures `tests/fixtures/command-license-v1/golden.json` geradas independentemente com Python |
| Catálogo congelado | `atendevendeia.t12.v1`, SHA-256 `b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918`; JSON canônico com objetos ordenados, arrays na ordem congelada e sem newline final |
| Projeção corrente | `subscriptions/{tenantId}` com `source: COMMAND_C04` e `catalogRef`; todos os leitores de entitlement usam a referência congelada |
| Transação Firestore | `commandLicenseBindings`, `commandLicenseAdoptions`, `commandLicenseState`, `commandLicenseInbox`, `commandLicenseAudit`; assinatura, recibo, revisão e consumo da adoção no mesmo commit |
| Nonce | `commandLicenseNonces`, reserva persistida; namespace por organização/produto/source/keyId, preservado ao mudar geração da mesma chave |
| Administração privada | `scripts/commandLicenseAdmin.ts`, manifesto estrito de alvo/operador/aprovação/versão, dry-run padrão; apply exige flag dedicada; sem endpoint público |
| Command | Mapping imutável, decisão/prova comercial, binding nativo e outbox; migração `0028_atende_native_license_consolidation`, preservando a 0027 publicada; reutiliza billing e o cliente Asaas nativo validado |
| Operação administrativa Command | `/dashboard/products/[productId]/billing/licenses`, API de licenças e cadastro de fonte nativa; organização FM, RBAC e confirmação por senha |
| Teste integrado | Fixture HTTPS deste repositório e `scripts/atendevendeia-license-cross-runtime.mjs` no Command, com PostgreSQL descartável e Firestore Emulator reais |

O corpo máximo e a resposta máxima são 16 KiB. JSON exige UTF-8 válido, rejeita chaves duplicadas, campos extras, coerção de enum, datas não canônicas e profundidade acima de 12. O nonce tem 16 bytes aleatórios em 32 caracteres hexadecimais. A assinatura vincula método, rota, organização/produto/source/keyId, geração, timestamp, nonce e SHA-256 dos bytes imutáveis; o ACK vincula domínio, nonce, status e bytes da resposta. A janela aceita até 300 segundos no passado e 30 no futuro.

Arquivos privados são delimitados, sem aliases/hardlinks, de propriedade do processo, modo 0400/0600. A configuração C04 não reutiliza key ID, caminho ou segredo presente no registro C08 configurado, inclusive em perfil de leitura desligado. A geração é obrigatória no cabeçalho x-fm-command-generation, integra o HMAC e deve coincidir com a autoridade privada e transacional. Envelopes de gerações anteriores falham fechados, inclusive quando o nonce ainda não foi consumido; o namespace de nonce permanece estável. Revalidar a chave antes do domínio e antes de responder não cria uma transação distribuída com o arquivo; falha depois do commit mantém resultado incerto, resolvido pelo recibo.

### 10.2 Recuperação sem comando novo

O Command usa lease/CAS e revalida autoridade e liquidação antes da rede. São admitidas no máximo três tentativas de aplicação e doze consultas de recibo por comando, com espera persistida de 30 segundos, exponencial e limitada a 300 segundos. Um resultado `NOT_FOUND` assinado conserva `unknown`; não autoriza nova concessão nem reset dos contadores.

A ação administrativa `retry_exact` exige recibo de ausência recente, estado corrente compatível, uma **nova revisão de prova** por GET canônico depois dessa consulta, vigência/vínculos/mapping válidos, orçamento e espera cumpridos. Reenvia o mesmo ID e os mesmos bytes com novo nonce. Comparar só timestamps não comprovaria a nova verificação no mesmo milissegundo; a revisão de prova é monotônica no banco. O worker não repete resultado incerto automaticamente.

A aplicação histórica e a projeção atual continuam separadas. Um estorno durante a rede preserva o recibo e registra necessidade de revisão; uma divergência local preserva a evidência da aplicação e bloqueia extensão. Nenhum deles é tratado como rollback remoto ou autorização de suspensão C06.

### 10.3 Gates reproduzíveis

| Gate | Evidência executável |
| --- | --- |
| Protocolo/segurança | `tests/commandLicenseProtocol.test.ts`, `tests/commandLicenseRouter.test.ts`; vetor independente, replay após rotação, C08 separado, assinatura/escopo, limites e deadlines |
| Domínio e adoção | `tests/commandLicenseDomain.test.ts`, `tests/commandLicenseAdmin.test.ts` |
| Firestore real | `tests/commandLicenseFirestore.test.ts` no harness canônico; concorrência, CAS, rollback, recibo histórico e CLI dry-run/apply |
| Regras de cliente | `tests/t13FirestoreRulesEmulator.test.ts`; negação anônima e cliente Firebase autenticado comum, inclusive leitura, criação, atualização e exclusão das coleções C04 |
| Regressão do catálogo | `tests/commandLicenseCatalog.test.ts`, T12 e Evolution Emulator; não reinterpretar licenças antigas pelo catálogo padrão |
| Command SQL | `tests/billing-atende-native-license-postgres.test.ts`, migração real e transações/claims/prova/backoff/retry |
| Contrato cruzado | `tests/atendevendeia-license-cross-runtime.scenario.ts`; duas identidades locais, HTTPS/TLS normal, PostgreSQL e Firestore, perda de ACK/reinício, adoção, revisão, estorno e divergência |
| UI Command | Testes de modelo/SSR e browser do componente React; APIs sintéticas, sem credenciais, PSP ou dados reais |
| Integração contínua | `Project Validation` do Atende, gates Command existentes e workflow C04 adicional com SHA exato do Atende fixado e comparação de protocolo/catálogo/fixture |

Os resultados locais completos e a revisão técnica precedem a publicação. As PRs registram os SHAs finais, URLs de execução e conclusões da CI; uma suíte desabilitada/skipped não é contabilizada como prova executada. A política preexistente da qualificação NFCore limita branches de PR e não é alterada por esta C04.

## 11. Estado e próximo marco

| Registro | Estado |
| --- | --- |
| Inventário de entrada C01–C03 e C08/T12 | Concluído nas bases identificadas |
| D1–D4 | Aprovadas pelo Diretor: “sim aprovo”, sobre revisão `f7328026` da PR #47 |
| Receptor, catálogo, adoção e CLI | Implementados na candidata da PR #47 |
| Contraparte Command | Mapping, prova, outbox, transporte, API, painel e migração implementados na candidata coordenada |
| Matriz de aceite | Testes executáveis e gates dos dois projetos; evidência de conclusão exige CI dos SHAs publicados |
| Cadastros e ambiente reais | Não configurados nesta construção |
| C05 / C06 / certificação V1.0 / go-live | Marcos posteriores, não certificados por C04 |

[Runbook privado do receptor](RUNBOOK_COMMAND_C04_NATIVE_LICENSE.md). O próximo bloco de construção é C05 após o fechamento interno C04. A certificação independente integral pelo Claude Code permanece exclusiva do encerramento V1.0. A main do Command aciona implantação Contabo; promoção requer tratar esse efeito operacional explicitamente, sem contornar o workflow.
