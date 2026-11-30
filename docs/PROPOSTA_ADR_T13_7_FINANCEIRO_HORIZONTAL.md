# ADR — Financeiro horizontal T13.7 (APROVADA PELO DIRETOR EM 30/11/2026)

## Problema e limites da autoridade vigente

ADR-006 certifica o ledger T03/T04 de pedidos e recebimentos de alimentação. T12 certifica coortes de estado atual para comércio e serviços. Quote e Payment históricos contêm tenantId, mas não unitId canônico; o motor de vendas geral não tem atribuição financeira por unidade verificável. Não é correto converter cotações, preços de serviços ou comprovantes manuais em recebimentos PSP, nem atribuir toda movimentação a main. A tela por segmento já implementada não resolve esse problema de origem.

## Decisão aprovada — construção interna

Preservar as fontes T05 e T12, estendendo a autoridade determinística de recebimentos aos motores já existentes. Para novas operações de cotação/venda/pagamento, capturar tenant e unidade autorizados na criação do compromisso comercial, persistir vínculo imutável nos documentos e eventos posteriores, e rejeitar discrepâncias. A unidade vem de contexto autenticado, perfil vigente e capacidades/assinatura aplicáveis, nunca de um valor não verificado enviado pelo cliente. Não conceder poderes financeiros novos a outros papéis.

Um ledger horizontal derivado de eventos transacionais canônicos deve identificar domínio de origem, entidade e versão, idempotência, moeda/valor inteiro, data comercial, data do recebimento ou estorno e tipo de evidência. A projeção pode ser reconstruída e reconciliada por fonte; nunca contabilizar o mesmo pagamento duas vezes entre pedidos, vendas, reservas e cotações. O ledger alimentar existente continua fonte de referência até equivalência comprovada. Varejo: registrar evidência manual separada de PSP, inclusive estornos. Serviços: depósito recebido não equivale a preço integral ou serviço concluído. Operações externas sem feed verificado ficam explicitamente fora da cobertura.

## Compatibilidade e migração

- Inventariar entidades e eventos por domínio e unidade; definir chaves de identidade e relações causais antes do backfill.
- Históricos sem unidade comprovável permanecem não atribuídos; não preencher main automaticamente. Proposta de reconciliação segregada, com origem verificável e aprovação auditável, sem reescrever fatos históricos.
- Dupla leitura/reconciliação e testes de equivalência para T05; nenhuma troca de autoridade antes de paridade, relatório de diferenças e rollback.
- Sem mudança de stack, PSP, pricing, IAM ou integração Command nesta proposta. Sem mutações em produção.
- Manter OWNER/ADMIN, autenticação/membership e autorização server-side por unidade, política de dados e segregação de papéis. Reutilizar padrões existentes de outbox, CAS e reconciliação; não criar fonte paralela especulativa.
- Disponibilizar métricas e cobertura por domínio; valores não verificáveis permanecem indisponíveis, não zero. Perguntas cognitivas somente selecionam intenções allowlisted; cálculo determinístico e sem exposição de valores ao LLM.

## Gates de implementação interna

Contratos, esquema e ADR aprovado; fixtures de seis verticais e dois modos; autorização e isolamento; duplicidade, falhas parciais, corrida de estados, estorno posterior, reprocessamento e corte temporal; ledger reconstruído e comparado com fonte; históricos sem unidade bloqueados; testes de UI/API/emulador cumulativos. Homologação PSP real e liberação comercial são gates separados.

Status: APROVADA pelo Diretor em 30/11/2026 (manifestação expressa: “APROVADO”). A aprovação autoriza a construção interna dos contratos definidos nesta ADR, não merge, deploy, ativação comercial, IAM, cobrança real ou troca imediata da autoridade T05. Base técnica: c0f83538b12a35b23896297d061af0c10c6c057f, CI #773 / 46422115383 SUCCESS 47/47. Certificação total pelo Claude Code ao final da V1.0.

## Preparação interna sem alteração de autoridade — candidata T13.7

A implementação de integridade T05/T12 e a função privada readSectorEvidence preparam provas versionadas, não o ledger horizontal oficial. A reconstrução verifica escopo, continuidade e igualdade com a versão corrente, vínculo PSP, observações de quitação/estorno e registro manual; bloqueia duplicidade entre evidências observadas na unidade e T04. Sem atribuição histórica a main, soma horizontal, nova API ou escrita. Limites de leitura exigem estratégia posterior de projeção para grandes volumes. Esta preparação precedeu a aprovação. Os novos contratos, atribuição por unidade, reconciliação entre unidades/domínios e publicação de métricas estão autorizados para engenharia interna; eventual substituição do ledger depende de paridade e gates técnicos. A construção interna pode continuar nos contratos vigentes, sem homologação externa.

## Ordem de implementação autorizada

FH-01: vínculo imutável de cotação, itens, pagamento e fatos com unidade, perfil e capability; transações e entitlement QUOTE/PAYMENTS, sem atribuir registros antigos. FH-02: reserva financeira unitária, observação PSP, identidade e conciliação global entre domínios/unidades; migração segregada e reprocessamento. FH-03: ledger histórico reconstruível e paridade T05, cobertura por domínio, API, painel e consultas cognitivas determinísticas. FH-04: testes cumulativos de seis verticais, dois modos, concorrência, estornos, idempotência, RBAC, rollback e documentação. Os códigos FH são subetapas de T13.2/T13.7, não novos blocos de produto. Nenhuma certificação antecipada.

### FH-01 — candidata de código

A criação HTTP de cotação/pagamento passa a exigir `unitId` explícito. O servidor lê membership, perfil vigente, capability CORE_CUSTOMERS e plano QUOTE/PAYMENTS; o cliente não escolhe a revisão de autoridade nem cria vínculo por suposição. Cotações e itens são persistidos atomicamente; a versão aceita é testemunha da reserva única do pagamento. Fatos confirmados/estornados de novos pagamentos vinculados carregam versão, unidade e PSP_GET. Cotações legadas permanecem consultáveis, não aptas a novos compromissos/novas cobranças sem reconciliação. A rota PSP live de cotações continua fail-closed nesta candidata; não habilitar por alteração de flags. Reservas de resultado incerto não são repetidas automaticamente. O contrato de leitura atual permanece T05/T12 até FH-02/03/04 completos e paridade demonstrada.

### FH-02 — candidata de código

CI #774 do SHA f39360d649518f208036cd7ce50ad4f327633eea SUCCESS 47/47. Trava `financialProviderIdentities` por hash de tenant + provedor + referência PSP, aplicada pelos quatro adapters canônicos (Quote Payment, T04, Retail, Booking Deposit) na mesma transação da mutação. Consulta os registros anteriores ao índice, inclusive pendentes e legados, sem precedência de domínio. Índice guarda apenas hash e origem, sem credenciais nem referência PSP em claro; mantém unidade nula para legados e não reatribui. Runtime bancário resolve origem única antes de PSP GET; disputa/órfão/escopo incompatível fail-closed, preservando inbox e reprocessamento existente. Inventário administrativo somente leitura, limitado a 5.000 registros por fonte, relatório determinístico de colisões, índice ausente/órfão, reservas sem resolução e legados segregados; nunca gera total oficial. Recuperação interna de intent vinculado por OWNER/ADMIN, membership, reserva e versão aceita, PSP GET no vínculo histórico; sem criação de nova cobrança, sem estorno presumido. Testes de regressão e emulador adicionados. Não expor API nova nesta etapa. Atribuição histórica positiva exige evidência independente e decisão auditável; nenhuma atribuição automática foi realizada. FH-03/04: completar reconstrução e paridade do ledger, relatórios e consultas, cobertura/escala/rollback; índices e regras somente declarativos, sem implantação. CI do novo HEAD ainda obrigatória.

### FH-03 — candidata de reconstrução paralela

Relatório de unidade baseado em snapshot read-only consistente: fatos determinísticos, origem/domínio/versão, data comercial e data da observação, montante em centavos BRL, PSP/manual separados, estorno na data observada. Provas de cotação e itens + cadeia de pagamento + evento transacional, T04 com outbox e paridade independente com T05, varejo/depósitos via revisões. Identidade conferida com inventário cross-domain e legados excluídos. Fonte sem autorização ou evidência insuficiente não é zero. API `/api/finance-horizontal/units/:unitId/report` e `/ask` para OWNER/ADMIN e membership/plan/capability vigentes; sem mutação nem envio de valores a LLM. Painel paralelo, sem substituir T05/T12. O agregado cobre somente fontes internas habilitadas reconciliadas; não é lucro, saldo bancário ou total de operação externa. A pergunta sobre taxas retorna indisponibilidade. Limites explícitos e FH-04 para escala e rollback; sem backfill de produção ou certificação antecipada.

### FH-04 — candidata de escala e rollback

FH-03 validada pela CI #777 tentativa 2 (47/47); a falha isolada do SDK da tentativa 1 permanece registrada em #41. Paginação sem truncamento, limite compartilhado de leitura, lotes de histórico, diagnóstico de diferença de paridade com validação de referência e rollback de endpoint/UX preservando T05/T12. Runbook e testes internos em `FH04_HORIZONTAL_FINANCE_RUNBOOK.md`. O mecanismo permanece leitura paralela e bounded, não materialização incremental de escala irrestrita. Sem atribuir históricos por inferência ou alterar autoridades. CI candidata e evidências de escala interna ainda obrigatórias; nada implantado em produção.
