# Diagnóstico controlado Firestore — issue #41

Base congelada PR #44: `6d2566a1a0ebac9d2a44e0044ced90524402ef01`. CI #790 tentativa 1 falhou no T11, tentativa 2 passou T11 e demais suítes de domínio, mas falhou em SDK-only shared/parallel n=8 rep=3 (code 3; 1/1 criação, 4/4 documentos, uma rejeição terminal). 23/24 experimentos SDK passaram. Falha anterior #785 também ocorreu em shared/batched, portanto não se assume que getAll resolve.

Experimento pré-definido: mesma aplicação, mesma sonda, lockfile e SDK 9.4.1, Node 22, Java 21, mesmas regras e concorrência; variar somente versão do emulador. Controle 1.19.8 (SHA canônico). Alternativa 1.22.0 conforme metadados oficiais firebase-tools v15.30.0 (https://raw.githubusercontent.com/firebase/firebase-tools/v15.30.0/src/emulator/downloadableEmulatorInfo.json), SHA256 9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c e tamanho 136707194. Falha de integridade interrompe execução; não substitui checksum. Documentação Firebase reconhece diferenças de semântica e liberação de locks entre emulador e produção: https://firebase.google.com/docs/emulator-suite/connect_firestore#transactions.

Três blocos independentes por versão, cada um com T11 e quatro células SDK originais (3/8 concorrentes x 3 repetições). Total planejado: 144 sondas, 72 por versão, 6 execuções T11. Harness diagnóstico replica o canônico, exceto verificação allowlisted do artefato; reinicia emulador por célula. Nenhum retry de job para obter sucesso. Matriz fail-fast false e preservação dos logs mesmo com falha. Comparar completude, rejeições, integridade e avisos por célula e versão. Resultados sem falhas não provam ausência de risco futuro; investigar defeitos da aplicação/SDK/harness quando evidenciados. Não confundir comparação com qualificação definitiva: eventual atualização de emulador ou SDK exige decisão técnica explícita e reexecução da suíte cumulativa com os gates intactos.

Branch exclusivamente diagnóstica; NÃO mesclar. Não modifica PR #44, #45, main, lockfile, testes canônicos, regras, integrações ou produção. O emulador 1.22.0 não está adotado; seu uso restrito a ambiente sintético loopback, projeto demo. CI #790 continua reprovada; T13.7 e #41 abertas. Nenhum deploy/merge/emissão.

## Qualificação adicional — alternativa conservadora e teste de isolamento

Na primeira matriz, 1.19.8 passou 72/72 sondas e 3/3 T11 (174 avisos de lock timeout, zero rejeições). Isso NÃO elimina a recorrência histórica e não comprova a superioridade de outra versão. Pesquisa upstream identificou regressões abertas no 1.22.0: https://github.com/firebase/firebase-tools/issues/11241 (conflito de transação não detectado) e https://github.com/firebase/firebase-tools/issues/11160 (lock timeout após update NOT_FOUND). Portanto 1.22.0 não pode ser promovido simplesmente por passar as sondas antigas.

A segunda matriz qualifica a alternativa anterior 1.21.0, com metadados oficiais firebase-tools v15.24.0: https://raw.githubusercontent.com/firebase/firebase-tools/v15.24.0/src/emulator/downloadableEmulatorInfo.json, SHA256 c3d3680a89d946a90a027365ea14c26c6472a162bcf37f099bbb1ebd66d25e8e, tamanho 138093843. Três blocos integrais adicionais (72 sondas SDK e 3 T11), mais uma verificação adversarial de isolamento em cada bloco e controles em 1.19.8/1.22.0 (60 casos planejados). O probe independente usa consulta projetada/limitada, getAll e collection-group, escrita concorrente e readback; qualquer rejeição terminal ou commit obsoleto reprova. A janela limitada do ensaio não prova ausência de defeitos. Mantidos os testes originais, concorrência, SDK e lockfile, sem introduzir retry ou alterar regras/autoridade. Nenhuma atualização canônica até evidência conclusiva e CI cumulativa da candidata. PR #44 permanece intacta.

## Resultado da segunda matriz — candidato 1.21.0 rejeitado

[Run 46486134271](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46486134271), SHA `7eb092c1c663fee2720d2d061188c058bf90526f`, primeira tentativa, FAILURE:

| Emulador / bloco | SDK | T11 | Probe de isolamento | Resultado |
| --- | --- | --- | --- | --- |
| 1.19.8 / 1 | Não executado neste controle | Não executado | 12/12 | SUCCESS |
| 1.21.0 / 1 | 24/24 | PASS | 12/12 | SUCCESS |
| 1.21.0 / 2 | 23/24 | PASS | 12/12 | FAILURE |
| 1.21.0 / 3 | 23/24 | PASS | 12/12 | FAILURE |
| 1.22.0 / 1 | Não executado neste controle | Não executado | 12/12 | SUCCESS |

As falhas 1.21.0 ocorreram em `shared/batched n=8 rep=2` ([job 142086079625](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46486134271/job/142086079625)) e `shared/parallel n=8 rep=2` ([job 142086080400](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46486134271/job/142086080400)). Ambas: uma rejeição terminal código 3, criação 1/1 e readback 4/4. Total SDK 70/72; nenhuma rejeição foi descartada por haver estado persistido íntegro. Não promover 1.21.0. O histórico já registrava falha 71/72 nessa versão na [qualificação 45917638027](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/issues/41#issuecomment-7206870313); repetir versões não resolve a causa.

O verde dos controles 1.19.8 e 1.22.0 não representa a mesma carga dos três blocos integrais. Os 60/60 probes de isolamento cobrem somente sua receita atual: ela cria resultado não vazio no collection-group, diferente do caso vazio do upstream #11241, e verifica reconhecimento da escrita externa antes do retorno do callback. Não cobre todas as ordens possíveis entre callback e commit nem qualifica o emulador 1.22.0. Esse limite impede usar tal verde como prova de ausência da regressão upstream.

## Hipótese causal específica — retry de leitura abaixo da transação

Fonte primária: [googleapis/google-cloud-node #9693](https://github.com/googleapis/google-cloud-node/issues/9693). Issue aberta, sem correção oficial demonstrada; o candidato é descrito pelo autor como não revisado pelo upstream. A leitura do grafo instalado confirma Firestore 9.4.1, firestore-api 0.7.1, GAX 6.17.0, retry-request 9.1.0 e grpc-js 1.14.7.

No transporte legado, uma falha gRPC antes de headers pode sofrer duas repetições cegas no retry-request. Se uma leitura transacional recebe `10 ABORTED` e o servidor encerra seu ID, as repetições dessa mesma leitura podem receber `3 INVALID_ARGUMENT`; somente o último erro chega ao executor da transação. O SDK repete transações em código 10, mas corretamente não considera todo código 3 recuperável. Os stacks observados (`transactionalRead`, depois `reuseExisting -> create -> batchGetDocuments`) e os dois erros invalid/closed por leitura são compatíveis com esse mecanismo; os logs antigos não capturam diretamente o primeiro código e ID no cliente, portanto essa atribuição ainda é hipótese a testar.

Não alterar `isRetryableTransactionError`, não criar retry de operação/mutação, não reduzir contendores, não trocar Java/JAR e não habilitar `gaxServerStreamingRetries` global. O relato upstream também descreve duplicação em consulta parcial nessa alternativa global; ela não é equivalente ao override restrito.

### Experimento de transporte pré-definido

1. **Contrato determinístico separado:** servidor gRPC sintético loopback com falhas injetadas, utilizando Firestore/GAX/retry-request reais. Comparar processos novos nos modos default/candidate. Identificar explicitamente a injeção; o servidor sintético não comprova locks nem atomicidade do emulador. Verificar transformação 10→3 no controle e propagação de 10 com nova tentativa pelo SDK no candidato, além de erros 3/7, erros transitórios, criação preguiçosa e readOnly.
2. **Carga natural:** emulador canônico 1.19.8 com SHA verificado, Java 21 e Node 22. Default/candidate × três blocos, cada qual T11 e as quatro células originais (24 sondas). Total planejado 144 sondas e seis T11, sem injeção, rerun de job ou mudança nos asserts. Preservar todas as falhas e logs. O controle pode passar por intermitência; ausência de falha natural não equivale a demonstração causal naquela execução.
3. **Observação:** preload diagnóstico registra cada invocação gRPC BatchGetDocuments, códigos, presença de headers/respostas, IDs simbólicos de transação e `retryTransaction`, sem payloads ou identificadores brutos. Usa `callInvocationTransformer` antes do início da chamada; o wrapper de `emit` não adiciona consumidor de dados ao stream. Não conta retransmissões transparentes internas do gRPC nem prova recebimento no servidor apenas por `rpc_start`. O contrato sintético compara a contagem observada com a recebida no servidor, e a carga natural exige observação não vazia. Instrumentação pode alterar timing, por isso os dois braços recebem o mesmo observador.
4. **Única intervenção candidata:** na API gerada `batchGetDocuments(request, options)`, quando há `transaction` ou `newTransaction`, definir `retryRequestOptions.noResponseRetries=0`. Demais métodos e leituras não transacionais preservam suas opções. Transações mantêm o orçamento e os códigos de retry originais; o retry de transporte por código do Firestore continua ativo. O orçamento pre-header desse caminho pode cair de até 15 envios para 5; readOnly não ganha retry de callback.
5. **Limite de integração:** a API de alto nível não oferece esse override por leitura. O preload intercepta um prototype para experimento, exige versões exatas, projeto demo, porta loopback e transporte legado; não é configuração pública suportada nem patch de produção. Fonte, dependências instaladas e lockfile ficam inalterados. Uma eventual correção permanente requer integração própria revisada e CI cumulativa exata antes de promoção.

O workflow mantém o nome de arquivo histórico, mas passa a chamar-se `Firestore transaction transport diagnostic`. O checkout completo substitui a profundidade frágil que crescia a cada commit; o gate continua verificando ancestralidade e imutabilidade dos arquivos canônicos. Os artefatos de falhas injetadas e de carga natural são separados. Nenhum resultado dessa rodada foi presumido neste plano.

### Preparação local e limitação adicional observada

Ambiente local: Node 24.22.3 e Java 21.0.13.1, distinto do Node 22 da CI. A sonda original `shared/parallel` com candidato passou 6/6 casos no emulador canônico. O primeiro observador não capturava invocações porque os métodos do gRPC eram copiados antes da interceptação; esse smoke comprova seus resultados de aplicação, não ausência de erros de leitura. A instrumentação foi corrigida e recebeu controles de contagem.

Uma rodada preliminar de 12 contratos por braço obteve 24 asserções satisfeitas, mas os dois subprocessos terminaram com exit 1: indisponibilidade persistente durante a primeira leitura de uma transação readOnly produziu uma rejeição interna não tratada do SDK. Essa rodada foi **FAILURE**, não aprovação. O defeito ocorreu com e sem candidato e não foi corrigido ou suprimido. O teste de orçamento passou a provocar indisponibilidade na leitura subsequente, após adquirir o ID; assim mede o orçamento pretendido sem confundir esse caminho com a falha readOnly inicial. O risco inicial continua registrado e impede alegação de correção integral de falhas do SDK.

Após essas correções, validação dirigida dos quatro cenários afetados em dois processos resultou em 8/8 contratos e exit 0 nos dois braços: aborto de transação existente, leituras plain/readTime fora do override e orçamento persistente após aquisição. O observador contou exatamente as requisições recebidas pelo servidor sintético. Controle: códigos 10→3→3, um callback, nenhum commit. Candidato: código 10, dois callbacks, nova transação e um commit sintético. Orçamento persistente: 16/6 RPCs totais (primeira leitura bem-sucedida + 15/5 falhas), código 14 final nos dois modos. A CI executará a versão final completa, 12 contratos por braço, sem filtro. Esses testes não substituem armazenamento/atomicidade do emulador.

## Resultado do transporte BatchGetDocuments — mecanismo confirmado

[Run 46490076452](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46490076452), SHA `4ebf7c4af846462f587a15c955006094c0f76389`, primeira tentativa. Resultado global FAILURE, preservando as falhas dos controles:

| Transporte / bloco | SDK | T11 | Resultado |
| --- | --- | --- | --- |
| default / 1 | 24/24 | FAIL | FAILURE |
| default / 2 | 24/24 | PASS | SUCCESS |
| default / 3 | 22/24 | PASS | FAILURE |
| candidate / 1 | 24/24 | PASS | SUCCESS |
| candidate / 2 | 24/24 | PASS | SUCCESS |
| candidate / 3 | 24/24 | PASS | SUCCESS |

O contrato determinístico separado passou 24/24 verificações, com exit 0 nos dois subprocessos. Os resultados de carga natural são 70/72 SDK e 2/3 suítes T11 no controle, 72/72 SDK e 3/3 T11 no candidato. Os testes originais continuaram inalterados.

No [controle / bloco 3](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46490076452/job/142099994408), `shared/parallel n=8 rep=1` e `rep=2` tiveram uma rejeição terminal código 3, embora cada estado final registrasse 1/1 criação e 4/4 documentos. O trace natural, sem falha injetada, identifica no processo 2581 a mesma transação simbólica `T32` e documento `D19`:

| RPC | Início relativo (ms) | Erro relativo (ms) | Código | Headers / respostas |
| --- | --- | --- | --- | --- |
| 123 | 19743 | 21758 | 10 ABORTED | false / 0 |
| 147 | 24689 | 24697 | 3 INVALID_ARGUMENT | false / 0 |
| 154 | 29417 | 29421 | 3 INVALID_ARGUMENT | false / 0 |

Isso confirma nesta carga o mecanismo anteriormente hipotético: o transporte repete uma leitura com ID encerrado e substitui o aborto original pelo erro permanente que chega ao runner. Outra transação (`T17`) teve leituras paralelas com códigos 13 e 10, seguidas por código 3 no ID antigo. Portanto um código 3 bruto de uma leitura antiga não é, isoladamente, falha terminal; é necessário verificar o resultado da transação e a coerência do estado. O candidato natural não registrou erros de leitura nesta amostra: sua ausência de rejeições complementa o contrato determinístico, mas não demonstra uma recuperação natural específica que o trace não observou.

### Lacuna encontrada no T11: RunQuery

O [controle / bloco 1](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46490076452/job/142099994656) falhou em `src/scheduling/firestoreRepository.ts:69`, na consulta `trx.get(...collection('versions').where(...))`. O stack passa por `retry-request`, `QueryUtil`, `Transaction.getQueryFn`; os logs do emulador registram duas falhas `reuseExisting -> create -> runQuery`. O observador e o override dessa rodada cobriam somente BatchGetDocuments, por isso não fornecem o primeiro código da consulta nem qualificam o transporte RunQuery.

A fonte instalada do SDK 9.4.1 confirma que RunQuery também passa por `Firestore.requestStream`. A requisição distingue `transaction`, `newTransaction` e `readTime`, e a retomada por cursor em QueryUtil já exclui consultas transacionais. Isso sustenta uma expansão estritamente para RunQuery com `transaction` ou `newTransaction`, preservando consultas comuns e com `readTime`. A candidata BatchGet isolada não é promovida como solução completa.

## Experimento focado RunQuery pré-definido

O workflow passa a chamar-se `Firestore transaction query diagnostic`, mantendo seu arquivo e branch diagnósticos. A mudança material desta fase é estender o override e o observador a `runQuery` transacional. Mantêm-se emulador 1.19.8, Java 21, Node 22, grafo travado, regras, concorrência e todos os asserts canônicos.

- Default/candidate × três blocos novos, cada um executando o T11 original; seis suítes planejadas. Cada log deve conter invocações RunQuery e resumo do observador.
- Não repetir as 144 sondas SDK já concluídas sem uma nova hipótese sobre BatchGetDocuments. A validação cumulativa da correção instalada continuará incluindo as sondas originais.
- Manter o contrato determinístico documental de 24 verificações e o probe de isolamento existente, com seus limites já registrados. A regressão permanente acrescentará contratos de consultas existentes/lazy, erros permanentes, consultas parciais/vazias e controles plain/readTime.
- O candidato usa `noResponseRetries=0` somente em BatchGetDocuments/RunQuery com transação; consulta comum ou com apenas `readTime` mantém suas opções. Sem habilitar o motor alternativo do GAX, alterar códigos do runner ou ignorar rejeições.
- Preserve todos os resultados, inclusive falhas do controle. Uma rodada sem falhas não comprova ausência de intermitência. Não exigir zero código 3 bruto de RPC antigo quando a transação puder terminar corretamente.

Smoke local da expansão: T11 original passou, exit 0, com RunQuery observado, Node 24.22.3 e Java 21.0.13.1. É evidência local; a comparação Node 22 e a CI da integração permanente ainda estão pendentes neste commit. PR #44 e seus gates permanecem inalterados nesta branch diagnóstica.
