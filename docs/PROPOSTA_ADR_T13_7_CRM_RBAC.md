# Proposta — delimitação de papéis CRM T13.7 (PENDENTE de decisão)

## Achado interno

A interface e a navegação administrativa CRM restringem OWNER/ADMIN, mas as rotas históricas /api/customers e /api/leads aplicam autenticação e membership por tenant sem distinguir leitura e alteração por papel. FoodOperationsPanel, RetailPanel e SchedulingPanel precisam da leitura de clientes para operadores autorizados; aplicar OWNER/ADMIN indiscriminadamente a toda rota quebraria jornadas existentes. A documentação canônica não especifica uma matriz completa de papéis CRM. O tenant RBAC vigente não representa permissão por unidade.

## Proposta para decisão do Diretor

Preservar o cadastro horizontal por tenant, sem inferir unidade ou criar novos papéis. Separar consulta operacional mínima de clientes para OWNER, ADMIN, MANAGER, ATTENDANT, OPERATOR, STAFF e CASHIER quando usada pelas jornadas já existentes; administração de identidade de cliente, leads e oportunidades e dados comerciais para OWNER/ADMIN. Negar papel desconhecido, VIEWER e DELIVERY para alterações CRM; avaliar se MANAGER/ATTENDANT/OPERATOR devem receber ações comerciais explícitas, nunca por simples membership. Memória cognitiva T02 continua subordinada ao consentimento/política própria, não ao CRM legado. Revisão obrigatória em mutações administrativas, sem aceitar identidade no corpo; verificar revogação e isolamento. Nenhuma mudança de papel, permissão ou produção nesta proposta.

## Gate

Após aprovação explícita da política, implementar guard server-side e matriz de testes de papéis com HTTP real emulador, manter jornadas operacionais, verificar UI e documentação. Este é um conflito interno de autorização, não dependência externa. A presente candidata avança nos campos, concorrência e provas autenticadas já autorizadas, sem declarar CRM integralmente encerrado. Certificação independente única no final da V1.0.
