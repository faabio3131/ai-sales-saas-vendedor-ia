# ADR-018 — C04: entrega de licença nativa do Command ao AtendeVendeIA

**Data da retomada:** 30/11/2026 (America/Sao_Paulo).

**Estado:** `PRIMEIRA CONCESSÃO PAGA IMPLEMENTADA NA CANDIDATA — VALIDADA LOCALMENTE — CI INTEGRAL DOS SHAs FINAIS PENDENTE`.

**Unidade:** C04 do cronograma Command, após C08/C07. Não cria T14 nem encerra C05/C06.

**Candidatas coordenadas:** [Atende #47](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/47) e [Command #236](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/236). Esta PR passou a conter implementação runtime, testes e documentação. Os SHAs publicados e os resultados finais devem ser conferidos nessas PRs; os testes locais abaixo não são atribuídos ao antigo commit apenas documental.

**Autorização vigente:** continuidade da construção interna C04 determinada pelo Diretor. O perfil implementado é a primeira concessão paga a um tenant existente sem assinatura local. É um caso positivo da engenharia autorizada; não transforma a ausência de trial, gratuidade, extensão ou adoção neste perfil em proibição comercial dessas modalidades. As escolhas materiais da seção 3 permanecem separadas e não são declaradas aprovadas em bloco.

O [runbook do consumidor](COMMAND_C04_FIRST_PAID_GRANT.md) descreve chaves, binding, operação sintética e interrupção segura. A referência da contraparte está na [arquitetura C04 do Command](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/feat/atendevendeia-c04-commercial-preflight-20261130/docs/architecture/FMCC_ATENDEVENDEIA_C04_FIRST_PAID_GRANT_V1_2026-11-30.md), na candidata #236. Nenhuma dessas evidências presume merge, deploy, cobrança real ou ativação produtiva.

## 1. Problema, autoridade e base de continuidade

C08/C07 observa assinatura e consumo; seu binding de leitura não autoriza licenciamento. C04 acrescenta um ingresso próprio, autenticado e transacional, que aplica em `subscriptions/{tenantId}` o direito comprovado pelo Command. Nesta unidade, configuração significa plano e entitlements T12; não inclui usuário, membership, role, unidade, canal ou política de autonomia.

| Base integrada antes desta construção | Evidência | Limite |
| --- | --- | --- |
| Atende `1601c2c042f597e3aa49ed3b6046213dcf1a4404` | [PR #46](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/46) | C08/C07 após T13.7/PR #44 |
| Mesmo SHA Atende | [Project Validation](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46544851637), 50/50; [NFCore](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46544851630), 17/17 | SUCCESS dos escopos anteriores; não certificam C04 |
| Command `3f784a698bdf15132fc6378af386fb6729ed70bf` | [PR #206](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/206) | Contraparte nativa de leitura integrada |

Não foram consultados bancos de produção para esta construção. O inventário C01–C03 e as fixtures verificam contratos e capacidades do código, sem afirmar que clientes, pagamentos ou bindings reais foram reconciliados.

`atendevendeia` / `ATENDEVENDEIA` identifica o novo SaaS. `vendeatendeia` / `VENDEATENDEIA` identifica o Assistant Base/Core legado. Não há alias entre os produtos. O [contrato C08](COMMAND_C08_READ_INTEGRATION.md) continua declarando `LOCAL_SUBSCRIPTION_SNAPSHOT` / `LOCAL_VALIDITY_ONLY`; sua observação não vira ACK C04 nem prova financeira.

[AGENTS.md](../AGENTS.md), [regras de autoridade](00_AUTHORITY_AND_EXECUTION_RULES.md), [System Design](SYSTEM_DESIGN.md), [contratos](TECHNICAL_CONTRACTS.md) e o [cronograma comercial aprovado do Command](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/docs/governance/FMCC_CRONOGRAMA_MESTRE_COMERCIAL_7_FLUXOS_2026-10-19.md) orientam a execução: Command governa contrato e finanças; a vertical aplica os direitos locais. HMAC, versões imutáveis, CAS, idempotência, revisão e testes pertencem à engenharia já autorizada. Decisão comercial pendente suspende a operação afetada, sem criar um bloqueio geral de C04.

## 2. Reconciliação C01–C03 e componentes construídos

| Relação | Fonte preservada | Tratamento nativo desta candidata |
| --- | --- | --- |
| Organização, produto e source | Registry e autorização comercial Command | IDs explícitos e produto nativo exato, preservados no binding e em todo o comando |
| Cliente e tenant local | `billingCustomers`, `billingCustomerBindings`, `tenants/{id}` | Binding de escrita administrativo e tenant existente comprovados pelo consumidor na transação |
| Oferta, assinatura e fatura | Billing canônico Command | Mapping imutável de oferta/revisão para T12 e contrato com janela explícita; nenhuma data derivada do recebimento |
| Pagamento | Fatura, pagamento e conta canônicos | Evidência autenticada nativa, atual e escopada, com pagador, cobrança, valor e ambiente conferidos no Command |
| Direito local | `subscriptions/{tenantId}` | Primeira projeção paga com referência de catálogo/origem, estado de revisão, inbox e auditoria atômicos |
| Entrega | Infraestrutura nativa Command na PR #236 | Outbox, worker explícito, lease/fencing, consulta de recibo e retry governado dos mesmos bytes |
| Diagnóstico C01–C03 | Preflight somente leitura na PR #236 | Continua diagnóstico; não converte seus indicadores em licença concedida ou elegibilidade financeira |

### 2.1 Achado financeiro que permanece uma fronteira

Na base auditada, `CanonicalBillingService.reconcile()`, restrito a sandbox, aceita `RECEIVED` e `CONFIRMED`; `markInvoicePaid()` grava o par local `paid/received`. Esse par não preserva a diferença necessária para provar `settled_verified`. A evidência do produto legado também não pode ser reaproveitada por alias.

A contraparte nativa da PR #236 acrescenta observação GET autenticada e conferência da cadeia de produto, organização, cliente/binding, assinatura, fatura, pagamento, conta, ambiente e pagador esperado. Somente `RECEIVED` sem divergências é admitido como liquidação verificada nesse perfil; `CONFIRMED`, webhook isolado e `paid/received` genérico não bastam. A elegibilidade da primeira licença paga exige conta de produção no Command; os testes usam dados e respostas PSP sintéticos, sem chamadas financeiras reais. O consumidor verifica a referência assinada e sua janela de validade, sem substituir a decisão financeira da fonte.

Fontes da base: [reconciliação genérica](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/src/application/billing/canonical-billing-service.ts), [persistência paid/received](https://github.com/faabio3131/FM-CONTROL-CENTER/blob/3f784a698bdf15132fc6378af386fb6729ed70bf/src/infrastructure/billing/postgres-canonical-billing-repository.ts). Implementação nativa e limites de prova: [Command #236](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/236).

### 2.2 Catálogo T12 preservado e fixado

| Plano | Ações IA/mês | Follow-ups/mês | Recuperações/mês |
| --- | ---: | ---: | ---: |
| BASIC | 500 | 0 | 0 |
| STANDARD | 2.000 | 500 | 0 |
| PRO | 10.000 | 3.000 | 1.000 |
| PREMIUM | 50.000 | 15.000 | 5.000 |

Versão `atendevendeia.t12.v1`; SHA-256 `b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918`. O [snapshot independente e congelado](../src/plans/versionedCatalog.ts) e a [fixture canônica de 1.061 bytes](../tests/fixtures/command-c04/t12-catalog-v1.canonical.json) preservam também todas as features do catálogo anterior. `PAYMENTS` começa em STANDARD; `AUTONOMOUS_SALES` no PREMIUM indica elegibilidade e não ativa autonomia.

Assinaturas Command carregam `commandCatalog` e `commandLicense`. [Entitlements](../src/plans/service.ts), [retail/T12](../src/retail/plan.ts), [reserva Evolution](../src/channels/evolutionAttendanceStore.ts) e [observação C08](../src/command/readModel.ts) resolvem o snapshot contratado. Versão/hash desconhecidos ou inválidos e overrides divergentes falham fechados. Assinaturas locais sem referência mantêm catálogo e limites anteriores. A referência de catálogo seleciona direitos; autenticação e prova de origem pertencem ao receptor.

## 3. Regras existentes e decisões materiais separadas

| ID | Regra canônica e aplicação atual | Escolha que permanece fora do perfil implementado |
| --- | --- | --- |
| D1 — fonte de licença | Command é autoridade comercial/financeira; Atende aplica o direito autenticado. A primeira concessão paga está implementada. | Trial, gratuidade e concessão administrativa exigem tratamento próprio. Não foram implementados nem proibidos por este perfil; reconciliar sua jornada com C02. |
| D2 — oferta e direito imutáveis | Mapping, contrato compartilhado, versão/digest e snapshot T12 estão implementados. O schema executável rege os adapters desta candidata. | Correspondências de ofertas reais exigem evidência e operação autorizada; nenhuma fixture publica mapping comercial real. |
| D3 — vigência explícita | O ingresso aplica a janela persistida e atual, sem carência, prorrata ou período calculado no recebimento. | Extensão/renovação, continuidade, migração e reativação devem ser reconciliadas com C06. A proposta anterior de extensão do mesmo plano não foi promovida a política nem implementada aqui. |
| D4 — adoção | Qualquer assinatura local existente é preservada e impede uma nova primeira concessão. | A seleção candidata de adoção somente de `ACTIVE` vigente, mesmo plano e limites canônicos continua proposta. Adoção/recuperação requer decisão e implementação próprias; não há conversão de registros reais. |

D1–D4 organizam assuntos, não um pacote de aprovações. Registrar autor, decisão, data e revisão quando uma política material futura for definida. A engenharia desta primeira concessão segue a autorização existente; merge, implantação, configuração real e ativação conservam seus gates próprios.

## 4. Binding, snapshot e projeção

### 4.1 Autoridade de escrita independente

O arquivo privado de chaves autentica organização/produto/source/key ID. `commandLicenseBindings/{local_tenant_id}` autoriza o escopo completo: `command_tenant_id`, `command_product_id`, `command_source_id`, `customer_id`, `customer_binding_id`, `subscription_id`, `local_tenant_id`, `write_binding_id`, `binding_generation`. Nenhum ID deriva de e-mail, nome, slug aproximado ou outro ID.

A transação lê primeiro esse binding e valida identidade, estado habilitado, validade, key IDs e geração. Binding ausente, inválido ou estrangeiro produz negativa uniforme antes de consultar tenant, assinatura, estado ou inbox. Uma concessão nova exige a geração exata; o histórico pode conservar uma geração anterior sob autoridade atual, nunca uma geração futura.

Provisionamento e rotação usam CAS para a geração sucessora, preservando todos os IDs estáveis. Revogação mantém a geração e muda `enabled=false`, com auditoria idempotente. Remover somente um arquivo não substitui a revogação transacional. O [CLI incluído](../scripts/commandLicenseBindingFixture.ts) é exclusivo do emulador; não existe endpoint público de autoaprovação ou provisionamento produtivo por esse CLI.

### 4.2 Mapping e projeção da primeira concessão

O `plan_binding` fixa mapping/revisão, oferta/revisão, plano T12 e versão/hash do catálogo. O Command valida e persiste a relação com seus IDs comerciais. Mudança futura de direito exige nova versão; a fatura/comando não passa a apontar para um cadastro mutável diferente.

`subscriptions/{tenantId}` permanece a única projeção local corrente. O receptor cria ID igual a `license_id`, status `ACTIVE`, janela validada, limites completos do snapshot, catálogo e metadados de origem. O digest cobre a serialização canônica da projeção completa. O [upsert genérico anterior](../src/plans/firestoreRepository.ts) não é usado como atalho para a transação C04.

### 4.3 Adoção futura — proposta, sem execução neste perfil

`adoption_reference` é obrigatoriamente `null` e qualquer assinatura local existente interrompe a primeira concessão, inclusive registros expirados ou inconsistentes. Não há `commandLicenseAdoptions` implementado, dry-run de adoção executado ou registro convertido por esta entrega.

Para uma futura política D4, o dry-run deverá obter o snapshot completo da assinatura e do tenant por leitura autorizada, vincular hash, instante/revisão e origem aos IDs comerciais e apresentar divergências sem escrever. C08 não exporta esse fingerprint completo. Uma eventual autorização de adoção deverá referenciar a prova exata, ser relida/consumida na mesma transação e preservar IDs, direitos e histórico conforme a decisão adotada. O diagnóstico não aprova adoção, reativação nem histórico financeiro. Essas são condições propostas para a futura construção, não capacidades presentes.

## 5. Protocolo executável da candidata

O contrato normativo do perfil está em [src/commandLicense/contract.ts](../src/commandLicense/contract.ts), espelhado byte a byte em `src/domain/billing/atende-license-contract.ts` no Command. A [fixture compartilhada](../tests/fixtures/atende-license-contract-v1.json) fixa JSON, hashes e assinaturas. O gate cruzado compara contrato, fixture e catálogo nos SHAs selecionados.

| Operação implementada | Caminho exato |
| --- | --- |
| Primeira concessão paga | `POST /internal/v1/command/licenses/apply` |
| Consulta da operação exata | `POST /internal/v1/command/licenses/receipt` |

O [router](../src/commandLicense/router.ts), montado antes do JSON genérico em [server.ts](../server.ts), exige método/caminho exatos, sem query string, UTF-8 canônico, sem compressão e até 16 KiB por pedido/resposta. Chaves de objetos são ordenadas; ordem dos arrays é normativa; não há whitespace ou LF final. Campos extras, duplicados, números/datas/IDs inválidos e schemas desconhecidos são rejeitados. `command_tenant_id` e `local_tenant_id` são IDs opacos; os IDs comerciais de domínio são UUIDs. Não há batch multitenant.

| Campo do `apply` | Regra efetiva |
| --- | --- |
| `schema_version`, `product_code` | `atendevendeia.command.license.apply.v1`, `ATENDEVENDEIA` |
| `command_id`, `license_id` | UUIDs estáveis, preservados em retries |
| `scope` | Os nove campos completos da seção 4.1 |
| `revision`, `expected_revision` | Exatamente `1` e `0`; revisões posteriores não são admitidas por este perfil |
| `expected_projection_sha256`, `adoption_reference` | Exatamente `null`; ausência de assinatura/estado comprovada na transação |
| `plan_binding` | Mapping/revisão, oferta/revisão, plano T12, versão/hash conhecidos |
| `period_start`, `period_end` | UTC com milissegundos, `start < end` e `start <= agora < end` para concessão nova |
| `settlement_reference` | `evidence_id`, `invoice_id`, `observed_at`, `expires_at`; duração positiva de até 15 minutos, observação não futura e validade ainda aberta |

O body não concede `status`, features, limites, role ou grants arbitrários. `PAST_DUE`, `CANCELLED` e `EXPIRED` continuam no modelo local, sem transições C06 por este contrato.

HMAC-SHA256 usa comparação em tempo constante e domínios próprios `ATENDEVENDEIA-COMMAND-LICENSE-APPLY-V1` e `ATENDEVENDEIA-COMMAND-LICENSE-RECEIPT-V1`. O pedido assina domínio, método, caminho, organização, produto, source, key ID, timestamp, nonce e hash dos bytes, separados por LF. A resposta assina domínio próprio de resposta, **caminho**, nonce, status HTTP e hash dos bytes. Tolerância: 300 s no passado e 30 s no futuro; nonce de 128 bits por tentativa.

Chaves e registro são arquivos privados, relidos a cada tentativa transacional e antes da resposta. C04 tem configuração separada de C08. O sender exige HTTPS normal, destino privado previamente configurado, DNS/IP validado, ausência de redirects/compressão e limites de tempo/tamanho. O TLS de loopback pertence somente à fixture de teste.

## 6. Persistência, recibo e entrega confiável

### 6.1 Transação no consumidor

Coleções implementadas: `commandLicenseBindings`, `commandLicenseBindingAudit`, `commandLicenseState`, `commandLicenseInbox`, `commandLicenseNonces`, `commandLicenseAudit`, além da assinatura canônica existente. O [store Firestore](../src/commandLicense/firestoreStore.ts) executa:

1. Autorização atual do binding antes de ler o domínio, conforme seção 4.1.
2. Leitura de tenant canônico, estado, assinatura, inbox e nonce na mesma transação; todas as leituras precedem escritas.
3. Reconhecimento de recibo existente com mesmo comando, hash e escopo estável; hash divergente é conflito. O histórico não reescreve a assinatura.
4. Para concessão nova, verificação de geração atual, catálogo, janelas e ausência simultânea de assinatura/estado. Gravação atômica de assinatura, estado e recibo.
5. Persistência do nonce e auditoria da tentativa no mesmo commit. Rejeições de negócio após autorização são auditadas sem criar a licença; uma negativa de binding não lê nem audita o domínio estrangeiro.
6. Revalidação da credencial/deadline antes do commit e antes da resposta assinada. Resposta de sucesso depende do commit confirmado.

Nonce não substitui idempotência de negócio. Sua retenção excede a janela de autenticação; duplicatas são negadas independentemente da limpeza TTL. Inbox e estado não usam esse TTL. Perder o recibo com estado ainda presente não reabre a revisão inicial.

### 6.2 Significado do ACK

O ACK contém schema, scope histórico, comando/hash, licença/revisão, instante de aplicação e digest da projeção. O envelope distingue `receipt` da observação `current`. Um recibo exato continua reconhecível após expiração ou rotação, com a chave atualmente permitida e o mesmo binding estável. Revogação bloqueia também a consulta histórica. `current=null` indica ausência de observação íntegra/disponível, sem apagar o ACK nem provar ausência universal de assinatura.

`APPLIED` significa novo commit confirmado; `ALREADY_APPLIED` exige o recibo durável exato. `NOT_FOUND` tem recibo e observação corrente nulos e significa ausência observada naquele instante. Pode concorrer com uma aplicação em voo. HTTP 200 sozinho, timeout, truncamento ou assinatura inválida não concluem uma licença.

### 6.3 Outbox e recuperação no Command

A PR #236 implementa persistência nativa de binding, mapping, contrato, evidência e outbox sobre o billing existente, com migration aditiva. Admissão e dispatch revalidam a cadeia financeira e comercial. Estados: `pending`, `leased`, `uncertain`, `applied`, `needs_attention`; worker explícito com claim, lease e fencing. Nenhum scheduler é instalado.

Timeout/perda de ACK ou lease expirada ficam incertos. `reconcile_receipt` consulta o comando/hash exatos. Depois de `NOT_FOUND` autenticado, `retry_same_command` exige operação administrativa reautenticada e a prova original ainda válida. Reenvia os mesmos bytes, IDs e hash com nonce novo; não inventa outra operação ou renova uma evidência expirada. Desvio de fonte/projeção preserva o recibo e exige atenção.

Não há transação distribuída entre PostgreSQL, rede e Firestore. Alteração financeira durante a rede pode ocorrer após commit remoto e exige reconciliação. O ACK comprova aplicação histórica; não comprova go-live, direito atualmente vigente ou ausência de estorno posterior. A supervisão Command distingue estados e códigos de bloqueio, sem expor segredo/pagador; o preflight C01–C03 não substitui essa observabilidade.

## 7. Fronteiras e continuação futura

| Fronteira | Comportamento preservado |
| --- | --- |
| Tenancy e pessoas | Tenant deve existir; licença não cria usuário, membership, sessão, role ou permissão humana |
| Onboarding e autonomia | T12 continua exigindo sua autorização; plano elegível não ativa unidade, WhatsApp, PSP, política autônoma ou emissão fiscal |
| Finanças | Command trata FM→cliente do SaaS; pagamentos da loja→consumidor continuam separados |
| C08/C07 | Observação local não vira ACK nem liquidação financeira |
| C05 | Entitlements/consumo observados não certificam quota transacional; `UsageService.increment()` permanece anterior |
| C06 | Renovação, migração, suspensão/cancelamento e reativação exigem suas transições; não são encerradas pelo primeiro grant |
| Produção | Fixtures e código não publicam regras/IAM, cadastram clientes reais nem ativam conexões |

Referências: [T12 System Design](T12_MULTISECTOR_SYSTEM_DESIGN.md), [capabilities](../src/capabilities/firestoreRepository.ts), [BLK-170](blocks/BLK-170_CLOSURE.md) e [perfil server-only](../deploy/t13-server-only.firestore.rules). A regra deny-all preservada cobre novas coleções por padrão; sua presença no Git não prova implantação real.

## 8. Validação local, revisão e gates ainda abertos

Resultados da árvore candidata local desta atualização, antes da publicação do novo SHA:

| Verificação | Evidência/resultado |
| --- | --- |
| Catálogo e leitores, HTTP C04, planos e regressão C08 | 155 testes focados PASS; [catálogo](../tests/versionedPlanCatalog.test.ts), [HTTP](../tests/commandLicense.test.ts), [C08](../tests/commandRead.test.ts) |
| Receptor em Firestore Emulator real e fresco | 25/25 PASS, [suite C04](../tests/commandLicenseFirestore.test.ts) |
| Regras server-only no emulator real, porta/projeto próprios | 39/39 PASS, [gate de regras](../tests/t13FirestoreRulesEmulator.test.ts); inclui assinatura e seis coleções C04 com cliente anônimo e Firebase autenticado sem privilégios |
| Suíte `npm test` completa após ampliação do gate de regras | 117 arquivos PASS / 14 condicionais skipped; 1.278 testes PASS / 151 condicionais skipped. Os cenários de emulador têm execuções próprias acima |
| Tipos, build e whitespace | `npm run typecheck`, `npm run build`, `git diff --check`: PASS |
| Revisão técnica independente do receptor | Achado de leitura antes da autorização corrigido; nova leitura começa pelo binding, com negativa uniforme e teste real instrumentado. Revisão da correção sem bloqueadores abertos no perfil |
| CI integral dos novos SHAs e integração entre os dois adapters | PENDENTE; registrar execuções exatas nas PRs #47/#236 antes de declarar esse marco |

A primeira execução Firestore teve uma falha no teste que congelava `Date.now` durante gRPC. A correção usa relógio real no cenário integrado e relógios injetados nos cenários históricos. A execução seguinte passou integralmente, sem ampliar timeouts, acrescentar retry ao teste ou reduzir assertions.

A suíte real cobre commit atômico, duplicatas concorrentes, nonce, dois comandos concorrendo pela revisão inicial, escopo, ausência de consulta estrangeira, geração, revogação concorrente, rotação/ACK histórico, janela/prova expirada, catálogo divergente, assinatura local existente, autoridade perdida antes do commit e recibo ausente com estado sobrevivente. O contrato compartilhado e as fixtures são sintéticos. O [harness HTTPS do consumidor](../tests/commandLicenseServer.fixture.ts) integra o gate cruzado PostgreSQL/Firestore/TLS da PR #236; sua existência não equivale à execução aprovada dos SHAs finais. PSP, vínculos e dinheiro produtivos não foram exercitados.

## 9. Sequência e registro de estado

| Marco | Estado desta atualização |
| --- | --- |
| Engenharia interna C04 | AUTORIZADA; primeira concessão paga implementada nas candidatas coordenadas |
| Preflight C01–C03 | IMPLEMENTADO na candidata Command; permanece somente leitura e sem autoridade de concessão |
| Catálogo, contrato, receptor e persistência Atende | IMPLEMENTADOS e verificados localmente no perfil descrito |
| Mapping, liquidação nativa, outbox e sender Command | IMPLEMENTADOS na candidata #236; gates finais pertencem ao seu SHA publicado |
| Vínculos, chaves, evidências e cadastros reais | NÃO CONFIGURADOS/RECONCILIADOS por esta construção |
| Trial/gratuidade, extensão/C06 e adoção/reativação | Políticas específicas ainda não aprovadas por esta ADR; fora do perfil runtime atual |
| CI integral coordenada, merge e gates pós-merge | PENDENTES para os novos SHAs |
| C04 integral, C05/C06, certificação V1.0 e operação real | NÃO DECLARADOS concluídos |

Publicar as candidatas, fixar o par de SHAs no gate cruzado e concluir CI, revisão e evidências correspondentes. Manter uma PR consolidada por repositório. Decisões materiais futuras e operação produtiva seguem seus gates próprios. A certificação independente integral pelo Claude Code permanece reservada ao fim da construção V1.0.

## 10. Interrupção e rollback

Desativar o ingresso/saída ou revogar o binding interrompe comandos; não apaga uma licença aplicada. Preservar mappings, contratos, estado, inbox, recibos e auditoria. Nunca restaurar cegamente uma assinatura anterior nem limpar coleções para repetir a concessão. Reversão de direito é transição comercial C06 com sua autoridade e CAS.

O consumidor não inclui migration de banco nesta candidata. A contraparte Command inclui migration aditiva; eventual execução produtiva requer o procedimento operacional autorizado, backup/restore e a correção prévia do caminho de rollback com migrations registrado na PR #206. Nenhuma migration produtiva ou ativação real foi executada nesta construção. Desligar flags ou reverter código não substitui a reconciliação de operações cujo resultado ficou incerto.
