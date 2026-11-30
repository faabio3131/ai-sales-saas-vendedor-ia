# ADR-008 — T07: autonomia comercial governada e Tool Gateway

**Escopo:** engenharia interna T07, não é autorização de implantação externa, homologação WhatsApp/Pix ou go-live.

## Decisão arquitetural
A recomendação do modelo é **dado não confiável**, nunca uma permissão, comprovante ou execução. A única superfície de execução governada é `POST /api/autonomy/units/:unitId/execute`, com sessão autenticada, membership ativa e `TenantContext` obtido no servidor. O payload **não aceita** `tenantId`, `role`, `OPERATION_MODE`, `refund`, `finance`, `status`, `connectorId` nem ferramenta fora de allowlist. Comandos passam por serviços de domínio T03, T04 e T06; o gateway não altera diretamente valores, status financeiros ou estados de cozinha.

### Modos por unidade
| Modo | Leitura de status | Ações de escrita | Execução financeira |
|---|---|---|---|
| `ASSIST` | Permitida quando habilitada | Somente após aprovação humana específica | Após confirmação real de cliente + aprovação + políticas T04 |
| `COPILOT` | Permitida quando habilitada | Somente após aprovação humana específica | Após confirmação real de cliente + aprovação + políticas T04 |
| `AUTONOMOUS_GOVERNED` | Permitida quando habilitada | Apenas allowlist publicada pelo OWNER/ADMIN; limites de valor e provas canônicas | Apenas pedido confirmado, prova confiável, risco liberado e valor dentro do limite ou aprovação válida |

**Default absoluto:** sem política publicada, `ASSIST` + allowlist vazia + limites zero. `AUTONOMOUS` legado é recusado como autorização de execução. Publicar política exige versão esperada e OWNER/ADMIN; as políticas são isoladas por tenant/unidade e não podem alterar o modo `NATIVE_OPERATIONS`/`INTEGRATED_OPERATIONS` do Food Pack.

### Allowlist estrita
`ORDER_STATUS` (somente snapshot persistido), `ORDER_DRAFT` (T03 + pricing), `ORDER_CONFIRM` (T03 + prova exata de cliente + origem assinada), `PAYMENT_CREATE` (T04 + referência/total e PSP/recebedor da empresa), `PRODUCTION_RELEASE` (T06 + pagamento confirmado ou modalidade autorizada e configuração de conector), `RECOVERY_PREPARE` (somente preparação da recuperação mediante consentimento). Não há ferramentas para `REFUND`, `FINANCE_QUERY`, `SET_OPERATION_MODE`, `SEND_WHATSAPP`, `FORGE_STATUS`, descontos por prompt ou ativação de PDV não homologado.

### Aprovação humana e recibos
- `governanceUnitPolicies`: escrita versionada com transação/CAS.
- `governanceApprovals`: decisão OWNER/ADMIN imutável, unida a tenant/unidade, usuário executor, ferramenta, fingerprint completo da solicitação, versão de política, teto monetário e prazo máximo de 1 hora; revogação/consumo transacionais. Não substitui a confirmação expressa do cliente.
- `governanceToolReceipts`: reserva atômica por tenant/unidade/idempotencyKey, com fingerprint e ator. `RESERVED → COMPLETED` ou `REVIEW_REQUIRED`; incerteza de PSP/PDV ou crash não reexecuta efeito. Replay completo retorna o recibo, enquanto replay incerto ou mesmo key com payload diferente falha fechado.
- O resultado auditável expõe apenas IDs e estados necessários, não segredos, corpo inteiro de conversa nem tokens de PSP.

### Identidade assinada, risco e recuperação
`governanceTrustedInboundMessages` é uma coleção de provas que somente um ingresso de provedor **com assinatura validada** poderá preencher; mensagens criadas por funcionários no CRM não são evidência suficiente. `VerifiedCommercialChannelIngress` existe como serviço privado sem endpoint de Internet: ele valida assinatura, vínculo número-cliente-conversa, mensagem persistida, origem e referência. T08 deverá conectar o webhook oficial a esse contrato, sem assumir homologação.

`governanceOrderRiskAssessments` somente libera automação após avaliação de mensagem proveniente de canal confiável; ausência de prova é risco não liberado. Sinais de alergia, disputa, desconto fora de política e prompt injection permanecem bloqueados mesmo que uma mensagem posterior seja limpa; a exceção exige processo humano separado.

`governanceTrustedContactConsents` preserva opt-in/opt-out explícito proveniente de mensagem assinada. Recuperação governada apenas cria ação preparada; **nunca envia uma oferta** diretamente no gateway, nem contorna opt-out. Notificações operacionais continuam propriedade do outbox de eventos persistidos da T06 e seu conector real pertence à T08.

### Estados de checkout e produção
A trilha canônica é `ORDER_DRAFT → ORDER_CONFIRM → PAYMENT_CREATE → PRODUCTION_RELEASE`; T03 confirma valor/versão e mensagem original, T04 verifica pagamento e T06 decide uma única fila nativa ou um único envio externo aguardando ACK. Mensagem de IA jamais confirma pagamento, liberação ou entrega. Em modo integrado, o gateway retorna `AWAITING_ACK` até a integração produzir prova assinada; um ACK falso não pode ser produzido por esse endpoint.

### Não objetivos / gates externos
Sem disparos reais de Pix, credenciais de banco/WhatsApp, publicação em Contabo ou atualização automática da revisão Cloud Run. Esses gates são T08.1–T08.5. Não declarar que um texto do usuário é um webhook assinado, que uma CI prova integração com PSP externo, ou que `ASSIST` é consentimento de envio comercial.

## Adendo aprovado pelo Diretor — 29/11/2026, T13.7

A autorização explícita `pode implantar` para `PROPOSTA_ADR_T13_7_CORE_WORKER_AUTHORITY.md` estende a ADR-008 exclusivamente a um executor interno de serviço no worker Evolution. A rota HTTP e os papéis humanos continuam inalterados; não há impersonação. Implementação incremental obrigatória, sem liberação comercial automática. Primeiro ORDER_DRAFT, depois confirmação, pagamento e produção. Para a criação local de rascunho, a transação única registra pedido T03 + índice/contador + recibo T07 COMPLETED + reserva outbound e vínculo de rascunho ativo; não existe side effect externo antes da reserva. A autoridade é privada, configurada por identidade de serviço dedicada (ADC montado, projeto e principal verificados, distinta do runtime HTTP), flag EVOLUTION_CORE_AUTONOMY_ENABLED ausente/false por padrão, gates de tráfego e allowlist por unidade, assinatura com AUTONOMOUS_SALES, política AUTONOMOUS_GOVERNED com ORDER_DRAFT e teto, perfil/capability/catálogo/CEP vigentes, inbox autenticado/lease/epoch, titular, cliente, conversa AI sem opt-out, última mensagem e risco. Sem política/plano/valor elegível, manter prévia read-only. Um rascunho ativo por conversa: nova solicitação exige revisão humana até existir alteração autônoma governada. Recibo identifica principal e evento; humano não pode reproduzir recibo de serviço. Envio valida pedido e recibo novamente. Falha/ACK incerto preserva o pedido e o outbox; nunca reemitir automaticamente. A prova real do IAM e do canal é gate externo separado; confirmação/pagamentos/produção não foram automaticamente liberados por este adendo.

### ORDER_CONFIRM — incremento interno candidato

O comando exato `CONFIRMO PEDIDO <orderId> TOTAL <centavos> CENTAVOS` somente propõe confirmação. O executor privado exige allowlist ORDER_CONFIRM, AUTONOMOUS_SALES e teto atuais, rascunho ativo de serviço versão 1, recibo T07 original, inbox/outbox SENT da mesma sessão, mensagem outbound persistida e resposta posterior ao envio confirmado pelo adaptador (não significa leitura pelo cliente). A transação revalida prova T03, preço/catálogo/perfil/capability/entrega, lease/epoch, identidade, risco e política, então registra CAS T03 versão 2 + recibo ORDER_CONFIRM COMPLETED + reserva da resposta. Falhas, replays ou ACK incerto não autorizam novo efeito; a resposta é revalidada antes de enviar. Nenhuma cobrança/liberação de produção. Rascunhos anteriores sem ponteiro verificável falham fechado. Flag e autoridade humana permanecem inalteradas. CI e revisão independente ainda obrigatórias.

### PAYMENT_CREATE — incremento interno candidato

Comando exato `PAGAR PEDIDO <orderId> TOTAL <centavos> CENTAVOS VIA <modalidade>` exige ORDER_CONFIRM verificável e já enviado, mesmo cliente/sessão e pedido de serviço v2. O executor privado verifica política e teto de pagamento, plano, escopo, catálogo/entrega/capabilities, risco e opt-out. O T04 registra reserva única, índices, projeção do pedido e outbox financeiro na mesma transação do recibo T07 RESERVED; o executor verifica novamente antes de chamar o PSP. O provedor é determinado pela preferência e vínculo ativo da empresa, nunca pelo cliente/modelo; e-mail do pagador, quando necessário, vem exclusivamente do cadastro canônico. Pix dinâmico, link e checkout só quando suportados pelo adaptador efetivo; Pix manual exige chave cadastrada, cartão/dinheiro na entrega exigem configuração e entrega. Nenhuma modalidade manual significa quitação automática. Confirmação online somente por GET do PSP com referência, valor e identidade verificados. ACK incerto, expiração, alteração de autoridade ou interrupção não autorizam reemissão; referência PSP conhecida é preservada para conciliação, desconhecida exige investigação. Recibo T07 registra resultado sem instrumento/credencial; reserva e envio da resposta revalidam a autoridade. Nenhuma liberação de produção, mudança comercial, IAM, flags ou deploy. Testes exclusivamente com PSP sintético; CI cumulativa e auditoria independente continuam obrigatórias antes da certificação. 

### PRODUCTION_RELEASE — incremento interno candidato

O recibo de serviço PAYMENT_CREATE concluído agenda avaliação durável no próprio worker privado, sem criar outra cobrança ou exigir novo comando de produção. Reavalia autoridade da sessão, política (allowlist PRODUCTION_RELEASE), plano, risco, pedido, catálogo, capacidade FOOD_PRODUCTION, configuração T06, prova do envio e versão/evento financeiro T04. Pix e meios online exigem confirmação PSP_GET; cartão/dinheiro na entrega exigem seleção comprovada e modalidade ainda habilitada, permanecendo PENDING; Pix manual não presume quitação. Liberação T06 e recibo T07 atômicos com índice/capacidade/evento/outbox. Modo nativo QUEUED; integrado AWAITING_ACK somente para adaptador instalado e pronto, sem ACK fabricado. Nenhuma mudança de IAM, flags, credenciais, provedor real ou deploy. Espera limitada à janela do atendimento; mudanças de autoridade ou evidência levam a revisão. Recibos históricos sem agendamento não são reprocessados automaticamente. A notificação operacional continua no outbox T06, sem presumir entrega no Evolution/Meta. CI e auditoria independentes continuam obrigatórias.
