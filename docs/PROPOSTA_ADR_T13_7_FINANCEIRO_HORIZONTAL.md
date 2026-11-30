# Proposta de ADR — Financeiro horizontal T13.7 (PENDENTE DE APROVAÇÃO)

## Problema e limites da autoridade vigente

ADR-006 certifica o ledger T03/T04 de pedidos e recebimentos de alimentação. T12 certifica coortes de estado atual para comércio e serviços. Quote e Payment históricos contêm tenantId, mas não unitId canônico; o motor de vendas geral não tem atribuição financeira por unidade verificável. Não é correto converter cotações, preços de serviços ou comprovantes manuais em recebimentos PSP, nem atribuir toda movimentação a main. A tela por segmento já implementada não resolve esse problema de origem.

## Decisão proposta (não implementada neste commit)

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

Status: PROPOSTA. A aprovação do Diretor é necessária antes de alterar as definições financeiras e contratos canônicos, conforme docs/00_AUTHORITY_AND_EXECUTION_RULES.md. A CI verde do relatório de coortes não constitui aprovação deste ADR.

## Preparação interna sem alteração de autoridade — candidata T13.7

A implementação de integridade T05/T12 e a função privada readSectorEvidence preparam provas versionadas, não o ledger horizontal oficial. A reconstrução verifica escopo, continuidade e igualdade com a versão corrente, vínculo PSP, observações de quitação/estorno e registro manual; bloqueia duplicidade entre evidências observadas na unidade e T04. Sem atribuição histórica a main, soma horizontal, nova API ou escrita. Limites de leitura exigem estratégia posterior de projeção para grandes volumes. A aprovação desta proposta continua necessária para contratos financeiros novos, atribuição por unidade, reconciliação entre unidades/domínios, publicação de métricas e eventual substituição do ledger após paridade. A construção interna pode continuar nos contratos vigentes, sem homologação externa.
