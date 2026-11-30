# AGENTS.md — AtendeVendeIA V1.0

## Autoridade e escopo
Este arquivo é a entrada operacional para agentes. Não cria novas regras de produto nem substitui documentos canônicos.
- Diretor/Proprietário: autoridade final de arquitetura, escopo, política de segurança e autorização de avanço/merge/promoção.
- Executor: responsabilidade de engenharia dentro do escopo autorizado, sem inventar privilégios ou ampliar o produto.
- Repositório canônico: `faabio3131/ai-sales-saas-vendedor-ia`. Preservar trabalho concorrente, PRs e ambientes independentes.

## Leitura obrigatória
Antes de modificar qualquer arquivo, ler `docs/00_AUTHORITY_AND_EXECUTION_RULES.md` e seguir a ordem e hierarquia de `docs/README.md`, incluindo:
- `docs/MASTER.md`, `docs/ARCHITECTURE.md`, `docs/SYSTEM_DESIGN.md`, requisitos, contratos e modelo de dados.
- `docs/IMPLEMENTATION_PLAN.md`, `docs/EXECUTION_PROTOCOL.md`, `docs/CRONOGRAMA_MESTRE_ATENDEVENDEIA_COM_TRAVA.md`.
- ADRs aprovadas, matriz de fechamento e critérios de aceite da tarefa vigente.

## Execução e evidência
Aplicar READ → PLAN → IMPLEMENT → BUILD → TEST → REVIEW → FIX → VALIDATE → REPORT. Confirmar branch/HEAD, trabalhar na candidata autorizada, preservar mudanças concorrentes, revisar diff e verificar o conteúdo publicado. Corrigir causa raiz sem enfraquecer testes, segurança, cobertura ou gates. Registrar o SHA exato, resultados, evidências e pendências. Não declarar conclusão sem provas correspondentes.
Não inventar requisitos, papéis, permissões, unidade, dados financeiros ou contratos. Em conflito normativo, preservar controles e obter decisão do Diretor antes da alteração conflitante. Não avançar bloco sem as condições previstas no cronograma e a autorização aplicável.

## Segurança e liberação
Manter isolamento multitenant, autenticação/autorização server-side, validação, idempotência, auditoria, segredos fora do código e fronteiras entre sandbox e produção. Não alterar IAM, dados reais, flags de produção, operação comercial, release/deploy ou infraestrutura sem autorização e gates próprios.

## Decisão de 29/11/2026
A revisão independente intermediária pelo Gemini foi encerrada. Construção interna sequencial, revisão técnica, CI integral, DoD, testes, segurança e evidências continuam obrigatórios. Certificação independente total pelo Claude Code exclusivamente ao final de toda a V1.0, conforme `docs/00_AUTHORITY_AND_EXECUTION_RULES.md`. Dependências de homologação externa não substituem nem bloqueiam a construção interna possível. Merge de engenharia, certificação final, homologação e deploy são marcos distintos; preservar as autorizações e os gates existentes.
