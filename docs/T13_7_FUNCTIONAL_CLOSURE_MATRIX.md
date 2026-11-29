# T13.7 — fechamento funcional (candidata corretiva)

Base imutável: 9318ba05326758aa7518e65361032496f26c1771 (PR #43). A issue #35 permanece aberta. A PR #30 concorrente e a branch de operação são independentes.

A auditoria visual de 29/11/2026 expôs uma diferença entre motores certificados e jornadas utilizáveis. Não considerar a T13.7 encerrada enquanto essa matriz não estiver integralmente comprovada no mesmo SHA.

| Frente | Estado nesta candidata | Critério de aceite pendente |
|---|---|---|
| CRM | Primeira implementação: cadastro/edição de cliente, criação e etapas de leads/oportunidades pelo contrato existente, funil e navegação OWNER/ADMIN | Build, typecheck, CI, E2E autenticado, demais papéis conforme política canônica, campos completos e concorrência |
| Financeiro | Tela por perfil vigente: T05 somente com resolução FOOD_FINANCE autorizada; T12 por segmento com escopo, versão e período verificados. PSP/manual/preço de serviço separados; GENERAL_STD sem total fictício | CI e E2E autenticado desta candidata. Ledger por unidade para cotações/pagamentos legados e histórico financeiro das demais verticais continuam lacunas internas; ADR-006 não permite atribuição arbitrária, nem T12 representa caixa histórico |
| WhatsApp | Infraestrutura V4 certificada por evidência do operador; instância de homologação privada não pareada; provisionamento manual suspenso | Provisionamento autônomo seguro pelo app (ADR, autorização, broker de segredos isolado, quotas, idempotência, compensação, reserva de telefone, QR, desconexão, LOW-02, isolamento); não conceder administração global ao runtime |
| Atendimento e IA | Consulta de conversas e histórico por empresa, com escopo e navegação OWNER/ADMIN; acompanhamento de retornos e recuperação | CI, E2E autenticado, paginação server-side, mídia autorizada, transferência humana, configuração e teste cognitivo; envio real permanece bloqueado |
| Operações comerciais | Consulta de follow-ups e candidatos à recuperação pelos contratos existentes, sem mutações | Criação/execução/cancelamento e preparo de ações precisam de validação de vínculo, concorrência, autorização e provas; cotações, catálogo, pedidos, upsell, aprovações e exceções ainda pendentes |
| Multissetorial | Componentes existentes, exposição parcial | Menu por unidade, segmento, plano e RBAC; testar seis templates; piloto alimentar não deve aparecer indiscriminadamente |
| Fiscal | Contrato/intenção interna; adaptador reconhecido como lacuna | Integração interna testada com NFCore, sem emissão real não autorizada |
| UX | Removido status fixo enganoso de IA e falso estado vazio quando dashboard ausente | Status real, tradução, legibilidade, desktop/mobile e navegação por jornada |
| Certificação | Pendente | Testes cumulativos, jornadas autenticadas e auditoria independente; merge/deploy somente nos gates oficiais |

Esta é uma candidata em construção, não declaração de conclusão. Nenhum dado real, telefone, segredo ou alteração de infraestrutura deve ser inserido na PR. Dependências externas permanecem separadas dos critérios internos. A mudança de arquitetura de provisionamento/IAM e das definições financeiras requer ADR e aprovação do Diretor, conforme docs/00_AUTHORITY_AND_EXECUTION_RULES.md. Não enfraquecer controles nem inventar totais.

## Ordem de execução

Integração comercial com o Command identificada como lacuna em 29/11/2026. Por determinação do Diretor, executar depois da tarefa funcional atual, sem alterar os dois ambientes nem antecipar a integração nesta candidata. Não perder o item no fechamento da V1.0.

A apresentação financeira preserva as autoridades já aprovadas em ADR-006 e T12. A nova metadata de perfil do relatório é aditiva, não modifica cálculo nem autoriza operação real. Não considerar a lacuna financeira encerrada por esta mudança de interface.

## Evidências e próximos gates

CI 46272017191, HEAD 6b88344519a94e3e58e491c91f1eef9560fd19d7: SUCCESS, 44/44 etapas. Nova candidata acrescenta fixture Chromium de Financeiro (seis verticais, RBAC, mudança de unidade/tenant, falhas e T05 condicionado), matriz real Firestore Emulator de sete templates em ambos os modos e montagem da tela somente quando acessada. Testes novos ainda sujeitos à CI do novo HEAD. A proposta ADR financeira está em docs/PROPOSTA_ADR_T13_7_FINANCEIRO_HORIZONTAL.md; aguarda decisão antes de alteração de contratos, não representa implementação do ledger. Nenhum vínculo legado atribuído arbitrariamente. Command permanece posterior.

## Incidente de contenção e qualificação de runtime — 29/11/2026

CI 46273066099, SHA fe010e374505652e09f138e070818c8ab9677be7, tentativas 1 e 2 FAILURE. Primeira: SDK puro shared/batched, 3 contendores rep 3. Segunda: SDK puro shared/parallel, 8 contendores rep 2. Ambas registraram uma rejeição terminal gRPC 3 INVALID_ARGUMENT (Transaction is invalid or closed) após contenção; 1/1 criação e 4/4 documentos corretos. Typecheck, 576 testes principais, FINANCE_BROWSER_FIXTURE_PASS e seis suítes de aplicação isoladas passaram nas duas tentativas. Não declarar estabilidade de produção nem desconsiderar erro terminal. Sonda, JAR, harness e lockfile permanecem inalterados desde release certificada. Não repetir CI sem mudança material.

A qualificação histórica da issue #41 (run 45917638027) utilizou Java 21 e apresentou 72/72 ensaios SDK na versão de emulador 1.19.8; o workflow principal não selecionava nem registrava a versão Java. Esta candidata fixa a versão principal do Java em 21 pelo runtime disponibilizado pelo runner, registra versão completa e verifica identidade do binário nos dois gates. Não se afirma que o Java padrão era diferente nem que Java 21 resolve a causa; a associação é hipótese, ainda a medir. A atualização para 1.22.0 não foi adotada por relatos de regressão de conflitos upstream (firebase-tools #11241 e #11160). Nenhuma mudança de SDK, JAR, código de domínio, número de contendores, repetições ou política de retry. A matriz obrigatória agora coleta as quatro células antes de falhar se alguma falhar; rejeições não são toleradas.

Contraprova separada sem produção: branch diagnose/t13-firestore-java-runtime-20261129, commit aae9f8b7cfa60c6ffd55a7c745ad02870839ad8e, comparação predefinida default/Java 21 × 3 repetições × 24 cenários, com preservação de logs e falhas. Não integrar branch diagnóstica. Resultados ainda não conhecidos. O major do Java é fixado, não o patch nem o digest do JDK; versão completa registrada para rastreabilidade. T13.7 aberta, Command posterior, sem merge/deploy.

## Continuidade após CI 46275678717

HEAD 506954a8: 46/46 etapas, 576 testes principais, 30 testes transacionais + 16 regras, 24/24 SDK, navegador financeiro PASS. Diagnóstico 46275637392: 144/144 SDK, Java21 e Java25 72/72 cada, zero rejeições. Avisos de contenção remanescentes; não demonstrada causalidade Java. #41 aberta. Nesta revisão, nova central de consulta usa apenas GET autenticado de conversations/messages, customers, followups e recovery, preserva escopo por empresa (contratos ainda não têm unidade canônica), valida vínculo das mensagens, cancela respostas antigas ao mudar tenant ou conversa, omite referências internas e não expõe mídia sem autorização. Navegação OWNER/ADMIN é restrição de UI, não nova garantia RBAC server-side. Paginação nesta etapa é de apresentação: APIs ainda retornam listas integrais. Não oferecer botões de envio, transferência, execução de follow-up ou recuperação até revisar contratos de escrita/concorrência. Proteção adicional: dashboard só renderiza resposta do tenant atual. Testes novos pendentes de CI. ADR financeiro horizontal continua aguardando aprovação; Command posterior. Sem alteração em produção.

## Incremento WhatsApp self-service — 29/11/2026

Corrigido TS2322 da central de atendimento (tipagem explícita de ActivityMessage). Candidata de provisionamento assíncrono por OWNER, unidade e plano: solicitação e binding exclusivos, worker separado, criação/verificação de segredo e instância V4, configurações sem histórico, IAM por segredo, UI com número informado no aplicativo, polling e QR pelo fluxo existente. Flags padrão desativadas. Sem copiar credencial manual da homologação, sem privilégios administrativos no app, sem alterar produção. Ainda requer CI, testes Firestore concorrentes, browser e contrato real V4, revisão de política/isolamento do worker e reconciliação de falhas ambíguas/LOW-02. Não considerar WhatsApp nem PR44 certificados. Command posterior.

A candidata recebeu guard transacional final no acquire (PENDING/BLOCKED não podem parear mesmo com self-service desabilitado), readback das configurações de privacidade imediatamente antes do QR e da confirmação, testes do emulador, teste do navegador do fluxo número → fila → QR, teste de criação de versão do segredo e verificação de topologia/flags na CI. O worker não é implantado por este PR. O contrato de settings foi confrontado com a fonte upstream 182c255a; o binário V4 implantado ainda requer qualificação própria. A UI limita a espera automática e permite consulta explícita. Estados de troca de número e revogação ambígua permanecem pendências de engenharia interna e homologação conforme respectivos critérios.

## CI #746 e continuidade da confirmação QR

Run 46280219511, SHA b04b362124e7828efb9c3de043d21593171a113d: SUCCESS 46/46 etapas, 588 testes principais (47 condicionais), 31 testes Firestore transacionais + 16 regras, SDK 24/24 sem rejeição terminal, 198 ocorrências do texto Transaction lock timeout nos logs (risco residual #41). EVOLUTION_BROWSER_FIXTURE_PASS e FINANCE_BROWSER_FIXTURE_PASS. Concorrência self-service-create/worker aprovada. Não é certificação do provedor real ou IAM implantado.

Incremento: GET de status continua somente leitura; oferece hint de confirmação apenas para sessão self-service com estado remoto open, binding PAIRING e sem lease ativo/pausa/fence. A UI acompanha o QR atual, não renova seu prazo nem dispara confirmação antes do hint; usa POST confirm canônico uma vez, com validação OWNER/plano, número real, webhook, settings, reserva e escopo. Mantém verificação manual, interrompe automação em erro/expiração/troca de escopo e não habilita inbound/attendance/cobrança. Testes unitários e Chromium ampliados; novo SHA precisa de CI. Não resolve troca de número, compensação de provisionamento ou LOW-02. Nenhuma operação real autorizada.

## CI #747 e recuperação de provisionamento

Run 46280975921, SHA fcc900a01da410c0e7575d4bd005088951c55c66: SUCCESS 46/46, 589 testes principais (47 condicionais), 31 transacionais + 16 regras, SDK 24/24, zero invalid/closed, 200 ocorrências de Transaction lock timeout (risco residual #41); navegador Financeiro e Evolution PASS. Novo incremento: checkpoints duráveis de autorização, fronteira de mutação e readback remoto concluído; recuperar apenas interrupção anterior à mutação com CAS ou readback concluído mediante nova verificação exclusivamente GET. Expirado ambíguo/legado ou limite de três leases bloqueado. Testes de crash, worker obsoleto, recuperação somente leitura, índice e entrypoint desabilitado/fence emulador adicionados; novo HEAD precisa passar CI. O índice é declarativo, não foi implantado. Troca de número exige contrato de revogação e projeto específico; não apagar instâncias, segredos, reservas ou dados reais. Nenhum deploy, Command posterior.

## CI #748 e preparação da troca segura de número

Run 46281888403, SHA 716d9bf9842234a8a0583684fd60033022d80c04: SUCCESS 46/46, 591 testes principais (49 condicionais), 33 transacionais + 16 regras Firestore, SDK 24/24 sem rejeição terminal, 220 ocorrências de Transaction lock timeout; navegador e entrypoint PASS. Novo incremento registra evidência de logout validado vinculada ao lease e invalida prova em nova aquisição; fence de epoch nas tarefas de atendimento, sem replay entre sessões. Testes novos requerem CI. A evidência simulada não prova revogação real. Proposta de rotação segura em docs/PROPOSTA_ADR_T13_7_EVOLUTION_TROCA_NUMERO.md; não se altera contrato de identificação, rota administrativa, IAM ou V4 sem aprovação/qualificação. Nenhuma troca real realizada. T13.7 aberta; Command posterior.
