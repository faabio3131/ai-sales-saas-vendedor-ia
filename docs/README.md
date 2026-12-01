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
15. `docs/COMMAND_C08_READ_INTEGRATION.md`, `docs/ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md` e `docs/COMMAND_C04_FIRST_PAID_GRANT.md` — fronteira C08/C07 entregue, perfil C04 de primeira concessão paga implementado na candidata, contrato executável, runbook consumidor e decisões materiais separadas; CI integral dos novos SHAs e gate cruzado final pendentes;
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

A continuidade autorizou a construção interna C04. A [PR #47 Atende](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/pull/47) e a [PR #236 Command](https://github.com/faabio3131/FM-CONTROL-CENTER/pull/236) agora contêm o perfil implementado de **primeira concessão paga a tenant existente sem assinatura local**: contrato compartilhado, catálogo T12 fixado, origem/binding e geração, receiver transacional, persistência comercial nativa, outbox, ACK e recuperação governada. O preflight C01–C03 da mesma candidata Command permanece somente leitura e sem autoridade de concessão. O par genérico `paid/received` não comprova liquidação; o caminho pago exige observação nativa atual, escopada e com pagador conferido. O legado `vendeatendeia` não é alias do novo produto.

A [ADR-018](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md) registra contrato efetivo, validação local e decisões materiais ainda abertas. O [runbook C04](COMMAND_C04_FIRST_PAID_GRANT.md) detalha configuração privada, binding, CLI exclusivo do emulador, recibo histórico e interrupção segura. A primeira concessão implementa um caso positivo; não proíbe trial/gratuidade nem aprova automaticamente extensão, adoção ou reativação. Configuração significa entitlements, sem ativar canais ou permissões humanas; assinaturas anteriores são preservadas.

O receptor passou nos **25 cenários Firestore reais locais**; o gate de regras passou em **39 verificações reais**, incluindo acesso anônimo e Firebase autenticado sem privilégios à assinatura e às coleções C04. Suíte geral, tipos/build e revisão técnica também foram concluídos após correções; contagens e limites constam da ADR. A **CI integral dos novos SHAs e o gate cruzado final permanecem pendentes**; C04 integral, merge, deploy e operação real não são declarados concluídos. Flags continuam OFF por padrão, sem chaves/bindings reais ou migrations produtivas executadas. C05/C06 e certificação total Claude Code permanecem posteriores, com seus gates próprios.
