# T13 / #41 — Transporte das leituras transacionais Firestore

Estado em 30/11/2026: o patch de transporte foi validado na candidata `0e32dff31104dfad7643d3b3d0325a3ef44a8ab7`, [CI integral 46493495740](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46493495740), 49/49 etapas SUCCESS, 25/25 regressões de transporte e 24/24 sondas SDK originais. Esta revisão acrescenta a correção separada de settlement da primeira leitura e exige nova CI integral do HEAD. O Diretor autorizou executar o fechamento e o merge da PR #44 após os gates; essa autorização não abrange deploy ou operação real. A comprovação final de SHA, CI e integração fica no registro de fechamento da PR #44.

## Causa e evidência natural

No transporte gRPC legado, GAX/retry-request dispõe de dois reenvios para um stream que falha antes da primeira resposta (`noResponseRetries: 2`). Em uma leitura transacional, o primeiro erro `10 ABORTED` pode encerrar a transação no servidor. Esses reenvios reutilizam a requisição e o identificador já encerrado, recebem `3 INVALID_ARGUMENT: Transaction is invalid or closed` e ocultam o erro original do transaction runner do SDK. O código 3 terminal continua sendo uma falha; não se altera sua classificação para torná-lo repetível.

O relato upstream [googleapis/google-cloud-node#9693](https://github.com/googleapis/google-cloud-node/issues/9693) descreve esse mecanismo. Ele é um relato de problema, não uma release corretiva nem aprovação upstream deste patch local. A candidata mantém Firestore 9.4.1 e não anuncia atualização oficial do fornecedor.

O diagnóstico natural [run 46490076452](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46490076452), em três blocos por braço, registrou:

| Braço do diagnóstico | Ensaios SDK | T11 |
|---|---:|---:|
| Controle, transporte padrão | 70/72 | 2/3 |
| Candidata com intervenção em BatchGet transacional | 72/72 | 3/3 |

Esses números pertencem à comparação natural BatchGet-only. Não são resultado da regressão com falhas injetadas nem certificação do patch de fonte ampliado. Preservar os blocos reprovados e seus artefatos; uma nova execução não substitui essa evidência.

Os logs da CI contêm `rpc_start` / `scoped_override` durante T11, confirmando a intervenção BatchGet no worker que executou as transações. No controle, o trace natural da mesma transação `T32` / documento `D19` registrou os códigos `10 → 3 → 3`, todos sem headers/respostas, em três invocações. Isso demonstra o mecanismo na carga original, sem injeção. A candidata natural não observou erros de leitura nessa amostra; não se atribui a ela uma recuperação natural específica que o trace não registrou.

A falha T11 do primeiro bloco de controle percorreu `Transaction.getQueryFn` / `QueryUtil._getResponse`, na consulta transacional de revisões em `src/scheduling/firestoreRepository.ts`. O caminho usa `RunQuery` e não era coberto pela intervenção/observação de BatchGet. Esse achado motivou a extensão estrita a consultas transacionais.

A comparação focada [run 46492540920](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46492540920), SHA `f6c00d86a88cc263f7e96147079fdb5e736adfd0`, terminou SUCCESS na primeira tentativa: 3/3 T11 em cada braço, 24/24 contratos documentais injetados e 72/72 casos do probe de isolamento existente. O controle observou 155 invocações RunQuery; a candidata, 156, das quais 132 transacionais receberam o override. Não houve erro de leitura natural nessa rodada em nenhum braço: ela comprova exercício do caminho e ausência de regressão nessa amostra, não superioridade estatística nem recuperação de um aborto natural. O probe de isolamento conserva sua receita limitada e não qualifica outros emuladores. Os testes canônicos permaneceram inalterados; apenas o reporter foi explicitado para preservar os logs aprovados.

## Escopo do patch de fonte

O primeiro arquivo [firestore-9.4.1-transaction-read.patch](../patches/firestore-9.4.1-transaction-read.patch) modifica somente `@google-cloud/firestore/build/src/index.js`, dentro de `Firestore.requestStream()`. Define `noResponseRetries: 0` exclusivamente quando todas as condições são atendidas:

- Método `batchGetDocuments` ou `runQuery`.
- Requisição com identificador de transação não vazio ou `newTransaction`.
- Cliente GAPIC usando gRPC legado: sem `fallback` REST e sem `gaxServerStreamingRetries`.

Os demais campos existentes de `retryRequestOptions` são preservados. Consultas comuns e leituras apenas com `readTime` conservam seu transporte. A política de tentativas do SDK, classificação de erros, limites de concorrência, assertions e gates continuam vigentes. A aplicação acontece durante a instalação da dependência; não usa preload, alteração de prototype ou instrumentação de runtime.

O retry de transporte por códigos 4/13/14 permanece ativo; uma leitura com ID adquirido pode passar de até 15 para 5 envios no esgotamento antes da primeira resposta. Read-only não passa a repetir seu callback. Agregações e pipelines não estão incluídos neste patch. Não habilitar globalmente `gaxServerStreamingRetries`: esse mecanismo alternativo tem comportamento próprio, inclusive na retomada de consultas parciais.

## Settlement da primeira leitura lazy

A primeira leitura criava duas promessas independentes a partir de `resultPromise`: a retornada ao chamador e `_transactionIdPromise`, usada pelas leituras seguintes. Se a primeira leitura falhava e não havia outra leitura enfileirada, a aplicação recebia e tratava seu erro, mas a promessa interna permanecia rejeitada sem consumidor. `rollback()` read-only retorna antes de aguardar essa promessa. O problema foi reproduzido com a fonte original de `transaction.js`, mesmo com o patch de transporte aplicado: uma falha inicial código 3 encerrou o processo Node com status 1.

O segundo patch [firestore-9.4.1-transaction-settlement.patch](../patches/firestore-9.4.1-transaction-settlement.patch) altera uma única expressão em `withLazyStartedTransaction()`: o resultado da primeira leitura é encadeado à promessa do identificador. Assim, a rejeição chega pelo caminho que o chamador já aguarda. Nenhum handler global suprime erros; `rollback`, classificação de erros, quantidade de tentativas e política de callback permanecem inalterados. Uma resposta sem identificador transacional também falha pelo contrato já existente do SDK.

SHA256 de `transaction.js`: original `2dc71b0d751c7fd34d010b1ba43de97034b2f2e889e4420406d1db69c7eed0f3`; corrigido `ea8ec8bb1e79a8385d8c81064e5973c812db3998e1f02c326ed812cd58816626`. O diff e os hashes de ambos os arquivos fazem parte do manifesto e do SBOM.

## Instalação e integridade

O [manifesto do patch](../patches/firestore-9.4.1-transaction-read.json) é a referência para origem do pacote, SRI, versões do grafo, SHA256 dos dois patches e hashes das fontes originais/corrigidas. O instalador valida também a resolução efetiva pelo Firebase Admin e os arquivos preservados `package.json`, `document-reader.js`, `reference/query.js` e `reference/query-util.js`. Todas as fontes são qualificadas antes de qualquer escrita; uma instalação interrompida só continua se cada arquivo for exatamente original ou exatamente corrigido.

```sh
npm ci
node scripts/t13FirestoreTransportPatch.mjs --verify
```

`postinstall` executa `--apply`. A aplicação aceita apenas a fonte original exata ou a versão final já corrigida, é idempotente e falha diante de versão/hash/resolução divergente. `--verify` não escreve. A variante anterior BatchGet-only não é aceita como fonte original da versão ampliada; para instalar a revisão atual, usar uma instalação limpa com `npm ci`.

`npm run build` e `npm test` verificam o patch dentro de seus comandos. Uma instalação com scripts desabilitados deixa a fonte original e é rejeitada nesses gates; não se remove a verificação para prosseguir. Alterar versões requer revisar patch, manifesto e regressões juntos, sem atualizar hashes apenas para aceitar uma divergência.

O Dockerfile copia instalador, os dois patches e manifesto antes de cada uma das duas instalações independentes. Tanto o estágio de build quanto o runtime com `npm ci --omit=dev` aplicam o patch e exigem `--verify`. O resultado do build não substitui a verificação das dependências instaladas no runtime.

O SBOM CycloneDX 1.5 preserva a identidade oficial do pacote e registra a cópia modificada com `pedigree.patches` do tipo `unofficial`. O SHA-512 do tarball pertence ao ancestral upstream; os hashes da fonte antes/depois e do diff são explícitos. Não atribuir o hash do pacote publicado à cópia alterada. A anotação executa a mesma verificação instalada por import direto, sem invocar subprocessos.

## Validação e pendências

- O patch ampliado foi instalado por `npm ci`; aplicação e verificação de integridade passaram localmente. Isso valida a instalação, não o comportamento de todos os cenários.
- A regressão contra o SDK instalado compreende 18 cenários de documento e 17 de consulta, sem hook no cliente. Esta revisão passou 35/35 em execução local completa, Node 24.22.3, status 0. Inclui leituras paralelas 13+10 com uma resposta 3 tardia da tentativa antiga; exige nova transação coerente, consultas parciais/vazias e preservação de cursor/readTime nas consultas comuns. Uma falha inicial do fake, que comparava `nanos` ausente com zero explícito, foi corrigida pela comparação dos valores temporais, sem alterar o SDK ou seus resultados esperados.
- Os dez cenários adicionais provocam, na primeira leitura read-only de documento ou consulta, códigos 3, 7, 10 e indisponibilidade persistente 14, incluindo o controle com duas leituras em `Promise.all`. Todos preservam o erro, uma única execução de callback, zero escrita/commit/rollback e saída normal do processo. O controle de indisponibilidade após adquirir o ID permanece separado. A reprodução anterior ao segundo patch encerrou o processo; a mesma classe de falha corrigida encerra apenas a operação esperada.
- Instalação limpa, rejeição de `--ignore-scripts`, rejeição de fonte alterada antes de qualquer mutação, aplicação idempotente, verificação dos dois arquivos e SBOM com os dois diffs passaram em diretório isolado. A CI cumulativa Node 22 e o build/verificação da imagem Docker precisam de evidência própria no SHA final. Sucesso em uma sonda não substitui T11, as demais suítes do emulador ou os gates de release. Docker não está disponível no ambiente local usado.

Execução da regressão em um processo limpo, também usada pelo workflow:

```sh
env -u NODE_OPTIONS -u DIAG_TRANSPORT_MODE \
  NODE_ENV=test FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 \
  FIREBASE_PROJECT_ID=demo-atendevende-t10 METADATA_SERVER_DETECTION=none \
  timeout 180s node scripts/t13FirestoreTransportRegression.cjs
```

O script verifica o patch por import direto antes de importar o SDK, rejeita argumentos de preload/ambiente diagnóstico e deixa erros não tratados falharem normalmente. Seu servidor gRPC sintético usa somente loopback/projeto demo. Contadores de commits sintéticos comprovam protocolo do cliente, não persistência ou atomicidade reais. O gate estático de segurança permanece sem exceção adicional para execução de processos.

Na revisão, confrontar erros recebidos pelo servidor/cliente, tentativas de callback, reutilização de identificadores, commits e readbacks. Manter separados os resultados naturais e as falhas injetadas. Se o patch precisar ser revertido, registrar que o transporte padrão reintroduz o mecanismo investigado; rollback não equivale a certificação de estabilidade.

## Critérios de retirada do patch

1. Identificar a versão publicada de `@google-cloud/firestore` que o Firebase Admin resolve pelo lockfile. Para cada patch que será retirado, registrar o PR ou commit upstream incluído nessa versão. Para transporte, vincular a correção à [issue #9693](https://github.com/googleapis/google-cloud-node/issues/9693). Para settlement, registrar separadamente a correção da promessa da primeira leitura lazy.
2. Em uma candidata com instalação limpa da versão upstream e sem os patches propostos para retirada, executar a regressão de transporte contra o SDK instalado, com o harness adaptado explicitamente para verificar a versão upstream. Exigir aprovação das leituras transacionais de documentos e consultas, reabertura de transação com novo ID após o aborto, conservação dos erros terminais, leituras read-only sem rejeições não tratadas e preservação das operações comuns. Repetir as suítes T10–T12 com o emulador e exigir aprovação da CI cumulativa no SHA da candidata.
3. Na mesma PR, revisar o lockfile, instalador, manifesto, comandos de build/teste, Dockerfile, workflow e SBOM conforme os patches efetivamente retirados. Verificar o SDK resolvido nos estágios de build e runtime e registrar versão, SHA e links dos resultados. Para um patch mantido, conservar a verificação de integridade correspondente.

Enquanto o patch estiver ativo, o job `Project Validation / validate` executa a etapa explícita de verificação após `npm ci` e antes da regressão. O manifesto precisa identificar a issue e o tarball resolvido. A verificação falha se o lockfile, a dependência instalada, os patches ou sua proveniência divergirem. A checagem de proveniência é local e determinística. O fechamento da issue é acompanhado na avaliação de retirada.
