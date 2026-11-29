# T13.7 — Acesso administrativo Contabo e Plano B de deploy

**Registro de continuidade: 28/11/2026 (BRT).** Escopo exclusivo: AtendeVendeIA comercial independente. Referência certificada: PR #43 R4. Este documento registra o acesso e o procedimento existente, não concede novas permissões e não certifica deploy ou ativação comercial.

## 1. Acesso correto

| Item | Configuração |
| --- | --- |
| Destino | VPS comercial AtendeVendeIA na Contabo; não confundir com NFCore, Command ou instalação interna FM |
| Endereço SSH | Valor da variável `T13_DEPLOY_HOST` no ambiente protegido `t13-production-approval` |
| Porta | TCP 22 |
| Acesso administrativo confirmado | `root` |
| Conta exclusiva de implantação | `atendevende_t13` (UID/GID host 1003 na última verificação) |
| Estação de operação | Windows PowerShell, OpenSSH, identidade previamente autorizada e host key conhecida |
| Runtime comercial | `/opt/atendevendeia-t13-runtime` |
| Docker exclusivo | `unix:///run/t13-docker/docker.sock`, rootless |
| Projeto Compose | `atendevende-t13` |
| Configuração privada | `.t13-runtime.env` no diretório de runtime, modo 0400/0600 |
| Saúde local | `http://127.0.0.1:18080/api/health` |
| Projeto Firebase comercial | `ai-sales-saas-vendedor-ia-prod` |

**Evidência do Diretor, 28/11/2026 às 23h54 BRT:** a conexão `fmadmin` foi recusada por autenticação (`Permission denied (publickey,password)`); a conexão SSH com `root` no mesmo destino abriu o terminal Ubuntu 24.04.5 LTS com prompt administrativo. O acesso root é o mesmo empregado no provisionamento Gemini R3.1. Não presumir que fmadmin esteja provisionado neste VPS. Não insistir em senhas ou criar chaves por tentativa e erro.

### Abrir a sessão no PowerShell

Consultar o endereço exato no [ambiente protegido do repositório](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/settings/environments). O workflow oficial consome `vars.T13_DEPLOY_HOST`; a variável não deve ser confundida com o host de outro SaaS.

```powershell
$T13Host = Read-Host 'Endereco T13_DEPLOY_HOST confirmado'
ssh.exe -o StrictHostKeyChecking=yes "root@$T13Host"
```

Utilizar a identidade existente autorizada; não inventar caminho de chave. Para teste não interativo, acrescentar `-o BatchMode=yes -o ConnectTimeout=15`. Não desativar a verificação do host, nem aceitar chave de host nova/divergente sem validação por canal confiável. A conta root serve à administração do host; **nunca executar o script de rollout como root**. A partir da sessão autenticada, conferir `hostname`, `id -un`, `id atendevende_t13` e a existência do socket rootless antes de qualquer operação.

O repositório foi identificado como público nesta verificação. Por segurança, não duplicar o IP administrativo em novo arquivo público, não registrar senha, chave privada, token, conteúdo de arquivos secretos ou endereço de origem do operador. O valor exato do destino permanece na variável do ambiente protegido.

## 2. Plano A e Plano B

**Plano A:** workflow `.github/workflows/t13-controlled-deploy.yml`, iniciado manualmente com SHA, digest e run/attempt de selagem exatos. Aprovação humana nativa em `t13-production-approval`. O runner valida autorização, CI pós-merge, identidade dedicada e regras ACTIVE Firestore, assinatura Cosign, provenance SLSA v1 e SBOM CycloneDX; só então usa SSH com known_hosts pinado e a conta `atendevende_t13`.

**Plano B:** fallback manual certificado pelo SSH administrativo já autorizado, com execução do script oficial inalterado como `atendevende_t13`. Precedentes reais na issue #35: [PR37](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/issues/35#issuecomment-7167651488) e [PR42](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/issues/35#issuecomment-7221785202). O fallback não substitui revisão independente, selagem, aprovação nativa, Firestore ou verificação OCI. Não reclassificar um workflow FAILURE como SUCCESS, nem ampliar firewall para alcançar runners hospedados.

### Ordem obrigatória do fallback

1. Confirmar main exata, árvore auditada, CI verde, selo não expirado, digest e aprovação de produção nativa exata para a mesma versão. Confirmar que não há outro rollout em execução.
2. Confirmar host, estado anterior e saúde da API/reconciliador, autoridade do operador e isolamento da instalação FM. Registrar IDs/digests atuais e backup privado de configuração. Conferir disponibilidade e segurança do rollback da imagem anterior, inclusive compatibilidade com o overlay Gemini.
3. Recuperar do commit certificado, sem editar, os quatro arquivos oficiais: `deploy/t13-controlled-deploy.sh`, `deploy/t13-production.compose.yaml`, `deploy/payment-reconciler.compose.yaml`, `deploy/t13-gemini-api.overlay.compose.yaml`. Comparar hashes Git na origem e no destino, preservando ownership/permissões.
4. Validar o arquivo secreto privado e o modelo Gemini já configurados, sem ler/exibir valores; não criar nova chave ou renovar IAM por conveniência.
5. Executar o script oficial no diretório `/opt/atendevendeia-t13-runtime`, como `atendevende_t13`, com `T13_IMAGE_REF`, `T13_EXPECTED_SHA` e `T13_EXPECTED_FIREBASE_PROJECT` exatamente aprovados. O script valida Cosign, revisão OCI, health anterior, lock de concorrência, preflight Gemini no digest assinado antes de interromper serviços, e rollback.
6. Exigir exit 0, `T13_DEPLOY_HEALTH_VERIFIED`, `COMMERCIAL_PILOT_FLAGS_REMAIN_FALSE`, conferir estado persistido e os dois containers no digest esperado, API e worker healthy, ciclo real do reconciliador, HTTPS, isolamento tenant e preservação FM. Registrar evidências reais na issue #35. Se falhar, não declarar implantação; verificar reversão e não repetir cegamente.
7. Separadamente: Evolution V4, revogação LOW-02, QR e WhatsApp com número próprio de teste. Não ativar tráfego comercial, pagamentos reais ou T14 sem gates aplicáveis.

Se SSH administrativo também falhar, usar o console autorizado da Contabo pelo operador para diagnóstico; não contornar proteções nem mudar a infraestrutura sem autorização específica. Timeout do Desktop Commander durante a validação de PowerShell não demonstra falha do servidor; confirmar se o comando realmente executou antes de interpretar o resultado.

## 3. Checkpoint PR43 R4

- HEAD auditado: `c7509c40e8964a2fff0afb933f0715c431010acd`.
- Merge/main certificado: `9318ba05326758aa7518e65361032496f26c1771`.
- [CI pós-merge 46170727066](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46170727066): SUCCESS 44/44.
- [Selagem 46173883398](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46173883398): SUCCESS, attempt 1, Cosign/SLSA/CycloneDX verificados.
- Imagem: `ghcr.io/faabio3131/ai-sales-saas-vendedor-ia@sha256:5e5ea04b335a6588368259bb0ebb53f4ad11b0a6782c0b23ae71e521d2cfb7bd`.
- [Provisionamento R3.1](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/issues/35#issuecomment-7249084311): print do Diretor confirma mount privado, Gemini 3.8 Flash real sem fallback, backup e serviços anteriores preservados. Não repetir provisionamento sem necessidade.
- [Rollout 46215570077](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/actions/runs/46215570077), attempt 1: autorização nativa V2, CI, Firestore e OCI PASS; primeira conexão SSH do runner falhou por timeout TCP/22 (exit 255), antes de SCP ou script de deploy. O run permanece FAILURE.
- [Handoff operacional](https://github.com/faabio3131/ai-sales-saas-vendedor-ia/issues/35#issuecomment-7249522206): próximo passo é verificar condições atuais e realizar o Plano B; o login administrativo foi confirmado pelo Diretor no print posterior. Nenhuma implantação da PR43 é certificada por este registro.

## 4. Governança

Ler `docs/00_AUTHORITY_AND_EXECUTION_RULES.md`, `certification/T13_DIRECTOR_GEMINI_RELEASE_POLICY.md`, `docs/T13_EVOLUTION_GEMINI_ACTIVATION_RUNBOOK.md` e `docs/T13_SIGNED_RELEASE_AND_CONTROLLED_DEPLOY.md`. Este checkpoint é documental e não altera o commit certificado nem dispensa os gates. Corrigir o transporte automatizado de forma separada, sem liberar SSH indiscriminadamente.

**Estado:** acesso administrativo confirmado pelo operador; Plano B documentado; deploy da PR43 e homologação WhatsApp ainda pendentes. T13.7 aberta, T14 bloqueada.
