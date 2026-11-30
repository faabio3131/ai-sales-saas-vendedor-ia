# Proposta — delimitação de papéis CRM T13.7 (APROVADA pelo Diretor em 30/11/2026)

## Achado interno

A interface e a navegação administrativa CRM restringem OWNER/ADMIN, mas as rotas históricas /api/customers e /api/leads aplicam autenticação e membership por tenant sem distinguir leitura e alteração por papel. FoodOperationsPanel, RetailPanel e SchedulingPanel precisam da leitura de clientes para operadores autorizados; aplicar OWNER/ADMIN indiscriminadamente a toda rota quebraria jornadas existentes. A documentação canônica não especifica uma matriz completa de papéis CRM. O tenant RBAC vigente não representa permissão por unidade.

## Proposta para decisão do Diretor

Preservar o cadastro horizontal por tenant, sem inferir unidade ou criar novos papéis. Separar consulta operacional mínima de clientes para OWNER, ADMIN, MANAGER, ATTENDANT, OPERATOR, STAFF e CASHIER quando usada pelas jornadas já existentes; administração de identidade de cliente, leads e oportunidades e dados comerciais para OWNER/ADMIN. Negar papel desconhecido, VIEWER e DELIVERY para alterações CRM; avaliar se MANAGER/ATTENDANT/OPERATOR devem receber ações comerciais explícitas, nunca por simples membership. Memória cognitiva T02 continua subordinada ao consentimento/política própria, não ao CRM legado. Revisão obrigatória em mutações administrativas, sem aceitar identidade no corpo; verificar revogação e isolamento. Nenhuma mudança de papel, permissão ou produção nesta proposta.

## Gate

Após aprovação explícita da política, implementar guard server-side e matriz de testes de papéis com HTTP real emulador, manter jornadas operacionais, verificar UI e documentação. Este é um conflito interno de autorização, não dependência externa. A presente candidata avança nos campos, concorrência e provas autenticadas já autorizadas, sem declarar CRM integralmente encerrado. Certificação independente única no final da V1.0.

## Decisão e contrato aprovado

O Diretor aprovou expressamente a ADR e a execução integral em 30/11/2026. OWNER/ADMIN: administração e consulta; MANAGER/ATTENDANT/OPERATOR/STAFF/CASHIER: consulta operacional mínima; VIEWER/DELIVERY/desconhecido: negados. Sem novos privilégios, sem RBAC de unidade inventado. As rotas CRM, decisão comercial baseada em lead e dashboard administrativo usam membership vigente por requisição. Diretório operacional retorna somente id, tenantId, nome e situação; a visão explícita food por unidade retorna somente contatos ativos com identidade Evolution comprovada pelo predicado do Order Engine, telefone e vínculo necessário; CASHIER não utiliza a visão food. As rotas de memória legada são administrativas, com revisão ou null explícito para criação; não alteram consentimento/memória T02. PATCH cadastral, lead e oportunidade requerem revisão. Negação antecede consulta/mutação do domínio. As chamadas internas do Core mantêm suas autoridades próprias. Implementação candidata sujeita aos gates técnicos no SHA exato; não autoriza merge, produção ou certificação final.
