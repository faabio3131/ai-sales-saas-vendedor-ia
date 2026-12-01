# Command C08 — conexão e leitura autenticada do AtendeVendeIA

## Ordem, predecessor e alcance

Em 30/11/2026, após o fechamento da PR #44, o Diretor determinou retomar o
cronograma e dar sequência. A integração com o Command é a próxima frente já
registrada na matriz funcional. O predecessor está entregue: candidata
`26634c7c1dd1fb307941755414752a4256243543`, merge
`fe33eb1e65c195428f88b1b22c91b74a68c5191b`, Project Validation pós-merge
[46522999612](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46522999612)
e NFCore pós-merge
[46522999099](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46522999099)
aprovados. O registro final é a
[PR #44](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/44).

Esta unidade implementa a conexão C08 e a leitura C07 do estado existente:
saúde do protocolo, assinaturas/planos locais e consumo cognitivo persistido.
Não concede autenticação de usuário, membership, licença, prazo de assinatura,
quota, pagamento, envio ou autoridade de execução ao Command. O único write do
receptor é a reserva técnica de nonce para impedir replay. C04/C05/C06
(entrega de licença, enforcement de consumo e lifecycle) precisam de sua
contraparte específica antes de serem declarados integrados.

### Reconciliação da contraparte

Command canônico: `faabio3131/FM-CONTROL-CENTER`, main inspecionada
`ca411fe07555cf8422be51f8690131d69cd5a2a1`. Sua PR #206 já contém a unidade
receptiva universal C07/C08 e será reconciliada sobre essa main, preservando os
adapters Kordena, IRON e NFCore. A integração antiga `VENDEATENDEIA` pertence ao
Assistant Base/Core: não é um alias deste repositório e não autoriza importar
seu catálogo ou seus comandos comerciais.

O AtendeVendeIA mantém os planos BASIC/STANDARD/PRO/PREMIUM aprovados na T12,
seus entitlements, a autonomia separada do plano e o Core cognitivo vertical.
O perfil nativo usa slug `atendevendeia` e contratos próprios versionados. O
adapter universal receptivo da PR #206 usa GET/Bearer e outro schema; a presença
dos dois no Command não é prova de compatibilidade entre os protocolos.

## Autoridades e dados permitidos

| Dado | Fonte e significado |
|---|---|
| Produto, preço, cliente comercial, cobrança FM | Domínio corporativo existente do Command; esta leitura não cria nem confirma cobrança. |
| Tenant e assinatura local | Documentos canônicos existentes no Firestore do AtendeVendeIA. Tenant configurado sem documento válido é indisponibilidade; assinatura ausente de tenant existente é explicitamente ausente. |
| Features e limites configurados | Catálogo local de planos e limites efetivos válidos da assinatura; consultar um limite não prova enforcement nem consumo. |
| Medição de IA | Eventos já persistidos em `cognitiveUsageEvents`, separados por tenant autorizado e janela. São registros de tentativas, não fatura, pagamento ou reservas de quota. |
| Custos de IA | Estimativas existentes em micro USD, eventos sem custo conhecido e baseline sem modelo pago contados separadamente; não há conversão cambial nem custo inventado. |
| Autorização da leitura | Binding privado explícito de organização Command, produto, fonte, chave, tipos de leitura e tenants locais. Headers ou payload isolados não concedem escopo. |

Clientes consumidores, conversas, mensagens, prompts, respostas, contatos,
notas fiscais e o faturamento dos estabelecimentos não integram os DTOs.
IDs de conta/assinatura local necessários ao vínculo corporativo são restritos
à fonte autenticada; o painel corporativo projeta agregados permitidos.

## Contrato de rede v1

Endpoint: `POST /internal/v1/command/read`, sem query string ou path alternativo.
Corpo JSON UTF-8 exato, até 2 KiB, sem compressão:

```json
{"schema_version":"atendevendeia.command.read.v1","kind":"commercial"}
```

`kind` admite `health`, `commercial` e `usage`. Somente `usage` pode informar
`window_days` inteiro de 1 a 31 (padrão 7). Não existe seletor de tenant no
corpo: a lista de tenants vem exclusivamente do binding privado.

Headers obrigatórios: `x-fm-command-tenant`, `x-fm-command-product`,
`x-fm-command-source`, `x-fm-command-key-id`, `x-fm-command-timestamp`,
`x-fm-command-nonce` e `x-fm-command-signature`. Timestamp é Unix em segundos;
nonce tem 32 dígitos hexadecimais e assinatura tem 64. A janela admite até
300 segundos no passado e 30 no futuro.

A entrada de HMAC-SHA256 é a junção com LF dos campos, nesta ordem:

```text
ATENDEVENDEIA-COMMAND-READ-V1
POST
/internal/v1/command/read
commandTenantId
commandProductId
commandSourceId
keyId
timestamp
nonce
sha256(rawBody)
```

O receptor valida a identidade exata e a assinatura antes de reservar o nonce
e ler o domínio. A reserva usa criação atômica no Firestore, por binding e
nonce; persistir ou atrasar limpeza de TTL nunca autoriza replay. Falha de
persistência não permite prosseguir. Uma consulta futura usa nonce novo.

Resposta de sucesso:

```json
{
  "schema_version":"atendevendeia.command.read-response.v1",
  "kind":"commercial",
  "scope":{"command_tenant_id":"...","command_product_id":"...","command_source_id":"..."},
  "as_of":"2026-11-30T22:00:00.000Z",
  "request_nonce":"...",
  "data":{}
}
```

O header `x-fm-command-response-signature` autentica a junção LF de
`ATENDEVENDEIA-COMMAND-READ-RESPONSE-V1`, nonce da requisição, status HTTP e
SHA-256 dos bytes JSON da resposta. O Command verifica assinatura, nonce,
identidade, tipo, schema e prazo antes de usar os dados. Erros são códigos
sanitizados; erro ou ausência de prova nunca vira snapshot vazio.

HTTPS com origem exata autorizada, validação TLS normal, redirecionamentos
proibidos, prazo total e limite do corpo são obrigatórios no cliente. O ensaio
interno usa CA sintética local explicitamente confiada, sem desativar TLS.

## Bindings privados e revogação

O endpoint permanece OFF por padrão. Para um ambiente autorizado são exigidos
`COMMAND_READ_ENABLED=true` e `COMMAND_READ_BINDINGS_FILE`. Schema do arquivo:
`atendevendeia.command.read-bindings.v1`; a lista `bindings` contém `keyId`,
`commandTenantId`, `commandProductId`, `commandSourceId`, `localTenantIds`,
`secretFile`, `enabled`, `expiresAt` e `kinds`.

Cada fonte usa exatamente `health` e um domínio (`commercial` ou `usage`).
Fontes e chaves dos dois domínios são independentes; um binding não pode
combinar dados comerciais e consumo. O segredo é ASCII imprimível de 32 a
4.096 caracteres, com espaços externos removidos antes do HMAC nos dois lados.

O arquivo e os secrets têm dono correto, modo privado, limites de tamanho,
um link e leitura sem seguir symlink final. Chaves/fontes ambíguas, secrets
compartilhados indevidamente, IDs inválidos, expiração e ausência de configuração
falham fechados. Nenhum segredo está no Source.config, payload, log ou browser.
A configuração e a chave são relidas antes de autenticar e antes de assinar a
resposta; revogação ou alteração durante a leitura impede liberar o resultado.

No Command, o registro privado correspondente também vincula a origem HTTPS e
o domínio comercial/uso à organização, produto e fonte exatos. O cadastro C08
usa referências de segredo, não seu conteúdo. Produto e fonte persistidos
devem continuar autorizados antes/depois do I/O e na ingestão transacional;
um resultado antigo não reativa produto desabilitado.

## Schemas dos dados e limites

`atendevendeia.fmcc.commercial.v1` apresenta contas locais mínimas, assinatura
local, entitlement observado e os quatro planos do catálogo. Trials,
product_accounts, preços e pagamentos não disponíveis são declarados na
coverage; arrays vazios dessas coleções não provam contagem zero de uma
operação integrada. `facts` descreve somente o snapshot da assinatura local.

`atendevendeia.fmcc.operational-usage.v1` agrupa os eventos persistidos por
capability, provider, model e outcome. Tokens conhecidos e eventos sem medição
ficam separados; custo estimado conhecido, desconhecido e baseline sem modelo
pago também. A coverage declara `RECORDED_EVENTS_ONLY` e
`quota_enforcement=NOT_INTEGRATED`. Não somar esses registros como faturamento
ou apresentar ausência de eventos como prova de consumo global zero.

O envelope suporta até 100 bindings, 100 tenants por binding, 5.000 eventos
na janela, 500 grupos e resposta de 1 MiB. Exceder o limite ou encontrar fonte
corrompida falha integralmente, sem total parcial. O índice de consulta é
declarativo; sua implantação externa é um gate operacional próprio.

## Aceite desta unidade

- Contrato, autenticação dos dois sentidos, escopo e replay testados.
- Duas fontes/contas sintéticas separadas; troca de empresa/produto/fonte não
  concede leitura, e revogação durante I/O bloqueia resposta/ingestão.
- Ausência de assinatura, fonte corrompida, limites, timeout e custo desconhecido
  têm resultados explícitos; nenhuma concessão de licença ou quota.
- Client Command real → HTTPS local → router Atende real → Firestore emulador,
  com certificado sintético, configuração privada e nonce persistido.
- Ingestão Command condicionada transacionalmente ao produto/fonte atual,
  sem lote parcial; rollback testado em PostgreSQL descartável.
- Interface, caminhos de navegação, RBAC e compatibilidade dos adapters atuais
  preservados, inclusive as mudanças únicas da PR #206.
- Build, typecheck, segurança, testes consolidados, CI integral do SHA exato e
  revisão técnica interna obrigatórios. Resultado final fica na PR correspondente.

## Promoção e próxima dependência

A main do Command aciona `deploy-contabo-command.yml` em mudanças de código.
O arquivo cita aprovação do environment `production-contabo`, mas o gate
efetivo do ambiente não foi comprovado pelo conector. A autorização de
construção não é autorização de operação produtiva: preparar e validar a
candidata antes da decisão de promoção, sem alterar esse workflow para
contornar a separação.

Após esta unidade, o contrato específico de entrega/licença C04 e os gates
de consumo/lifecycle C05/C06 precisam aderir às autoridades comerciais e ao
catálogo T12. O readback entregue aqui fornece evidência, mas não substitui
outbox/ACK, política de vigência ou enforcement transacional. A certificação
total da V1.0 pelo Claude Code mantém seu marco final.
