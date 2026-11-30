# Proposta de ADR — troca segura de número WhatsApp (T13.7)

Status: proposta para aprovação do Diretor. Não autoriza operação real.

## Requisito
OWNER troca o número pela interface, sem scripts por assinante. Deve haver revogação comprovada da sessão antiga, exclusividade por tenant/unidade, nova credencial, novo QR e validação do titular. Nenhum atendimento ou cobrança é ativado por pareamento.

## Evidência e decisão pendente
O código de referência Evolution 182c255ae351ff31043d7d6b872799b809338c42 contém /instance/create, /instance/logout e /instance/delete; não contém rota específica para alteração segura de número/token. O binário V4 local ainda precisa de qualificação em ambiente isolado. LOW-02 proíbe inferir revogação de HTTP 400, close, exclusão de sessão ou instância. O novo recibo interno de logout positivo + readback é pré-condição técnica, não comprovação de revogação no aparelho.

Proposta preferencial: manter identidade lógica tenant/unidade e introduzir geração de credencial/sessão no worker isolado, com confirmação explícita do OWNER do novo telefone. Verificar a revogação anterior pelo contrato do provedor qualificado; armar fence transacional e exclusão Meta, verificar ausência de claims conflitantes, plano/titular, ausência de envio reservado e uso único da evidência anterior. Somente o provisioner pode rotacionar a credencial e preparar instância; a aplicação comercial mantém acesso restrito por segredo. Preservar histórico de conversas, preferências e auditoria, invalidar webhook/token anterior e trabalho pendente de sessão anterior. Não reutilizar material de autenticação antiga. A troca não deve usar a chave administrativa na API comercial nem adotar instâncias manuais. Determinar por teste do V4 se é possível substituir credencial de forma suportada ou se será necessária instância física nova; não ampliar gateway nem recompilar a imagem certificada por presunção. Se exigir novo binário, nova candidata isolada e auditoria independente, sem substituir V4.

## Critérios internos
- Casos positivos, duas unidades e duas empresas, corrida Meta/QR/logout/troca/worker, mudança de titular e plano; sem duplicidade, sem bypass de lease.
- Testar versões e tokens antigos negados, webhook antigo recusado, inbox/outbox antigo suprimido, nova sessão somente após novo QR e validação do número.
- Falhas entre revogação, rotação, preparação e readback: checkpoints duráveis, reconciliação sem repetição cega, UNKNOWN/BLOCKED quando houver incerteza, sem apagar reservas ou fatos históricos por presunção.
- Provar ausência de rota administrativa e IAM de administração no runtime comercial, quotas/limites, revisão de logs sem segredos, simulação completa do worker e recuperação.
- Não oferecer botão funcional de troca enquanto o contrato acima não estiver implementado e validado.

## Gate externo separado
Teste no dispositivo voluntário, verificar remoção do aparelho conectado, tentativa de reconexão com material antigo rejeitada e pareamento do novo número. Nenhuma dependência externa bloqueia implementação e simulação interna; impede somente ativação real. O telefone pessoal usado na preparação anterior não deve ser adotado nem alterado automaticamente.

## Decisão requerida
Aprovar mudança do ciclo de vida/rotação acima, condicionada à verificação do contrato da imagem V4 ou qualificação de candidata nova. Esta proposta não representa implementação completa da troca de número. A prova de logout e o fence de sessão adicionados nesta revisão são controles preparatórios que não alteram a identidade lógica atual nem concedem novas permissões.
