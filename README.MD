# ☀ Hotel Sol & Mar — Sistema de Gestão Hoteleira (`hotel-crud`)

Sistema web completo para gestão hoteleira desenvolvido com **Node.js**, **Express** e **MySQL**, construído para a disciplina **COM10129 — Banco de Dados** da **Universidade Federal do Espírito Santo (UFES)**, Campus de Alegre / Departamento de Computação.

---

## 📋 Funcionalidades Principais

* **Autenticação e Primeiro Acesso (`/index.html`):**
  * Login por perfil (`cliente` ou `funcionario`) e CPF (11 dígitos), com redirecionamento para a área do hóspede (`/hospede.html`), painel da recepção/administração (`/admin.html`) ou painel exclusivo da gerência (`/gerente.html`).
  * Cadastro rápido de primeiro acesso para novos hóspedes com validação de unicidade de CPF na tabela `hospede`.
  * Catálogo institucional com as 5 categorias de acomodação (*Quarto Standard*, *Quarto Superior*, *Quarto Luxo*, *Quarto Master* e *Quarto Presidencial*) e serviços por área em carrossel com navegação por setas.
* **Área do Hóspede (`/hospede.html`):**
  * Criação e edição de reservas vinculadas ao hóspede logado, com validação de período, capacidade do quarto e conflito de datas.
  * Acesso direto ao extrato e consumos da estadia (`/faturamento.html`).
* **Painel do Funcionário (`/admin.html`):**
  * Cadastro, busca, filtro por status, reagendamento, cancelamento e exclusão de reservas.
  * Atalho para o módulo de hospedagem, consumo e pagamento (`/faturamento.html`) e, para gerentes, acesso ao `/gerente.html`.
* **Painel do Gerente (`/gerente.html`):**
  * Área restrita ao cargo de gerente para listar, buscar, cadastrar, editar e excluir funcionários (`nome`, `cpf`, `cargo`, `dtAdmissao`, `salario`).
* **Hospedagem, Consumo e Pagamento (`/faturamento.html`):**
  * Registro de check-in (`hospedagem`) e atualização do status do quarto para `OCUPADO`.
  * Lançamento e exclusão de consumos (`consumo`) vinculados a `servico`, com cálculo automático de `valorCobrado`.
  * Cálculo do resumo financeiro (diárias × valor da diária + consumos, total pago e saldo restante), registro de pagamentos (`pagamento`) por `formaPagamento` e encerramento da hospedagem (`dtCheckout`, `valorTotal`), concluindo a reserva (`CONCLUIDA`) e liberando o quarto (`DISPONIVEL`) em transação SQL.

---

## 🗄️ Banco de Dados Relacional (`hotel`)

O banco é composto por **10 tabelas** interligadas, chaves estrangeiras, restrições `CHECK` e triggers (`trg_reserva_bi` e `trg_reserva_bu`) para prevenção de sobreposição de datas e excesso de capacidade:

* `hospede`
* `funcionario`
* `tipoQuarto`
* `quarto`
* `reserva`
* `hospedagem`
* `servico`
* `formaPagamento`
* `pagamento`
* `consumo`

---

## 🛠️ Estrutura do Projeto

```text
hotel-crud/
├── public/
│   ├── index.html          # Página inicial, login, primeiro acesso e vitrine
│   ├── hospede.html        # Área do hóspede (reservas e acesso ao extrato)
│   ├── admin.html          # Painel operacional de reservas e atalhos
│   ├── gerente.html        # Painel gerencial de funcionários
│   └── faturamento.html    # Check-in, consumos, cálculo e pagamentos
├── server.js               # API REST em Node.js/Express + pool MySQL
├── scriptDDL.sql           # Script de definição do banco, constraints e triggers
├── scriptDML.sql           # Script de população inicial das tabelas
└── README.md