# C05 — Consumo e quotas — candidata de engenharia
CURRENT confirmado 01/12/2026: Atende main cafae3defed90f13adaafe782c4f67f99378d947, Command main a1e2579d2824b094fe2704901373ebc6f21eb08e. C04 bilateral integrada e CI pós-merge verde. Escopo C05, não C06/produção.

Autoridades: subscriptions e catálogo C04, usageCounters por tenant/métrica/período. Novo registro de operação subordinado ao contador, sem segunda autoridade de limite. Reserva mensal UTC (formato YYYY-MM existente), assinatura/vigência e teto local na mesma transação. Operação estável por tenant/métrica/id; replay não concede novo consumo e mudança de escopo é conflito. Capacidade reservada não é devolvida automaticamente na incerteza. Marcadores persistentes 70/90/100 por tenant/métrica/mês; não são entrega externa de notificação. Limite zero bloqueia. Consulta de uso não contém custos internos. Contadores existentes preservados. Regras server-only cobrem as novas coleções.

Gate: limites, concorrência em emulator, replay, isolamento, suspensão, corrupção, rollover. Esta fundação ainda não certifica call sites IA/follow-up/recovery, reconciliação de tentativas e custos, telemetria Command ou UI. Nenhuma cobrança, deploy, IAM ou credencial real. C06 permanece bloqueada até conclusão C05.

## Integração local de atividades
Follow-up: cada tentativa efetivamente registrada (COMPLETED/RETRY/FAILED) consome uma unidade no commit da atualização CAS; agendamento e cancelamento não consomem. Recovery: a preparação de uma nova ação consome uma unidade no mesmo commit da ação, tanto no operador quanto no worker T07; não há envio novo. Replays existentes preservados. Unidade apenas quando conhecida pelo caminho autorizado; legado sem atribuição permanece sem unitId. Estas semânticas de contagem são decisões técnicas propostas para a candidata, sujeitas à revisão do Diretor; não alteram preço nem contratos pagos.

## Roteador multimodelo
Runtime e smoke dedicados instalam FirestoreCognitiveQuota por padrão, sem flag de bypass. Reserva antes da primeira tentativa, registro STARTED antes de cada provedor, evento de metering no commit de finalização. Fallback conta tentativas internas separadas, não nova ação lógica. Rechecagem de assinatura/limite/período, replay bloqueia novo envio, falha de persistência impede chamadas seguintes. Capacidade retida em caso incerto. Sem prompts ou segredos persistidos. Snapshot de preço, reconciliação operacional, testes e contraparte Command/UI ainda precisam fechamento.

## Visão local e FinOps
Painel administrativo na home reutiliza sessão/tenant e consulta somente contagem, teto, saldo e thresholds; não expõe custo/margem. Falha ou escopo divergente ficam indisponíveis, não zero. `COGNITIVE_PRICE_SNAPSHOTS_FILE` é projeção privada opcional dos preços aprovados pela FM, sem preço default ou consulta externa; snapshot inválido não é aceito. Estimativa USD em micro-unidades não equivale a valor efetivamente faturado pelo provedor. A falta de snapshot/token continua UNKNOWN. Testes sintéticos de fallback, suspensão, bloqueio, contagem e UI adicionados. Testes de recuperação anteriores exigiram atualização do simulador para getAll e ID de assinatura; não foram retiradas asserções.


## Gate de segurança superveniente (2026-12-01)
CI 46740070388 falhou no npm audit por websocket-driver 0.8.0 (GHSA-7487-9gcw-9w8w / GHSA-v674-7268-hvqh), avisos publicados no banco GitHub em 01/12. Versão corrigida 0.8.1 confirmada no registro oficial npm; alteração pontual de versão, resolved e integrity do lock, dependências e engines inalterados. CI deve verificar npm ci e audit novamente. Não desabilitar audit.
