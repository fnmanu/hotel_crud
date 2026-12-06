# Sistema de Gestão Hoteleira — Hotel Sol & Mar

Aplicação web CRUD desenvolvida em **Node.js**, **Express** e **MySQL/MariaDB** (`hotel`) para gerenciamento de reservas hoteleiras, com autenticação por perfil (Hóspede e Funcionário/Administrador) e integração com regras de negócio no banco de dados.

## Tecnologias Utilizadas
- **Backend:** Node.js, Express, `mysql2`, `dotenv`
- **Frontend:** HTML5, CSS3, JavaScript (Fetch API)
- **Banco de Dados:** MySQL / MariaDB (10 tabelas, restrições `CHECK`, chaves estrangeiras e triggers de validação)

## Estrutura do Projeto
```text
hotel-crud/
├── banco/
│   ├── backup_hotel.sql    # Dump completo (estrutura + dados) do banco hotel
│   └── modeloER.mwb        # Modelo Entidade-Relacionamento (MySQL Workbench)
├── public/
│   ├── index.html          # Página Home institucional + Login por CPF
│   ├── hospede.html        # Área do Hóspede (consulta e edição das próprias reservas)
│   └── admin.html          # Painel do Funcionário (cadastro, consulta, reagendamento, cancelamento e exclusão)
├── .env.example            # Modelo de variáveis de ambiente
├── package.json            # Dependências e scripts do projeto
├── package-lock.json
├── README.md
└── server.js               # Servidor Express e rotas da API REST