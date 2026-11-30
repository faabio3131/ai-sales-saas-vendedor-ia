# FH-04 — Runbook de capacidade, reconciliação e rollback interno

## Autoridade e fronteira

ADR horizontal aprovada pelo Diretor em 30/11/2026. T05/T12 continuam com autoridade independente; a nova leitura é paralela, somente OWNER/ADMIN com membership, plano e capability vigentes. Nenhuma escrita de saldo, cobrança, reatribuição histórica, cutover, migração em produção ou autorização comercial decorre deste documento. Certificação integral pelo Claude Code somente ao final da V1.0.

Base FH-03: SHA 0ef95987716d533da9779f03078e5a73aa740195, CI #777 tentativa 2 SUCCESS 47/47, 24/24 sondas SDK. A tentativa 1 falhou em uma sonda SDK isolada; 101 avisos lock timeout na tentativa 2 e zero avisos invalid/closed. Issue #41 continua aberta. Links: https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46429990621/attempts/2 e https://github.com/faabio3131/ai-sales-saas-vendedor-ia/issues/41#issuecomment-7280535538.

## Leitura e envelope de capacidade

- Paginação por caminho completo de documento, páginas de até 250, mesma transação read-only. A leitura adicional distingue limite exato de truncamento; não emitir resultado parcial. Coleções por grupo preservam IDs curtos iguais em unidades distintas.
- Limites por fonte: 10.000 registros de inventário/cotações/pagamentos, 5.000 entidades de varejo/agenda por fonte, até 60.000 eventos T04, 20.000 fatos fiscais de cotação. Até 40.000 versões em cada reconstrução setorial e de cotação, sujeitas ao limite global.
- Orçamento compartilhado das leituras de evidências: 120.000 documentos retornados, 16.000 solicitações de leitura, 90 segundos de tempo decorrido conferido antes/depois das chamadas e antes da projeção; metadados iniciais de autoridade têm leituras fixas adicionais. Não é timeout de rede nem garantia de latência; SDK/Firestore mantêm seus deadlines. Grupos de histórico com até oito operações em voo, sem repetição automática nem publicação parcial.
- Esgotamento, cursor repetido, histórico excedente ou fonte não reconciliada resultam em indisponibilidade, não saldo zero. Não aumentar limites para fazer CI passar.
- A leitura ainda é proporcional ao inventário global do tenant e ao histórico da unidade. Não é projeção incremental persistida nem comprovação de capacidade irrestrita em produção. Se o volume exceder este envelope, o futuro mecanismo de materialização por unidade/partição temporal deve garantir revisão/fingerprint, invalidação atômica e paridade antes de ser autoridade. Não liberar um total cacheado obsoleto como atual.

## Paridade e evidência de diferença

1. Usar o mesmo tenant, unidade, janela, timezone, asOf e fonte canônica. Rejeitar referência de outro escopo/período ou métricas internamente inválidas.
2. Comparar recebimentos PSP + manuais, estornos e líquido com T05. Diferença assinada horizontal menos T05, em centavos. Se evidência/escopo não comprovados, diferença nula. Diferença não zero torna o domínio alimentar REVIEW_REQUIRED e agregado indisponível. Nenhum cálculo substitui a autoridade T05.
3. Repetir leitura sem alteração da fonte e com o mesmo relógio para provar determinismo; comparar também cortes anteriores a estornos posteriores. Não confundir valor de cotação/serviço com recebimento. Legados sem unidade continuam excluídos; atribuição positiva exige evidência histórica verificável e aprovação auditável, sem reescrever o original.
4. No caso de falha, preservar SHA, logs, período, motivo e diferença; nunca exportar referência PSP bruta, credenciais ou contato. Reconciliar o evento na fonte canônica e repetir a leitura; não editar projeção para forçar equivalência.

## Rollback de leitura (procedimento, não autorização de deploy)

- Configuração de servidor HORIZONTAL_FINANCE_READ_MODE: ausência ou PARALLEL permite somente a leitura paralela; DISABLED (ou qualquer valor inválido) rejeita report/ask com 503 HORIZONTAL_FINANCE_READ_DISABLED. Não existe modo CUTOVER. Nenhuma configuração de produção foi modificada.
- Em ambiente autorizado, desabilitar somente o novo endpoint e confirmar 503 em GET report e POST ask. T05 e T12 permanecem sujeitos a suas próprias permissões e continuam operando. O painel remove resultados horizontais anteriores ao atualizar, não substitui por total zero. A resposta horizontal válida usa Cache-Control no-store.
- Para restaurar, após causa corrigida e CI verde do SHA exato, configurar PARALLEL no ambiente autorizado, validar sessão/membership, escopo, diferenças, dados não alterados e relatórios anteriores. Não substituir o T05. Registrar toda intervenção; não fazer rollback de migração inexistente.
- Em produção, qualquer alteração desta configuração ou deploy depende de autorização específica. As verificações nesta etapa são somente em fixtures e emulador.

## Gates FH-04 da candidata

- Teste unitário de 6.001 documentos sintéticos no paginador, limite exato e excedente, orçamento de tempo/documentos/RPC, cursor repetido e limite de concorrência.
- Firestore emulador: 501 documentos de duas unidades em coleção-grupo com IDs curtos repetidos, leitura ordenada sem perda, orçamento e overflow fail-closed.
- Teste de paridade com diferenças assinadas, divergência de escopo/janela, reconstrução de recebimento e estorno; testes cumulativos das seis verticais e dois modos, concorrência e recuperação PSP GET.
- HTTP autenticado: rollback de report/ask, continuidade de T05/T12, restauração; browser: indisponibilidade e recuperação sem valor horizontal obsoleto. CI integral do SHA candidato, inclusive SDK isolado, permanece obrigatória.
- Somente registrar resultado após executar e verificar evidências. Não declarar escala de produção nem atribuição histórica sem prova. Caso haja regressão, corrigir causa e manter gate. FH-04 não implica certificação final da V1.0.

## Evidência do gate FH-04

CI #778 (46433623581), SHA 48d1ea8ccd7ee0d43a97641f276314607fe06f22, SUCCESS 47/47, 988 testes principais, 6/6 financeiro emulador, 23/23 T12, 17/17 Evolution, 24/24 SDK, browser PASS. 102 avisos de lock timeout, zero invalid/closed; #41 permanece aberta. Gate interno aprovado neste envelope, sem extrapolar capacidade de produção, sem alteração de autoridade. Evidência vinculada ao SHA exato.
