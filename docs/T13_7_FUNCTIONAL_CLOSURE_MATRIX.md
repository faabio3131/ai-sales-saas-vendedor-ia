# T13.7 — fechamento funcional (candidata corretiva)

Base imutável: 9318ba05326758aa7518e65361032496f26c1771 (PR #43). A issue #35 permanece aberta. A PR #30 concorrente e a branch de operação são independentes.

A auditoria visual de 29/11/2026 expôs uma diferença entre motores certificados e jornadas utilizáveis. Não considerar a T13.7 encerrada enquanto essa matriz não estiver integralmente comprovada no mesmo SHA.

| Frente | Estado nesta candidata | Critério de aceite pendente |
|---|---|---|
| CRM | Primeira implementação: cadastro/edição de cliente, criação e etapas de leads/oportunidades pelo contrato existente, funil e navegação OWNER/ADMIN | Build, typecheck, CI, E2E autenticado, demais papéis conforme política canônica, campos completos e concorrência |
| Financeiro | Mensagem explícita e fail-closed para CAPABILITY_EXECUTION_NOT_AUTHORIZED, sem alterar gate | Contrato financeiro horizontal e fontes reconciliáveis por vertical; regressão e captura HTTP autenticada; não remover FOOD_FINANCE sem substituto autorizado |
| WhatsApp | Infraestrutura V4 certificada por evidência do operador; instância de homologação privada não pareada; provisionamento manual suspenso | Provisionamento autônomo seguro pelo app (ADR, autorização, broker de segredos isolado, quotas, idempotência, compensação, reserva de telefone, QR, desconexão, LOW-02, isolamento); não conceder administração global ao runtime |
| Atendimento e IA | Não concluído no painel | Conversas, transferência humana, histórico, configuração e teste cognitivo sem envio real involuntário |
| Operações comerciais | Incompleto | Follow-ups, recuperação, cotações, catálogo, pedidos, upsell, aprovações e exceções; jornadas existentes sem ampliar escopo |
| Multissetorial | Componentes existentes, exposição parcial | Menu por unidade, segmento, plano e RBAC; testar seis templates; piloto alimentar não deve aparecer indiscriminadamente |
| Fiscal | Contrato/intenção interna; adaptador reconhecido como lacuna | Integração interna testada com NFCore, sem emissão real não autorizada |
| UX | Removido status fixo enganoso de IA e falso estado vazio quando dashboard ausente | Status real, tradução, legibilidade, desktop/mobile e navegação por jornada |
| Certificação | Pendente | Testes cumulativos, jornadas autenticadas e auditoria independente; merge/deploy somente nos gates oficiais |

Esta é uma candidata em construção, não declaração de conclusão. Nenhum dado real, telefone, segredo ou alteração de infraestrutura deve ser inserido na PR. Dependências externas permanecem separadas dos critérios internos. A mudança de arquitetura de provisionamento/IAM e das definições financeiras requer ADR e aprovação do Diretor, conforme docs/00_AUTHORITY_AND_EXECUTION_RULES.md. Não enfraquecer controles nem inventar totais.
