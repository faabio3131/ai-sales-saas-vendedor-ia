# Runbook C04 — receptor nativo e administração privada

**Estado:** procedimento implementado na candidata de engenharia C04. O fechamento conjunto, os SHAs e os gates de publicação são registrados na ADR-018; este runbook não declara ativação produtiva.

## 1. Alcance e autoridade

Este procedimento acompanha a [ADR-018 aprovada](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md). A aprovação D1–D4 permite construir e validar a C04 nos dois repositórios. Executar este runbook em projeto real, alterar IAM, montar credenciais ou ligar entrega comercial continua sujeito à autorização do ambiente e aos gates de implantação. A presença deste arquivo não comprova nenhuma dessas ações.

O receptor entrega uma assinatura `COMMAND_C04` somente pela operação paga do Command. A CLI administrativa configura o vínculo de escrita e a aprovação específica de adoção; ela não concede uma assinatura, não cria tenant, usuário, membership, canal ou unidade. O domínio comercial `ATENDEVENDEIA` permanece distinto de `VENDEATENDEIA` e do contrato de leitura C08.

Implementação: [domínio](../src/command/licenseDomain.ts), [transações](../src/command/licenseFirestore.ts), [HTTP](../src/command/licenseRouter.ts), [segurança](../src/command/licenseSecurity.ts), [CLI](../src/command/licenseAdmin.ts) e [entrypoint](../scripts/commandLicenseAdmin.ts).

## 2. Preparação de identidade e ambiente

O operador deve confirmar o projeto Firebase autorizado, a identidade ADC efetivamente usada pelo processo e os privilégios IAM dessa identidade. O código não cria papéis IAM nem altera permissões do projeto. O `actor.id` do manifesto identifica o operador na auditoria de domínio; não autentica o operador nem concede IAM. A identidade usada deve ser rastreável também pela auditoria do ambiente.

As operações usam o SDK administrativo no processo servidor. Tokens e regras de acesso do cliente web não são o mecanismo de autorização desta CLI. Não distribuir as credenciais do executor aos clientes. As validações de tenant, escopo, versão e adoção dentro das transações complementam a autorização do ambiente; não presumir que elas reduzem os privilégios IAM de uma conta administrativa.

Conferir o acesso necessário às coleções da operação antes de provisionar a identidade. A CLI lê `tenants`, `subscriptions`, `commandLicenseState`, `commandLicenseBindings` e `commandLicenseAdoptions`; escreve apenas os vínculos/adoções solicitados e `commandLicenseAudit`. O receptor S2S também escreve assinatura, estado, inbox e nonce. Manter a administração privada fora do router e dos clientes Firebase. A matriz de regras server-only faz parte da validação C04.

| Variável | Comportamento |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Obrigatória na CLI; igualdade exata com `target.project_id` do manifesto. Não há seleção implícita do projeto por ADC. |
| `FIRESTORE_EMULATOR_HOST` | Para o alvo de teste, deve ser exatamente `127.0.0.1:8089`. Para alvo real, deve estar ausente e o manifesto deve trazer `emulator_host: null`. |
| `NODE_ENV` | Deve ser `test` ao usar o alvo de Emulator deste runbook. |
| `GOOGLE_APPLICATION_CREDENTIALS` | Deve estar ausente no alvo Emulator. Em ambiente autorizado, usar a estratégia ADC já definida pelo projeto, sem incluir credenciais no manifesto. |
| `COMMAND_LICENSE_ADMIN_ENABLED` | Ausente ou diferente de `true`: `--apply` negado. Dry-run continua disponível. Não controla o receptor HTTP. |
| `COMMAND_LICENSE_ENABLED` | Receptor HTTP desabilitado por padrão; somente o literal `true` o habilita. Não é ligado pela CLI. |
| `COMMAND_LICENSE_BINDINGS_FILE` | Registro privado das chaves C04, lido/revalidado pelo receptor. Não é o documento de binding armazenado no Firestore. |
| `COMMAND_READ_BINDINGS_FILE` | Quando configurado, o registro C08 e seus arquivos de chave são conferidos para impedir reutilização na C04, mesmo com o perfil de leitura desabilitado. |

Para teste descartável, o único alvo admitido pela CLI é `demo-atendevende-t10` em `127.0.0.1:8089`, com `NODE_ENV=test` e sem `GOOGLE_APPLICATION_CREDENTIALS`. A CLI recusa confundir esse alvo com um projeto real. Também recusa um SDK Firebase já inicializado para outro projeto.

## 3. Duas autorizações que precisam coincidir

O registro privado de chaves autoriza a identidade HMAC do emissor: organização, produto, source, key ID e geração. O binding Firestore, versionado por tenant local, restringe essa identidade à organização/produto/source, customer, customer binding, assinatura comercial, tenant e mapping exatos. Os dois controles são necessários. O cliente não cria nem escolhe unilateralmente seu binding.

O registro de chaves segue `atendevendeia.command.license.bindings.v1`; o formato integral e seus limites estão em [licenseSecurity.ts](../src/command/licenseSecurity.ts). Usar chave C04 exclusiva e o mesmo segredo configurado no sender Command correspondente. Não reutilizar a credencial C08.

Quando `COMMAND_READ_BINDINGS_FILE` está configurado, esse registro deve permanecer íntegro e acessível, assim como todos os arquivos de chave nele cadastrados, inclusive entradas de leitura desabilitadas. O receptor C04 recusa compartilhar o arquivo do registro, um key ID, o caminho de uma chave ou o mesmo material secreto com C08. Copiar uma chave C08 para outro arquivo/ID não a promove a autoridade de escrita. Uma falha de leitura ou estrutura nessa verificação fecha a autorização C04; não remover a referência C08 para contornar a detecção de reutilização.

Arquivos de registro, chave e manifesto devem ter caminho absoluto normalizado e canônico, ser arquivos regulares, pertencer ao UID do processo e ter modo `0400` ou `0600`, com um único hard link. O leitor recusa symlink no arquivo ou em diretório ancestral, arquivo público, mudança de metadados/caminho durante a leitura e conteúdo acima do limite. Esta implementação de leitura privada exige ambiente POSIX compatível; não relaxar a checagem para executar diretamente em Windows.

O segredo permanece em arquivo privado separado. O manifesto administrativo aceita IDs de chave; não aceita o segredo, token, `role`, `status`, `features` ou limites arbitrários.

## 4. Build e dry-run

```bash
npm ci
npm run build
npm run command:license-admin -- --help
```

O build produz `dist/command-license-admin.cjs`. Uma execução sem `--apply` é sempre dry-run, mesmo se a flag administrativa estiver ligada. A validação faz as mesmas leituras e precondições transacionais, mas não grava configuração nem auditoria. Um tenant inexistente, uma versão antiga ou uma adoção incompatível falha também no dry-run.

```bash
npm run command:license-admin -- --manifest /run/private/c04-binding.json
```

`--dry-run` explícito é equivalente. Opções desconhecidas, repetidas ou conflitantes são recusadas. O manifesto aceita uma operação por execução, JSON UTF-8 estrito com no máximo 16 KiB, sem campos extras ou chaves duplicadas.

### Exemplo sintético de binding

Os identificadores abaixo são fixtures. Eles não representam cadastros reais e não provisionam o tenant automaticamente. O tenant fixture deve existir no Emulator; os testes da seção 8 criam e removem seus próprios alvos descartáveis.

```json
{
  "schema_version": "atendevendeia.command.license.admin.v1",
  "operation": "configure_binding",
  "target": {
    "project_id": "demo-atendevende-t10",
    "emulator_host": "127.0.0.1:8089"
  },
  "actor": {
    "id": "operator_fixture",
    "approvalReference": "fixture:ADR-018-explicit-approval"
  },
  "expected_version": 0,
  "input": {
    "scope": {
      "command_tenant_id": "fm_fixture",
      "command_product_id": "native_product_fixture",
      "command_source_id": "native_license_source_fixture",
      "command_customer_id": "customer_license_alpha",
      "customer_binding_id": "customer_binding_license_alpha",
      "command_subscription_id": "commercial_subscription_license_alpha",
      "local_tenant_id": "license_alpha"
    },
    "generation": 1,
    "keyIds": ["license_key_fixture"],
    "enabled": true,
    "expiresAt": "2027-12-31T00:00:00.000Z",
    "planBinding": {
      "mapping_id": "mapping_pro_fixture",
      "mapping_revision": 1,
      "commercial_plan_code": "ATENDE_PRO_FIXTURE",
      "commercial_plan_revision": 1,
      "local_plan_code": "PRO",
      "catalog_version": "atendevendeia.t12.v1",
      "catalog_sha256": "b4af217b5a9d0ad7907bb3d79e6d7ac335242937e526bcfd08d07dc1045be918"
    }
  }
}
```

`expected_version: 0` exige ausência do binding. Uma atualização exige a versão corrente exata; o commit cria a sucessora. Não trocar tenant, emissor, customer, customer binding ou assinatura comercial por uma atualização desse documento. Depois de uma licença gerida existir, o mapping também não pode ser trocado por esta operação C04.

A saída informa operação, modo, commit efetuado, versão esperada/candidata e hashes. Não imprime o manifesto, referências de aprovação, dados de customer, caminhos privados ou credenciais. `manifest_sha256` identifica os bytes lidos. `candidate_sha256` cobre o documento candidato completo, incluindo o horário gerado; pode mudar entre dry-run e aplicação. O dry-run não reserva a versão: a aplicação revalida tudo dentro da transação.

## 5. Aplicação, rotação e revogação do binding

Depois da revisão do manifesto no alvo autorizado, a mutação exige tanto `--apply` quanto a flag administrativa literal. Exemplo exclusivamente para ambiente de teste preparado:

```bash
COMMAND_LICENSE_ADMIN_ENABLED=true npm run command:license-admin -- --manifest /run/private/c04-binding.json --apply
```

A aplicação grava binding e auditoria juntos. Uma repetição do mesmo manifesto administrativo após sucesso encontra uma versão antiga e falha. Em perda da saída/ACK administrativo, conferir o documento e a auditoria da versão esperada no projeto autorizado antes de preparar outro manifesto; não aumentar a versão às cegas.

Para revogar a autorização S2S de um tenant, conservar o escopo e mapping, definir `input.enabled: false` e usar a versão corrente em `expected_version`. Isso bloqueia novas aplicações e consulta de recibos sob esse binding. Não apaga direitos já concedidos, recibos, estado ou auditoria.

Para rotação, aumentar `generation` e atualizar `keyIds`; uma lista de chaves alterada com a mesma geração é recusada. Coordenar a geração no registro privado e no binding Firestore. Durante uma troca não coincidente, o receptor falha fechado. A geração nunca retrocede e não reinicia o namespace de nonces de uma mesma chave. Atualizar também a geração do emissor Command: o cabeçalho x-fm-command-generation é obrigatório, assinado e verificado contra a geração atual. Envelopes antigos não podem ser reativados. Para interromper toda a entrega durante manutenção, manter `COMMAND_LICENSE_ENABLED` desligado; a CLI pode preparar o binding enquanto o receptor está desligado.

Ligar flags ou instalar o registro privado em ambiente real é um passo operacional separado, depois da verificação dos dois lados e das autorizações aplicáveis. Não usar uma chave nova para contornar conflito de comando, revisão ou fingerprint.

## 6. Aprovação e revogação de adoção

`configure_adoption` exige uma assinatura local já existente, `ACTIVE` e vigente, plano igual ao mapping e limites canônicos. O fingerprint cobre todos os campos reconhecidos do documento. Não calcular o fingerprint de uma versão reduzida que omita campos desconhecidos: isso exige reconciliação. O helper canônico é `licenseProjectionFingerprint` em [licenseDomain.ts](../src/command/licenseDomain.ts); lê-se o snapshot exato por acesso administrativo autorizado, sem alterar a assinatura para fazê-la caber no contrato.

Manter `schema_version`, `target`, `actor` e `expected_version` no envelope; mudar `operation` para `configure_adoption`. O `input` contém exatamente:

| Campo | Conteúdo |
| --- | --- |
| `id` | ID da aprovação de adoção, único no emissor. |
| `scope` | Mesmo escopo completo do binding. |
| `licenseId` | Licença estável que poderá consumir esta autorização. |
| `planBinding` | Mapping completo, incluindo referência imutável do catálogo. |
| `expectedProjectionSha256` | Fingerprint do documento local exato revisado. |
| `expiresAt` | Prazo UTC com milissegundos para uso da autorização. |

`expected_version: 0` exige ausência da aprovação. Uma revisão exige sua versão exata e uma nova referência humana auditável. A CLI grava somente a autorização. O Command ainda precisa provar pagamento e entregar a operação compatível; o receptor consome a autorização junto com assinatura, state, inbox e auditoria, no mesmo commit. O resultado preserva ID e `createdAt` locais. Mudança posterior da assinatura, expiração da aprovação ou revogação antes do commit impede a adoção.

Para revogar, usar `operation: "revoke_adoption"`, versão atual maior que zero e `input` com exatamente `scope` e `id`. O fluxo é novamente dry-run e depois aplicação explícita. Uma autorização `CONSUMED` não pode ser revogada ou reemitida como se a licença não tivesse sido aplicada. Correção comercial de direito aplicado é política C06; não remover documentos para tentar desfazer C04.

## 7. Entrega S2S, recibos e diagnóstico

As rotas exatas são `POST /internal/v1/command/licenses/apply` e `POST /internal/v1/command/licenses/receipt`. O router autentica os bytes, confere a janela de relógio e reserva nonce durável antes de acessar o domínio. O binding de escrita é a primeira leitura na transação; escopo negado não consulta tenant, assinatura, state, adoção ou inbox. A autoridade privada e o deadline são revalidados em cada tentativa da transação e imediatamente antes de concluir seu callback. Uma falha nessa etapa desfaz as escritas ainda não confirmadas; um commit já confirmado continua sujeito à recuperação de ACK por recibo. Um emissor revogado não recebe recibo histórico.

Uma aplicação nova exige o catálogo congelado, revisão sucessora e fingerprint corrente. Uma extensão exige assinatura já gerida, `ACTIVE` e vigente, o mesmo mapping, fim posterior e início da nova janela paga exatamente igual ao fim anterior. A projeção acumulada conserva o início existente. Não admitir lacuna, sobreposição paga, plano trocado ou reativação após expiração por este caminho.

Duplicata exata já aplicada devolve seu recibo histórico antes das precondições mutáveis de uma operação nova. O recibo continua identificável após outra revisão, expiração ou consumo da adoção. O resultado separa esse fato histórico da integridade/revisão atual.

| Resultado | Conduta |
| --- | --- |
| `APPLIED` / `ALREADY_APPLIED` | Sender deve verificar assinatura, escopo, comando e hash de negócio do recibo. |
| `NOT_FOUND` | Ausência observada naquele instante; uma tentativa anterior ainda pode estar em trânsito. Não criar novo comando por isso. |
| Timeout, 503, ACK inválido ou truncado | Resultado incerto; consultar o recibo da operação exata. |
| Conflito de revisão, corpo, fingerprint, adoção ou mapping | Bloquear e reconciliar. Não alterar ID, hash ou expected revision para forçar a aplicação. |
| `COMMAND_LICENSE_SCOPE_DENIED` | Conferir revogação, expiração, geração e escopo do binding autorizado. Não substituir por credencial C08. |
| Erro administrativo de versão | Conferir documento/auditoria atuais e revisar um novo manifesto; não fazer retry com incremento automático. |

Erros de transporte de uma tentativa `apply` não são prova de ausência de commit. Mesmo quando houver mensagem assinada, a evidência de aplicação é o recibo durável exato. A repetição admissível conserva comando e bytes de negócio, usando novo nonce após revalidação no Command.

Não aplicar TTL aos recibos, state, bindings ou histórico de adoção. A expiração/limpeza eventual dos nonces não deve alterar a idempotência de negócio. Não fazer rollback sobrescrevendo a assinatura com uma revisão antiga.

## 8. Validação isolada e fechamento

Os testes de domínio/HTTP/CLI usam dados sintéticos. As transações, concorrência, revogação, rollback, perda de ACK e despacho da CLI são exercitados no Firestore Emulator pelo harness canônico:

```bash
./node_modules/.bin/vitest run tests/commandLicenseDomain.test.ts tests/commandLicenseRouter.test.ts tests/commandLicenseAdmin.test.ts
env -u GOOGLE_APPLICATION_CREDENTIALS NODE_ENV=test T10_FIRESTORE_EMULATOR=true FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 FIREBASE_PROJECT_ID=demo-atendevende-t10 METADATA_SERVER_DETECTION=none bash scripts/t13FirestoreEmulatorHarness.sh command-license ./node_modules/.bin/vitest run tests/commandLicenseFirestore.test.ts
```

Usar uma única instância do harness na porta 8089. A suíte cria tenants isolados com IDs aleatórios; não reutiliza projeto real. Os testes privados verificam arquivos, flags, alvo, validação antes de storage, dry-run, CAS e sanitização. Os de Firestore comprovam commit conjunto de assinatura/state/inbox/auditoria/consumo, histórico exato, concorrência e ausência de escrita parcial.

O fechamento C04 exige também o contrato cruzado com o sender Command, PostgreSQL descartável, matriz de regras de cliente, build/typecheck, regressão, segurança e CI nos SHAs exatos dos dois repositórios, conforme ADR-018. Esta suíte do receptor não substitui esses gates nem certifica C05, C06, IAM real, homologação externa ou go-live.
