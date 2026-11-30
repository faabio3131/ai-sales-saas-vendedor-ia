# T13.7 — revisão interna do fechamento consolidado

## Decisão e alcance

Em 30/11/2026, o Diretor determinou executar integralmente o fechamento das
jornadas internas, o fiscal multitenant, a matriz de aceite, a revisão interna,
a CI do último commit, a retirada de Draft, o merge da PR #44 e a verificação
da `main`. Esta revisão registra a engenharia dessa candidata. Não é parecer
externo, certificação final pelo Claude Code, homologação ou autorização de
operação produtiva.

A base remota anterior era `0e32dff31104dfad7643d3b3d0325a3ef44a8ab7`, com os dois
gates aprovados. Os SHAs e as execuções finais deste incremento são registrados
na [PR #44](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/44),
incluindo o SHA integrado e a verificação pós-merge. A [matriz vigente](T13_7_FUNCTIONAL_CLOSURE_MATRIX.md)
substitui as listas históricas de pendências já resolvidas.

## Jornadas acrescentadas

- **Central:** páginas do servidor, histórico, transferência IA/humano,
  resposta humana com reserva e idempotência, reconsulta após falha de rede,
  cancelamento de respostas antigas e leitura auditada de mídia privada.
- **Acompanhamento:** criar, concluir e cancelar follow-up; detectar e preparar
  recuperação de oportunidade existente, com revisão e revalidação da fonte.
- **Operações comerciais:** catálogo genérico, orçamento por unidade, itens,
  desconto e validade, apresentação/aceite versionados, upsell/cross-sell,
  aprovação e atribuição única de pagamento confirmado.
- **Governança:** política com CAS, formulários para as seis ferramentas T07,
  aprovação e execução separadas, revogação, recibo e reconsulta somente leitura
  de resultado incerto pelo mesmo ator.
- **Fiscal:** vínculos privados independentes no mesmo processo, descoberta e
  escolha de unidade, proposta cadastral/revisão, preparação e replay contra o
  NFCore real, com duas contas fiscais sintéticas separadas.

## Achados tratados antes da publicação

| Achado | Correção e evidência |
|---|---|
| Primeira leitura `readOnly` do SDK podia deixar rejeição interna sem consumidor | Patch mínimo em `transaction.js`, separado do patch de transporte; reprodução original encerrava o processo com status 1. A regressão ampliada tem 35 cenários, preserva o erro e sai normalmente nos casos esperados. Sem handler global ou retry extra do callback. |
| Replay fiscal local podia ocultar revogação remota após PREPARED | Revalidação no NFCore com chave HTTP nova, exigência de replay do mesmo documento e nova leitura da fonte. O E2E real revoga produto da empresa B e comprova bloqueio sem afetar A. ACK histórico é preservado. |
| Interrupção após reserva de envio podia manter a conversa bloqueada indefinidamente | Reconsulta explícita da chave expirada fecha a reserva como UNKNOWN/HANDOFF, libera apenas seu lease e não reenvia ao provedor. |
| Mensagem genérica não pode provar contato autenticado do WhatsApp | API genérica não cria inbound de provedor; envio humano verifica inbox Evolution privada, mesma sessão, escopo, consentimento e janela, além das flags existentes. |
| Mudança de tela após resposta incerta perdia chave da solicitação | Memória da instância autenticada preserva chave/payload nas rotas e abas, segregada por membership e escopo. Fixtures exercitam timeout, saída, retorno e reconsulta sem chave nova. |
| Permissão/plano ou fonte podiam mudar entre o check HTTP e o commit de atividade | Escritas humanas revalidam membership, papel, plano e vínculos na própria transação. Testes alteram a autoridade e a fonte entre leitura e commit. Cancelamento histórico preserva sua regra própria. |
| Validade de orçamento e datas de follow-up aceitavam normalização permissiva | Validação de data civil, relógio e fuso; IDs canônicos normalizados antes da consulta/persistência. Provas positivas de ano bissexto e negativas de dia inexistente, `24:00`, ausência de fuso e IDs inválidos. |
| Timeout após execução governada confirmada podia bloquear a interface sem recuperação | GET de recibo pelo mesmo ator/tenant/unidade, sem redispatch. Somente COMPLETED com os vínculos corretos libera a pendência; ausente, reservado, incerto ou divergente continuam bloqueados. |
| Leituras administrativas não devem ser reutilizadas pelo cache entre contextos | `Cache-Control: no-store` nas rotas de central, acompanhamento, recuperação, expansão, catálogo, orçamento, governança e fiscal; asserções HTTP para histórico/política/recibo. |

Uma expectativa de teste sobre BASIC foi corrigida: esse plano inclui QUOTE.
A negativa passou a usar assinatura cancelada. O catálogo de planos e os gates
do produto permaneceram intactos.

## Verificação local executada

| Gate | Resultado observado |
|---|---|
| Build do frontend, servidor e workers | PASS |
| TypeScript | PASS |
| Suíte cumulativa com serviço cognitivo HTTP local | 1.085 testes aprovados; 106 condicionais não executados nessa invocação; 112 arquivos aprovados e 12 condicionais |
| Cobertura cumulativa e pisos críticos | PASS: linhas 58,64%; statements 50,77%; branches 52,71%; funções 45,85%; nenhum piso reduzido |
| HTTP autenticado e Firestore real das novas jornadas | 16/16: central 6, catálogo/orçamento 3, expansão 2 e governança 5 |
| Regressão do SDK instalado | 35/35; verificação dos dois hashes e encerramento do processo observados |
| Instalador em dependências limpas | Aplicação e verificação idempotentes; fonte adulterada e instalação parcial não qualificada rejeitadas; todos os alvos qualificados antes da escrita |
| SBOM | Dois diffs e hashes de fonte representados; proveniência upstream preservada; anotação idempotente |
| Browser financeiro → CRM → central → comercial | PASS em viewport móvel; troca de escopo/rota, páginas, CAS e reconsulta após timeout |
| Browser fiscal e governança | PASS em 400 e 1280 px; governança também em development/StrictMode; sem erro de página ou overflow com CSS do produto |
| NFCore real pinado, com origem Firestore | 3/3 cenários do journal com duas contas fiscais sintéticas independentes |
| Segurança AST TypeScript/Python e workflow | PASS |
| Serviço cognitivo Python | 11/11 |
| Rollout Python | 16/16 |

As condições dos testes não são resultados presumidos: a CI principal também
executa as suítes isoladas T10/T11/T12, Evolution, recuperação, financeiro,
regras Firestore e matriz SDK original. O workflow NFCore executa o transporte
e o journal reais. A publicação exige o resultado dessas execuções no SHA
final; os resultados locais não substituem Docker, Node 22 ou os gates da CI.

## Revisão interna em paralelo

O delta SDK/instalador e catálogo/orçamentos recebeu segunda revisão interna,
separada da implementação principal. O delta fiscal/runtime/journal/UI e o
GET de recibo receberam revisão por outra frente, incluindo execução pessoal
de 33 testes de fronteira. O executor revisou autoridade, escopo, atomicidade,
incerteza de efeitos, testes e documentação das três frentes.

Após as correções descritas, não foram identificados achados críticos, altos
ou médios remanescentes nesses deltas. Isso é a conclusão da revisão interna
executada, não garantia de ausência de defeitos nem parecer independente da
V1.0 inteira. A revisão independente total permanece no marco determinado pelo
Diretor.

## Limites que fazem parte do aceite

- A central exibe **mídia interna já materializada** e validada. Ingestão
  automática de anexos do provedor não foi implementada; referência opaca sem
  asset fica indisponível. O transporte Evolution vigente é TEXT.
- Follow-up concluído e recuperação humana preparada são registros
  administrativos; não comprovam entrega de mensagem ou consentimento.
- Atribuição de expansão não cria recebimento. Aceite de orçamento não cria
  pagamento. ACK de preparação fiscal não significa nota emitida.
- NFCore mantém a autoridade fiscal. Serviços têm proposta/classificação
  governadas; preparação NFS-e e transmissão fiscal não são certificadas pelo
  pack sales. O repositório NFCore não é integrado por esta PR.
- Mensagens/cobranças reais, índices externos, IAM, segredos, flags, deploy,
  selo e go-live exigem os gates operacionais correspondentes. Nenhum deles foi
  executado por este fechamento.
- Command permanece posterior. A entrega interna desta PR não representa
  conclusão nem certificação total da V1.0.
