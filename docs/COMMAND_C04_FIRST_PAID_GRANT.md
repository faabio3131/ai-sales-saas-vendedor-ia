# C04 — histórico da candidata de primeira concessão paga

O perfil publicado em
[`3452fa46`](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/commit/3452fa46c132dff6c5643048947c6d5faef79565)
foi consolidado na C04 completa aprovada pelo Diretor. O commit e seu runbook
permanecem consultáveis no histórico; este caminho não é um segundo contrato ativo.

A referência vigente é a [ADR-018](ADR-018_COMMAND_C04_NATIVE_LICENSE_CONTRACT.md)
e o [runbook completo](RUNBOOK_COMMAND_C04_NATIVE_LICENSE.md), que cobrem primeira
concessão, extensão paga contígua e adoção específica. Use somente o protocolo
`src/command/licenseContract.ts` e o registro privado documentado nesse runbook.

Foram preservados o snapshot T12 publicado, o helper de leitura privada C08,
a autorização do binding antes das leituras e os testes úteis de concorrência,
revogação e integridade. O primeiro vetor está em
`tests/fixtures/command-license-v1/superseded-first-paid.json` exclusivamente para
comprovar rejeição do formato substituído. Ele não deve gerar comandos reais.

Dados do formato anterior exigem reconciliação explícita. Não apagar inbox,
estado ou assinatura para tentar novamente e não interpretar esses registros
como assinatura legada sem origem.
