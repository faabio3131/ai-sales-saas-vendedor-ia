# C04 — runbook do consumidor da primeira concessão paga

**Estado:** implementação interna candidata nas [PR #47 Atende](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/47) e [PR #236 Command](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/236), verificada localmente; CI integral dos novos SHAs e gate cruzado finais pendentes. Este documento não autoriza operação produtiva.

A [ADR-018](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md) registra contrato, autoridade, cobertura e decisões materiais ainda abertas. O escopo implementado é a primeira licença paga para tenant existente sem assinatura. Configuração entregue significa plano e entitlements T12. O perfil não cria tenant, usuário, membership, unidade, canal ou autonomia e não sobrescreve assinatura anterior. Trial, gratuidade, adoção e transições C06 não são proibidos pela seleção desse caso positivo.

## 1. Configuração privada do ingresso

| Variável | Comportamento |
| --- | --- |
| `COMMAND_LICENSE_ENABLED` | Apenas o literal `true` liga as duas rotas; ausente ou outro valor mantém OFF/404 |
| `COMMAND_LICENSE_KEYS_FILE` | Caminho absoluto do registro privado C04; não reutiliza `COMMAND_READ_BINDINGS_FILE` |

O [resolver](../src/commandLicense/config.ts) exige schema `atendevendeia.command.license.keys.v1` e array `keys`. Cada entrada contém exatamente `keyId`, `commandTenantId`, `commandProductId`, `commandSourceId`, `secretFile`, `enabled`, `expiresAt`. Exemplo estrutural de fixture, sem valor de segredo:

```json
{
  "schema_version": "atendevendeia.command.license.keys.v1",
  "keys": [{
    "keyId": "fixture_license_key",
    "commandTenantId": "fm_fixture",
    "commandProductId": "11111111-1111-4111-8111-111111111111",
    "commandSourceId": "22222222-2222-4222-8222-222222222222",
    "secretFile": "/tmp/atende-c04-fixture/license.key",
    "enabled": true,
    "expiresAt": "2026-12-02T00:00:00.000Z"
  }]
}
```

O registro e cada arquivo de chave devem ser regulares, pertencentes ao UID do processo, com modo `0400` ou `0600`, um único hard link e sem symlink final. A leitura é limitada e verifica mudanças durante o acesso. O registro aceita até 64 KiB/64 entradas; chaves ativas têm de 32 a 4.096 caracteres ASCII imprimíveis sem espaços. Key IDs, caminhos e materiais ativos duplicados são rejeitados. Não versionar arquivos privados nem imprimir seus conteúdos. A fixture de integração gera chaves sintéticas em diretório privado e elimina a necessidade de credenciais reais.

A entrada privada autentica o emissor; não cria a permissão de escrever em um tenant. O documento transacional da próxima seção também é obrigatório. Revalidação do arquivo ocorre em cada tentativa transacional e antes da resposta. A configuração de produção do sender Command exige HTTPS/certificado normal, allowlist privada, validação DNS/IP e ausência de redirects; o loopback/TLS sintético é exclusivo dos testes.

## 2. Binding administrativo no consumidor

`commandLicenseBindings/{local_tenant_id}` contém `schemaVersion: 1`, `scope`, `enabled`, `keyIds`, `expiresAt`, `updatedAt`, `updatedBy`. O `scope` tem nove campos completos:

| Campo | Identidade |
| --- | --- |
| `command_tenant_id` | Organização Command, ID opaco |
| `command_product_id`, `command_source_id` | Produto nativo e fonte emissora, UUIDs |
| `customer_id`, `customer_binding_id`, `subscription_id` | Cliente, vínculo comercial e assinatura Command, UUIDs distintos |
| `local_tenant_id` | ID opaco do tenant canônico já existente no Atende |
| `write_binding_id`, `binding_generation` | UUID estável do vínculo de escrita e geração inteira positiva |

Não inferir nenhuma relação por nome ou e-mail. O arquivo de entrada do CLI usa somente `{scope, enabled, keyIds, expiresAt}`; o store produz os campos de auditoria. Uma criação usa geração 1 com expectativa 0. Rotação ou reativação administrativa do binding usa a sucessora exata, preservando IDs estáveis. A reativação do binding não renova nem reativa uma assinatura expirada.

Revogar muda `enabled=false` **na mesma geração**, com CAS e auditoria idempotente. Exemplo: geração 1 habilitada → geração 1 revogada → geração 2 explicitamente provisionada. Um recibo histórico pode ser consultado sob a chave atual permitida depois dessa rotação; a revogação vigente bloqueia também os recibos.

### CLI somente para emulador

[commandLicenseBindingFixture.ts](../scripts/commandLicenseBindingFixture.ts) recusa outro projeto/host, ambiente diferente de teste ou arquivos de credenciais reais. Ele não cria tenant, assinatura ou licença e não liga o ingresso HTTP. Com emulador isolado já iniciado e tenant sintético existente:

```bash
export NODE_ENV=test
export T10_FIRESTORE_EMULATOR=true
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8089
export FIREBASE_PROJECT_ID=demo-atendevende-t10

./node_modules/.bin/tsx scripts/commandLicenseBindingFixture.ts \
  --file /tmp/atende-c04-fixture/binding.json --expected-generation 0

./node_modules/.bin/tsx scripts/commandLicenseBindingFixture.ts \
  --revoke c04_fixture --expected-generation 1
```

`binding.json` deve ser arquivo privado e referir `local_tenant_id=c04_fixture` e os IDs comerciais sintéticos coerentes. Para voltar a habilitar esse binding, preparar explicitamente geração 2 e invocar `--file` com expectativa 1. Não contornar conflito de geração nem usar o CLI para configurar produção.

## 3. Aplicação e consulta de recibo

As rotas implementadas são `POST /internal/v1/command/licenses/apply` e `POST /internal/v1/command/licenses/receipt`. O [contrato executável compartilhado](../src/commandLicense/contract.ts) e a [fixture golden](../tests/fixtures/atende-license-contract-v1.json) são as referências para construir e verificar os bytes; não montar assinaturas por concatenação ad hoc em scripts operacionais.

`apply` aceita somente revisão 1, expectativa 0, `expected_projection_sha256=null`, `adoption_reference=null`, escopo completo e tenant sem assinatura/estado corrente. Exige janela contratual atual e referência financeira assinada ainda válida, com duração de até 15 minutos. O Command verifica a liquidação nativa, incluindo pagador/conta/ambiente; o consumidor não consulta o PSP nem trata o par genérico `paid/received` como prova financeira.

Catálogo aceito: `atendevendeia.t12.v1`, SHA-256 `b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918`. Features e limites são resolvidos localmente a partir desse snapshot. Não enviar `effectiveLimits`, features ou status arbitrários no comando. Assinaturas locais sem referência permanecem no comportamento anterior.

O parser exige JSON UTF-8 canônico com chaves ordenadas, arrays na ordem normativa, sem whitespace/LF finais e até 16 KiB. As sete identidades de header são `x-fm-command-tenant`, `-product`, `-source`, `-key-id`, `-timestamp`, `-nonce`, `-signature`. A tolerância temporal é de 300 s passados/30 s futuros. Cada tentativa usa nonce novo; o retry conserva integralmente comando, licença, body e hash.

| Resultado | Interpretação e ação |
| --- | --- |
| `APPLIED` | Novo commit confirmado; verificar assinatura de resposta, scope, comando, hash, recibo e observação corrente |
| `ALREADY_APPLIED` | Recibo histórico exato, sem reaplicar a assinatura; não prova que o direito continua vigente |
| `NOT_FOUND` | Recibo ainda não encontrado naquele instante; manter resultado incerto, pois pode existir aplicação em voo |
| `current=null` | Observação corrente indisponível/inconsistente; preservar recibo histórico e reconciliar |
| Timeout, truncamento ou assinatura inválida | Resultado incerto; consultar o mesmo comando/hash, sem gerar novo ID |
| Conflito de hash, revisão, binding, catálogo ou assinatura existente | Interromper a tentativa afetada e reconciliar a fonte; não apagar dados para forçar o primeiro grant |

Erros HTTP distinguem domínio desligado (404), wire inválido (400), autenticação (401), escopo (403), conflito (409) e configuração/indisponibilidade (503). Código/status isolado não substitui a verificação de uma resposta autenticada. `NOT_FOUND` assinado pode retornar HTTP 200 sem significar licença concedida.

A recuperação é dirigida pelo Command: `reconcile_receipt` consulta a operação; `retry_same_command` só reenfileira após `NOT_FOUND` autenticado, reautenticação administrativa e prova original ainda válida. Os bytes permanecem iguais. Não há scheduler de retry automático neste perfil.

## 4. Persistência, auditoria e interrupção

O [store](../src/commandLicense/firestoreStore.ts) lê primeiro o binding na transação. Alvo ausente, inválido ou estrangeiro é recusado antes de ler tenant, assinatura, estado ou inbox. Todas as leituras precedem escritas. A concessão grava atomicamente `subscriptions`, `commandLicenseState`, `commandLicenseInbox`, nonce e auditoria. A rotação/revogação do binding tem auditoria própria.

As coleções privadas C04 são `commandLicenseBindings`, `commandLicenseBindingAudit`, `commandLicenseState`, `commandLicenseInbox`, `commandLicenseNonces` e `commandLicenseAudit`. Usar IDs de comando, licença, binding, geração, hash e códigos sanitizados para correlação autorizada. Não registrar segredo, header de assinatura, corpo de PSP ou dados do pagador em logs. Inbox/estado não são descartados pelo TTL dos nonces.

Para interromper novos ingressos, desligar `COMMAND_LICENSE_ENABLED` ou revogar o binding pelo procedimento administrativo autorizado. A flag desliga também a consulta de recibo; uma consulta posterior requer autoridade válida. Interromper a saída Command impede novas tentativas de rede, mas não desfaz um commit remoto anterior.

**Parada operacional real:** esta candidata não cria chaves/IAM/bindings produtivos e o CLI não oferece modo de produção. Antes de cadastrar vínculos reais, executar a migration Command, ativar flags ou enviar licenças reais, concluir os gates e a autorização operacional correspondentes. O defeito do rollback com migrations registrado na PR #206 deve ser corrigido antes de uma publicação que utilize esse caminho. Essa fronteira não bloqueia a construção interna nem as fixtures descartáveis já autorizadas.

Não apagar assinatura, inbox, estado ou auditoria para repetir uma entrega. Desligar/reverter código não remove o direito já aplicado. Reversão comercial, renovação, migração ou reativação pertencem às transições C06 e à sua autoridade própria.

## 5. Verificação e limites de evidência

O gate real do receptor usa o emulador fresco e o JAR verificado pelo harness:

```bash
NODE_ENV=test T10_FIRESTORE_EMULATOR=true \
FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 \
FIREBASE_PROJECT_ID=demo-atendevende-t10 \
bash scripts/t13FirestoreEmulatorHarness.sh command-c04 \
  npm test -- tests/commandLicenseFirestore.test.ts
```

[commandLicense.test.ts](../tests/commandLicense.test.ts) cobre HTTP, arquivos privados, domínios HMAC, tampering, expiração e deadline; [versionedPlanCatalog.test.ts](../tests/versionedPlanCatalog.test.ts) fixa hash e leitores; [commandLicenseFirestore.test.ts](../tests/commandLicenseFirestore.test.ts) cobre os 25 cenários transacionais reais. O [gate de regras](../tests/t13FirestoreRulesEmulator.test.ts) nega acesso anônimo e Firebase autenticado sem privilégios a `subscriptions` e às seis coleções C04, com o mesmo perfil [server-only](../deploy/t13-server-only.firestore.rules) candidato da CI. Não usa token administrativo.

A [fixture HTTPS/IPC](../tests/commandLicenseServer.fixture.ts) é exclusiva de `NODE_ENV=test`, emulador local e projeto demo, com diretório `0700`, arquivos `0600` e TLS sintético validado. O Command a usa no gate cruzado com PostgreSQL/Firestore descartáveis. A fixture pode criar tenants/bindings sintéticos, consultar snapshots e revogar pelo IPC do processo pai; não expõe uma rota pública administrativa.

Resultados locais e histórico de correções estão na [ADR-018](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md). A CI integral do par final de SHAs ainda precisa ser registrada nas PRs. Testes sintéticos não comprovam credenciais, regras/IAM, liquidação financeira ou disponibilidade de provedores produtivos e não encerram C04 integral, C05/C06 ou certificação V1.0.
