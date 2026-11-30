# Proposta de adendo ADR-008 — autoridade interna do Core no worker Evolution

Estado: APROVADA pelo Diretor em 29/11/2026 (`pode implantar`), incorporada como adendo da ADR-008. Implementação incremental T13.7, antes da T14; não autoriza operação real, mudança de stack, autoridade humana ou endpoint público.

## Necessidade

A ADR-008 limita a superfície de execução ao gateway T07 com identidade humana autenticada e membership ativa. O worker Evolution é um serviço interno, não um usuário OWNER/ADMIN/OPERATOR autenticado. Reutilizar o userId de um humano ou criar TenantContext privilegiado artificial para chamar execute seria bypass de segurança. A prévia read-only já usa os mesmos motores T03/T06, mas não registra pedido. Precisamos de caminho interno explicitamente autorizado pelo Diretor.

## Proposta

1. Reutilizar o mesmo GovernedAutonomyService e contratos T03/T04/T06, sem novo endpoint de Internet. Autoridade de máquina separada da humana; método privado/interno recebe referência de job (não tenant/customer/role arbitrários do modelo). O servidor resolve binding e job canônicos do inbox; requer identidade própria do worker, allowlist publicada pelo OWNER/ADMIN, modo AUTONOMOUS_GOVERNED, capability/plano e flags existentes, limites e prova do cliente. ASSIST/COPILOT mantêm execução humana, não aceitar approvalId inventado pelo worker.
2. Preparação de composição: proposta untrusted de IA, estrita em SKU/quantidade/opções e CEP, validada por T03 e T06. A composição explícita deterministicamente reconhecida é caminho confiável inicial. Modelo não determina preços, não escolhe cliente, não confirma pedido ou executa ferramenta. Propostas ambíguas/incompletas/riscos seguem esclarecimento ou handoff.
3. Fence de autoridade no Firestore: recibo T07 vinculado ao inbox, tenant/unidade/cliente, sessionEpoch, claimId, versão da política, perfil, catálogo, capability, subscription, titular/reserva, última mensagem e conversa em AI, opt-out, risco e idempotencyKey do evento. A transação de escrita T03 revalida a autoridade canônica, consumo da decisão e pedido, não apenas preflight fora da transação. Proibir execução de eventos antigos ou após takeover/logout. Sem repetição de side effect incerto. Validar novo fence com concorrência/timeout/recovery em emulador.
4. ORDER_DRAFT primeiro, depois ORDER_CONFIRM somente com mensagem autenticada vinculada ao orderId e total exato. A resposta de confirmação precisa sair do outbox durável e ser demonstrada, não presumida. Mudanças do cliente exigem revisão CAS do rascunho e nova confirmação. Nenhuma cobrança antes da confirmação. Não ampliar allowlist em silêncio: a atualização governada de draft deve ter contrato e teste aprovado.
5. PAYMENT_CREATE e PRODUCTION_RELEASE somente a partir de pedido confirmado e autorização apropriada, política T07, prova do método escolhido, estado PSP/cash canônico e gate de pagamento real. Fences e outbox/saga T04/T06 existentes, conciliação de incerteza e sem ACK fabricado. Recuperação e notificações somente com consentimento/canal vigentes; T07 RECOVERY_PREPARE não é permissão de disparo.
6. Separar construção simulada e certificação interna de homologação de Evolution/PSP real. Default desabilitado; não delegar autoridade administrativa ao worker comercial; sem alteração de IAM real neste incremento. Rollback desliga a execução e mantém evidências e pedidos persistidos.

## Gates

Prova por testes unitários e Firestore: autenticação de serviço e origem, escopo, actor não humano, aprovação de política, race de takeover/opt-out/logout, política/catalog/CEP alterados, pedido divergente, idempotência, lease expirado, falha após persistência, rejeição de privilégio de modelos e mesma prova na transação de mutação. Jornada E2E de pedido/pagamento/cozinha com mocks de provedor, revisão independente e CI integral. Nenhuma aprovação/produção/merge implícita. Homologação de dois estabelecimentos é gate externo posterior.
