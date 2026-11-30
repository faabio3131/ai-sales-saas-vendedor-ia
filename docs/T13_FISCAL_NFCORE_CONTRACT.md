# T13.5 — Fiscal source contract for NFCore (internal; no issuance)

The AtendeVendeIA role is **producer of auditable commercial source facts**. NFCore is
the separate fiscal engine and authority for tax classification, readiness, document
choice and emission. None of the events below authorizes an NF-e, NFC-e or NFS-e.
No NFCore API credential or commercial activation is presumed.


## Estado vigente da engenharia — 30/11/2026

O consumidor possui adapter S2S, journal Firestore, interface autenticada de
cadastro/proposta/revisão/preparação e resolução privada multitenant por unidade.
O contrato conjunto `nfcore.sales-preparation/v1` e sua extensão governada são
ensaiados contra o servidor NFCore real pinado em
`dcef6466d4f9679c3657ac5f035cad67852b100d` (PR #640), sem modificar esse repositório.
O caminho comprovado usa duas empresas e contas fiscais sintéticas independentes,
mesma instância HTTP, grants exatos, aprovação humana sintética no NFCore,
assinatura de preparação, ACK persistido e replay. Cadastro de serviços tem a
classificação governada disponível; o pack sales continua sem preparação NFS-e.

As antigas lacunas de ausência de adapter, interface, contrato de preparação,
separação de chaves HTTP/canônica e E2E do motor real foram implementadas no
alcance descrito em `NFCORE_GOVERNED_CONSUMER_E2E.md` e
`NFCORE_MULTITENANT_WORKSPACE_RUNBOOK.md`. Não devem permanecer como bloqueios
internos abertos dessa preparação. O gate de promoção continua sendo a CI do
SHA final, sem presumir o resultado de uma CI anterior.

O alcance é cadastro/revisão governados e preparação NF-e/NFC-e em homologation,
com os métodos, jurisdições, fontes e provas aceitos pelo contrato vigente.
Transmissão fiscal real, preparação NFS-e e extensões de pack não implementadas
não são certificadas por esses ensaios; são capacidades distintas, não tarefas
externas que o consumidor pudesse presumir já concluídas. NFCore permanece a
única autoridade fiscal. A ordem atual do Diretor autoriza merge da engenharia
AtendeVendeIA após seus gates, sem promover NFCore ou habilitar produção.

| Vertical/source | Intent state | Potential document | Important limitation |
|---|---|---|---|
| Retail, PSP GET verified and completed | PENDING_FISCAL_CLASSIFICATION | NFC-e/NF-e | NFCore still requires taxpayer, jurisdiction, fiscal recipient, tax codes, readiness |
| Retail, manually recorded | BLOCKED_MANUAL_SETTLEMENT_REVIEW | NFC-e/NF-e | Merchant declaration is **not** PSP/bank settlement proof |
| Service booking completed | BLOCKED_SERVICE_NFSE_CONTRACT | NFS-e only | Deposit is **partial**, and services contract/jurisdiction must be confirmed |
| Service without price | BLOCKED_AMOUNT_INTEGRITY | NFS-e candidate only | Cannot invent the amount |
| Existing food quote sale | PENDING_FISCAL_CLASSIFICATION or BLOCKED_UNSUPPORTED_SALE_CONTENT | NFC-e/NF-e | Existing sales pack does not authorize services |

Internal implementation: transactional source facts in `multisectorFiscalIntents`
during first retail/service completion, linked to tenant, unit, original source,
version and fingerprint. Every record states
`automaticIssuanceAuthorized=false`, `externalFiscalDocumentId=null`,
`nfcoreCapabilityCheckRequired=true` and `fiscalScopeBindingRequired=true`.
The adapter must never issue solely because a payment was settled.

Before any eventual real NFCore call: business fiscal identity, correct issuer
tenant/unit, approved document kind and NFCore use case, legal authorization,
tax code and municipal/UF readiness, NFCore-issued idempotency token and a real
NFCore acknowledgement. Refund, fiscal cancellation and adjustment are different
state machines and must not be inferred from a PSP payment status. NFCore
credential onboarding, taxpayer approval, regulatory homologation and
production go-live are **external** tasks. The implemented preparation adapter
and prepared-document ACK do not certify end-to-end issuance. Any future
issuance claim must supply its own authorized implementation and evidence.

Internal T13.5 contract reconciliation does not certify fiscal issuance.

## Historical PSP credential provenance — T13.2
The historic PSP resolver can automatically reopen an archived connection **only**
when it contains an immutable, explicitly numbered Google Secret Manager secret
version, passes the tenant/provider/recipient binding and matches the stored
connection fingerprint. Operations can provision that reference using
`attachVault(tenant, provider, 'GOOGLE', projectId, secretVersion)`.

`/versions/latest`, mutable mounted files and legacy records without a
verified binding MUST fail closed and enter human financial reconciliation.
No client API may select an arbitrary vault path or supply raw bank secrets.
Preservation of old immutable secret versions is an operational requirement.

## Histórico da candidata inicial — 30/11/2026

Este checkpoint registra os bloqueios encontrados antes da extensão conjunta e do E2E. O estado vigente acima e os runbooks posteriores substituem essas pendências no alcance já implementado.

### Candidata de integração AtendeVendeIA → NFCore

Diretor autorizou a execução integral após CI #781 tentativa 2. Base NFCore `3b13071e2f11e32b38a9268bf9433960449fe7e1` (main observado, não modificado), contrato OpenAPI 1.1.0 e payload de capability 1.0.0. Cópia exata dos três artefatos em `tests/fixtures/nfcore-v1`, origem `contracts/v1`. Blobs de origem: OpenAPI 51c92d3fa568fa87368160f75526f1a378201bbe, schema 303a6b71e45d4c7703e14c9e7a2f6ff325ca40f2, manifesto 2f17e528603df9b133a5f98ba0607dc413a8b471.

### Implementação candidata e limites

- Transporte HTTP real S2S com namespace `fm.vendedor-ia`, credencial workload, bearer, tenant/unidade exatos, ambiente fixo homologation, correlation ID, TLS para destinos reais, sem redirects, resposta limitada, timeout e erros sanitizados. Consulta de prontidão e query de chave fiscal não conferem autoridade de emissão. A configuração de destino é privada, não vem do frontend.
- Captura consistente e idempotente de fontes QUOTE_SALE, RETAIL, SERVICE_BOOKING e FOOD_ORDER por registro explícito, conferência de pagamento/cotação/itens ou pedido/intent vigente, sem atribuir legados nem usar pagamento devolvido como autorização. Manual, serviços, preço ausente e fontes incompletas permanecem bloqueados. Captura de food é sob demanda em transação de leitura+registro da evidência; não é backfill nem captura atômica na transação de pagamento. Nenhuma alteração em autoridade financeira.
- Journal `nfcoreSourceSnapshots` e `nfcoreCapabilityObservations`, hash canônico, revalidação transacional da fonte após HTTP, sem dados de destinatário ou segredo, sem editar estados de pagamentos/documentos. Positivo continua apenas observação. Entrypoint isolado `npm run run:nfcore-readiness` com flag explícita (default desligado), sem montagem de rota ou cron; consulta um registro de origem por execução.
- Transporte preparado do runtime (`document_id`, resposta de lifecycle, issue e reconcile) e journal de ACK/resultado incerto qualificados **exclusivamente em loopback HTTP e Firestore demo**. Tentativa reservada antes da mutação simulada; não reenvia emissão incerta; reconcilia o mesmo documento com chave separada; CAS para ACK. `nfcoreSyntheticAttempts` não é registro fiscal real; sempre `synthetic=true`, `externalFiscalDocumentId=null`, `automaticIssuanceAuthorized=false`. Um resultado de reconciliação também incerto exige revisão; não há retomada real automática. Não disponibilizar métodos de mutação em ambiente real.
- Corrigida serialização de opcionais undefined no handoff de cotação e verificação de divergência de itens na criação idempotente. Regras ativas de referência deny-all preservadas, sem novas permissões de cliente.

### Bloqueios INTERNOS identificados no checkpoint inicial

1. A API pública `IssuanceRequest` exige `contract_version, operation, document`; `src/kordena_fiscal/runtime/provider_issuance_handler.py` do NFCore aceita apenas `document_id` previamente preparado (preflight consulta autoridade fiscal). A rota de preparação encontrada, `/v1/portal/operations/prepareNativeSale`, pertence à autoridade humana do Portal. Não existe na evidência revisada um contrato S2S autorizado que vincule operação comercial desta origem ao documento preparado, com prova de tenant/unidade/ambiente e revisão. O runtime também retorna envelope diferente do IssuanceResponse/ReconciliationResponse público. Não enviar o payload neutro para essa rota, não simular sessão humana nem inventar endpoint.
2. `contract_packs/sales.py` do NFCore autoriza somente `nfce-sale` e `nfe-sale`. NFS-e de serviços exige extensão formal do pack, vínculo de prestação/valor e classificação autorizados pelo NFCore. Depósito não representa quitação de serviço.
3. A superfície revisada não prova seleção fiscal, dados completos do destinatário, política/registro de produtos/serviços, preparação e ACK reais ligados à fonte. Implementar captura governada dos fatos faltantes e contrato S2S fonte→preparação→referência→emissão/reconciliação nos dois produtos, com testes internos ponta a ponta usando o servidor NFCore real em sandbox. Não substituir o motor NFCore por simulador do consumidor; fixtures atuais provam transporte e journal, não interoperabilidade completa.
4. Separar Idempotency-Key de HTTP (estável e exigida pelo Bridge) da chave canônica da preparação fiscal mantida pelo NFCore. O contrato anterior menciona token emitido pelo NFCore; não há contrato de obtenção desse token para o consumidor nas fontes consultadas. Reconciliar essa autoridade na decisão conjunta antes de habilitar mutações.

### Execução privada de readiness (não executar em produção real neste checkpoint)

Depois de build, somente quando a autoridade operacional autorizar e a credencial/escopo forem provisionados no NFCore: `NFCORE_READINESS_ENABLED=true`, `NFCORE_BRIDGE_ORIGIN`, `NFCORE_BRIDGE_TENANT_ID`, `NFCORE_BRIDGE_UNIT_ID`, `NFCORE_BRIDGE_CREDENTIAL_ID`, `NFCORE_BRIDGE_SECRET_FILE` (arquivo dedicado regular, sem symlink, sem permissão de grupo/outros), `NFCORE_SOURCE_DOMAIN`, `NFCORE_SOURCE_RECORD_ID`, `NFCORE_DOCUMENT_KIND`, `NFCORE_STATE_CODE`, `NFCORE_MUNICIPALITY_IBGE_CODE` quando aplicável. Nenhuma URL/credencial real foi escolhida. Só imprime estado de readiness sem segredos. `npm run run:nfcore-readiness` não agenda emissão nem abre endpoint de usuário.

### Aceite

Build/typecheck, testes unitários e HTTP local, journal Firestore emulador na suíte T12, segurança, cobertura e CI cumulativa do SHA novo. Sem afirmar 100% antes de fechar os bloqueios internos 1–4 e comprovar integração real do servidor NFCore em ambiente sintético. Credenciais, CNPJ/CPF e aprovação de contribuinte reais, homologação fiscal e go-live são EXTERNOS, não impedem engenharia futura. O NFCore não foi modificado nesta candidata para preservar sua ordem de governança (#625-05/T21). Nenhum merge/deploy/produção.


## Incremento coordenado autorizado — Sales Preparation v1

Diretor autorizou em 30/11/2026 a construção nos dois repositórios, em branches isoladas. NFCore [PR #640](https://github.com/faabio3131/nf-core-v001/pull/640) na branch `feat/atendevendeia-sales-preparation-v1`, candidata observada `443f3daf6b70374ba4ae1d005dca0b834b877ffe`. Contrato aditivo `nfcore.sales-preparation/v1`, cópia exata em `tests/fixtures/nfcore-v1/sales-preparation.schema.json`. Nova operação `POST /v1/sales/preparations`, permissão distinta `fiscal.sale.prepare`, homologation e grant exato; runtime NFCore opt-in em staging. Nenhuma autoridade de ISSUE foi concedida.

AtendeVendeIA constrói o payload dos fatos comerciais atuais QUOTE_SALE, RETAIL e FOOD_ORDER com PSP PIX integral, seleção explícita NF-e/NFC-e, jurisdição SP/MG, revisão vinculada a snapshot/fingerprint, mapeamento explícito por linha e alocação de desconto/frete conservando exatamente o total em centavos. Destinatário completo para NF-e; NFC-e permite null explícito conforme autoridade fiscal. Não inferir classificação, produtos fiscais, taxas, destinatário, política ou método. Serviços/NFS-e, outros métodos e unidades sem política estão bloqueados.

Journal `nfcoreSalePreparations`: reserva com lease/CAS antes de HTTP, digest do payload e chave estável por origem, reenvio idempotente de **preparação** apenas com fatos idênticos, validação da resposta/escopo e referência preparada. ACK real de preparação é preservado em SOURCE_CHANGED_REVIEW se a fonte mudar/refund durante HTTP. PREPARED não significa nota emitida: externalFiscalDocumentId=null, automaticIssuanceAuthorized=false. Sem PII de destinatário ou segredo no journal/log. Entrypoint privado `npm run run:nfcore-prepare-sale` usa configuração NFCORE_SALES_PREPARATION_ENABLED=true (default desligado), mesmas variáveis de conexão/seleção do readiness e NFCORE_SALE_REVIEW_FILE (arquivo privado regular, modo sem acesso grupo/outros, contém objeto ReviewedSaleFacts com os campos documentados no código). Não há rota de usuário, agendamento ou ativação real.

Gate: testes unitários, HTTP loopback e Firestore emulador no consumidor; runtime NFCore HTTP real com preparação, assinatura sintética, XSD e banco em sua CI. O E2E inter-repositórios executando o consumidor real contra o runtime NFCore ainda deve ser demonstrado; não usar fixtures como prova dessa integração. Pendências internas: captura/gestão governada de cadastro e revisão fiscal (hoje arquivo privado explícito), demais meios de pagamento/jurisdições, extensão sales/NFS-e, readiness real e emissão/reconciliação S2S ligada à preparação e ACK fiscal. Nenhum merge/deploy, nenhuma emissão real, nenhuma alteração em T21 ou #625-05. CI integral das duas candidatas obrigatória; Claude Code ao final.
