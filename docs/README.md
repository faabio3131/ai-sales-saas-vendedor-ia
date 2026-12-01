# AI SALES SAAS — VENDEDOR IA — DOCUMENTAÇÃO OPERACIONAL

**Status:** canônico operacional do repositório.  
**Fonte mestre externa:** Google Drive.  
**Código e documentação operacional canônicos:** este repositório GitHub.  

## Hierarquia de autoridade

1. **Diretor/Proprietário humano** — autoridade final sobre produto, arquitetura, escopo e promoção de mudanças críticas.
2. **ChatGPT — Arquiteto/Engenheiro Sênior/Executor técnico** — especifica arquitetura, System Design, requisitos, contratos, critérios de aceite, implementa o escopo autorizado, revisa, testa quando o ambiente permitir, audita e mantém o estado técnico no GitHub.
3. **Ferramentas auxiliares aprovadas** — ambientes, agentes, provedores e integrações usados somente como instrumentos técnicos, sem autoridade própria sobre arquitetura ou produto.

Google AI Studio / Antigravity não integra mais o fluxo oficial de desenvolvimento deste projeto.

**Decisão vigente de 29/11/2026:** auditoria intermediária pelo Gemini encerrada. Construção interna sequencial com revisão técnica do executor e CI integral. Certificação total pelo Claude Code somente após conclusão de toda a V1.0, conforme `docs/00_AUTHORITY_AND_EXECUTION_RULES.md`. Gates de promoção e produção permanecem separados e obrigatórios.

A acumulação dos papéis de arquitetura e execução pelo ChatGPT não altera a autoridade do Diretor. Nenhuma mudança de arquitetura, escopo, stack, modelo comercial ou avanço de bloco pode ser promovida autonomamente.

## Ordem obrigatória de leitura antes de modificar o projeto

1. `docs/00_AUTHORITY_AND_EXECUTION_RULES.md`
2. `docs/MASTER.md`
3. `docs/ARCHITECTURE.md`
4. `docs/SYSTEM_DESIGN.md`
5. `docs/REQUIREMENTS.md`
6. `docs/TECHNICAL_CONTRACTS.md`
7. `docs/DATA_MODEL.md`
8. `docs/IMPLEMENTATION_PLAN.md`
9. `docs/EXECUTION_PROTOCOL.md`
10. `docs/CRONOGRAMA_MESTRE_ATENDEVENDEIA_COM_TRAVA.md` — roteiro das evoluções, checkpoint vigente, decisões Food Service Pack, dois modos de operação e gates sequenciais;
11. `docs/ADR-004_T03_UNIVERSAL_ORDER_ENGINE_FOOD_PACK.md` e `docs/T03_ORDER_ENGINE_RUNBOOK.md` — contratos do Order Engine horizontal, Food Pack e fronteiras entre pedido, cobrança e produção;
12. `docs/ADR-005_T04_ORDER_PAYMENT_ENGINE.md` e `docs/T04_PAYMENT_ENGINE_RUNBOOK.md` — vínculo financeiro T04, PSP, outbox e evidência bancária;
13. `docs/ADR-006_T05_FINANCE_LEDGER_COGNITIVE_ADMIN.md` e `docs/T05_FINANCIAL_ADMIN_RUNBOOK.md` — métricas, reconstrução, privacidade, timezone, acesso administrativo e limites de qualidade;
14. `docs/ADR-007_T06_FULFILLMENT_DUAL_MODE.md` e `docs/T06_FULFILLMENT_RUNBOOK.md` — produção nativa, contrato PDV/KDS, CEP, notificações e limites da integração externa;
15. `docs/COMMAND_C08_READ_INTEGRATION.md` e `docs/ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md` — fronteira C08/C07 entregue e proposta C04; o status de proposta não constitui aprovação nem implementação;
16. tarefa/bloco atualmente autorizado e ADRs aplicáveis.

## Regra de conflito

Em caso de conflito, prevalece a seguinte ordem:

1. decisão explícita do Diretor;
2. Arquitetura Oficial e ADRs aprovados;
3. Documento Mestre;
4. System Design e contratos;
5. requisitos/modelo de dados;
6. plano de implementação;
7. tarefa específica do bloco;
8. sugestão técnica do executor.

Se houver dúvida ou conflito real, a execução **deve parar e reportar**, nunca improvisar.

## Regra de evidência

O estado real do GitHub prevalece sobre relatos de ferramentas externas. Não marcar trabalho como testado, validado ou sincronizado sem evidência correspondente.

## Estado atual

O [cronograma mestre](CRONOGRAMA_MESTRE_ATENDEVENDEIA_COM_TRAVA.md) concentra o checkpoint vigente e as evidências. T13.7 foi integrada pela [PR #44](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/44). A conexão C08 e a leitura C07 foram entregues pela [PR #46](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/46), `main` `1601c2c042f597e3aa49ed3b6046213dcf1a4404`, com os dois gates pós-merge SUCCESS. A contraparte Command está integrada pela [PR #206](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/206), merge `3f784a698bdf15132fc6378af386fb6729ed70bf`.

A continuidade começa pela reconciliação C01–C03 e pela [proposta de contrato C04](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md), ainda sem runtime ou licença C04. Autoridade de licença, vínculo imutável de plano, vigência e adoção explícita de subscriptions existentes dependem da decisão registrada na ADR. C05/C06 e a certificação total Claude Code permanecem posteriores. Integração de engenharia não atesta deploy ou ativação comercial; o desenvolvimento segue os contratos aprovados e a autorização aplicável do Diretor.
