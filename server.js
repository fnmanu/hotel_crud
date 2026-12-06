const express = require('express');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'hotel',
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  dateStrings: true,
  waitForConnections: true,
  connectionLimit: 10
});

// Funções auxiliares de validação de reserva
async function existeConflitoReserva(idQuarto, dtEntrada, dtSaida, ignorarIdReserva = null) {
  let sql = `
    SELECT idReserva
    FROM reserva
    WHERE idQuarto = ?
      AND status <> 'CANCELADA'
      AND ? < dtSaida
      AND ? > dtEntrada
  `;
  const params = [Number(idQuarto), dtEntrada, dtSaida];

  if (ignorarIdReserva) {
    sql += ' AND idReserva <> ?';
    params.push(Number(ignorarIdReserva));
  }

  sql += ' LIMIT 1';
  const [rows] = await pool.query(sql, params);
  return rows.length > 0;
}

async function validarCapacidadeEPeriodo(idQuarto, dtEntrada, dtSaida, numHospedes) {
  if (dtSaida <= dtEntrada) {
    return 'A data de check-out deve ser posterior à data de check-in.';
  }

  const [quartos] = await pool.query(
    `SELECT t.capacidade
     FROM quarto q
     INNER JOIN tipoQuarto t ON t.idTipoQuarto = q.idTipoQuarto
     WHERE q.idQuarto = ?
     LIMIT 1`,
    [Number(idQuarto)]
  );

  if (!quartos.length) {
    return 'Quarto selecionado não encontrado.';
  }

  if (Number(numHospedes) > Number(quartos[0].capacidade)) {
    return `O número de hóspedes (${numHospedes}) excede a capacidade máxima do quarto (${quartos[0].capacidade}).`;
  }

  return null;
}

async function resolverHospede({
  idHospede,
  novoHospedeNome,
  novoHospedeCpf,
  novoHospedeDtNascimento,
  novoHospedeTelefone,
  novoHospedeEmail,
  novoHospedeCidade,
  novoHospedeUf
}) {
  if (idHospede) {
    return { idHospede: Number(idHospede) };
  }

  const nomeLimpo = String(novoHospedeNome || '').trim();
  const cpfLimpo = String(novoHospedeCpf || '').replace(/\D/g, '');

  if (!nomeLimpo || cpfLimpo.length !== 11) {
    return { erro: 'Selecione um hóspede existente ou informe nome completo e CPF válido (11 dígitos) do novo hóspede.' };
  }

  const [existentes] = await pool.query(
    'SELECT idHospede FROM hospede WHERE cpf = ? LIMIT 1',
    [cpfLimpo]
  );

  if (existentes.length) {
    return { idHospede: existentes[0].idHospede };
  }

  const dataNascFinal = novoHospedeDtNascimento
    ? String(novoHospedeDtNascimento).slice(0, 10)
    : '2000-01-01';

  const [insertHospede] = await pool.query(
    `INSERT INTO hospede (nome, cpf, dtNascimento, telefone, email, cidade, uf)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      nomeLimpo,
      cpfLimpo,
      dataNascFinal,
      novoHospedeTelefone ? String(novoHospedeTelefone).trim() : null,
      novoHospedeEmail ? String(novoHospedeEmail).trim() : null,
      novoHospedeCidade ? String(novoHospedeCidade).trim() : null,
      novoHospedeUf ? String(novoHospedeUf).trim().toUpperCase().slice(0, 2) : null
    ]
  );

  return { idHospede: insertHospede.insertId };
}

function calcularDiarias(dtEntrada, dtSaida) {
  const entrada = new Date(`${String(dtEntrada).slice(0, 10)}T00:00:00`);
  const saida = new Date(`${String(dtSaida).slice(0, 10)}T00:00:00`);
  const diffDias = Math.round((saida - entrada) / (1000 * 60 * 60 * 24));
  return Math.max(1, diffDias);
}

// Página inicial
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Autenticação por perfil e CPF
app.post('/api/login', async (req, res) => {
  try {
    const { perfil, cpf } = req.body;
    const cpfLimpo = String(cpf || '').replace(/\D/g, '');

    if (!['cliente', 'funcionario'].includes(perfil) || cpfLimpo.length !== 11) {
      return res.status(400).json({ erro: 'Selecione o perfil e informe um CPF válido com 11 dígitos.' });
    }

    if (perfil === 'cliente') {
      const [rows] = await pool.query(
        'SELECT idHospede, nome, cpf, cidade, uf FROM hospede WHERE cpf = ? LIMIT 1',
        [cpfLimpo]
      );
      if (!rows.length) {
        return res.status(401).json({ erro: 'Cliente não encontrado com este CPF. Use a opção de primeiro acesso para se cadastrar.' });
      }
      const h = rows[0];
      return res.json({
        usuario: {
          perfil: 'cliente',
          id: h.idHospede,
          nome: h.nome,
          cpf: h.cpf,
          cidade: h.cidade,
          uf: h.uf
        },
        redirecionar: '/hospede.html'
      });
    }

    const [rows] = await pool.query(
      'SELECT idFuncionario, nome, cpf, cargo FROM funcionario WHERE cpf = ? LIMIT 1',
      [cpfLimpo]
    );
    if (!rows.length) {
      return res.status(401).json({ erro: 'Funcionário não encontrado com este CPF.' });
    }
    const f = rows[0];
    const ehGerente = String(f.cargo || '').toLowerCase().includes('gerente');
    return res.json({
      usuario: {
        perfil: 'funcionario',
        id: f.idFuncionario,
        nome: f.nome,
        cargo: f.cargo,
        cpf: f.cpf
      },
      redirecionar: ehGerente ? '/gerente.html' : '/admin.html'
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro interno ao autenticar.', detalhe: err.message });
  }
});

// Primeiro acesso de hóspede
app.post('/api/hospedes/primeiro-acesso', async (req, res) => {
  try {
    const { nome, cpf, dtNascimento, telefone, email, cidade, uf } = req.body;
    const nomeLimpo = String(nome || '').trim();
    const cpfLimpo = String(cpf || '').replace(/\D/g, '');

    if (!nomeLimpo || cpfLimpo.length !== 11) {
      return res.status(400).json({ erro: 'Informe seu nome completo e um CPF válido com 11 dígitos.' });
    }

    const [existentes] = await pool.query(
      'SELECT idHospede FROM hospede WHERE cpf = ? LIMIT 1',
      [cpfLimpo]
    );

    if (existentes.length) {
      return res.status(409).json({
        erro: 'Já existe uma conta de hóspede cadastrada com este CPF. Use a aba "Já tenho cadastro" para entrar.'
      });
    }

    const dataNascFinal = dtNascimento ? String(dtNascimento).slice(0, 10) : '2000-01-01';
    const cidadeLimpa = cidade ? String(cidade).trim() : null;
    const ufLimpa = uf ? String(uf).trim().toUpperCase().slice(0, 2) : null;

    const [result] = await pool.query(
      `INSERT INTO hospede (nome, cpf, dtNascimento, telefone, email, cidade, uf)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        nomeLimpo,
        cpfLimpo,
        dataNascFinal,
        telefone ? String(telefone).trim() : null,
        email ? String(email).trim() : null,
        cidadeLimpa,
        ufLimpa
      ]
    );

    return res.status(201).json({
      usuario: {
        perfil: 'cliente',
        id: result.insertId,
        nome: nomeLimpo,
        cpf: cpfLimpo,
        cidade: cidadeLimpa,
        uf: ufLimpa
      },
      redirecionar: '/hospede.html'
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({
        erro: 'Já existe uma conta de hóspede cadastrada com este CPF. Use a aba "Já tenho cadastro" para entrar.'
      });
    }
    res.status(500).json({ erro: 'Erro ao cadastrar hóspede.', detalhe: err.message });
  }
});

// Funcionários (CRUD para o Painel do Gerente)
app.get('/api/funcionarios', async (req, res) => {
  try {
    const { busca } = req.query;
    let sql = `
      SELECT idFuncionario, nome, cpf, cargo, dtAdmissao, salario
      FROM funcionario
      WHERE 1=1
    `;
    const params = [];

    if (busca) {
      sql += ' AND (nome LIKE ? OR cpf LIKE ? OR cargo LIKE ?)';
      const termo = `%${busca}%`;
      params.push(termo, termo, termo);
    }

    sql += ' ORDER BY nome ASC';
    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao listar funcionários.', detalhe: err.message });
  }
});

app.post('/api/funcionarios', async (req, res) => {
  try {
    const { nome, cpf, cargo, dtAdmissao, salario } = req.body;
    const nomeLimpo = String(nome || '').trim();
    const cpfLimpo = String(cpf || '').replace(/\D/g, '');
    const cargoLimpo = String(cargo || '').trim();

    if (!nomeLimpo || cpfLimpo.length !== 11 || !cargoLimpo) {
      return res.status(400).json({ erro: 'Informe nome completo, CPF válido (11 dígitos) e cargo do funcionário.' });
    }

    const salarioNum = Number(salario);
    if (!Number.isFinite(salarioNum) || salarioNum <= 0) {
      return res.status(400).json({ erro: 'Informe um salário maior que R$ 0,00.' });
    }

    const [existentes] = await pool.query(
      'SELECT idFuncionario FROM funcionario WHERE cpf = ? LIMIT 1',
      [cpfLimpo]
    );
    if (existentes.length) {
      return res.status(409).json({ erro: 'Já existe um funcionário cadastrado com este CPF.' });
    }

    const admissaoFinal = dtAdmissao
      ? String(dtAdmissao).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    const [result] = await pool.query(
      `INSERT INTO funcionario (nome, cpf, cargo, dtAdmissao, salario)
       VALUES (?, ?, ?, ?, ?)`,
      [nomeLimpo, cpfLimpo, cargoLimpo, admissaoFinal, salarioNum]
    );

    return res.status(201).json({
      idFuncionario: result.insertId,
      mensagem: `Funcionário ${nomeLimpo} cadastrado com sucesso.`
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({ erro: 'Já existe um funcionário cadastrado com este CPF.' });
    }
    res.status(500).json({ erro: 'Erro ao cadastrar funcionário.', detalhe: err.message });
  }
});

app.put('/api/funcionarios/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, cpf, cargo, dtAdmissao, salario } = req.body;
    const nomeLimpo = String(nome || '').trim();
    const cpfLimpo = String(cpf || '').replace(/\D/g, '');
    const cargoLimpo = String(cargo || '').trim();

    if (!nomeLimpo || cpfLimpo.length !== 11 || !cargoLimpo) {
      return res.status(400).json({ erro: 'Informe nome completo, CPF válido (11 dígitos) e cargo.' });
    }

    const salarioNum = Number(salario);
    if (!Number.isFinite(salarioNum) || salarioNum <= 0) {
      return res.status(400).json({ erro: 'Informe um salário maior que R$ 0,00.' });
    }

    const [duplicado] = await pool.query(
      'SELECT idFuncionario FROM funcionario WHERE cpf = ? AND idFuncionario <> ? LIMIT 1',
      [cpfLimpo, Number(id)]
    );
    if (duplicado.length) {
      return res.status(409).json({ erro: 'Já existe outro funcionário cadastrado com este CPF.' });
    }

    const admissaoFinal = dtAdmissao
      ? String(dtAdmissao).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    const [result] = await pool.query(
      `UPDATE funcionario
       SET nome = ?, cpf = ?, cargo = ?, dtAdmissao = ?, salario = ?
       WHERE idFuncionario = ?`,
      [nomeLimpo, cpfLimpo, cargoLimpo, admissaoFinal, salarioNum, Number(id)]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ erro: 'Funcionário não encontrado.' });
    }

    res.json({ mensagem: 'Dados do funcionário atualizados com sucesso.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({ erro: 'Já existe outro funcionário cadastrado com este CPF.' });
    }
    res.status(500).json({ erro: 'Erro ao atualizar funcionário.', detalhe: err.message });
  }
});

app.delete('/api/funcionarios/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM funcionario WHERE idFuncionario = ?', [Number(id)]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ erro: 'Funcionário não encontrado.' });
    }
    res.json({ mensagem: 'Funcionário excluído com sucesso.' });
  } catch (err) {
    const statusCode = err.errno === 1451 ? 409 : 500;
    res.status(statusCode).json({
      erro: err.errno === 1451
        ? 'Não é possível excluir: existem reservas ou hospedagens vinculadas a este funcionário.'
        : (err.sqlMessage || err.message)
    });
  }
});

// Opções do hotel (hóspedes, quartos, funcionários, serviços e formas de pagamento)
app.get('/api/opcoes', async (req, res) => {
  try {
    const [hospedes] = await pool.query(
      'SELECT idHospede, nome, cpf FROM hospede ORDER BY nome'
    );
    const [quartos] = await pool.query(`
      SELECT q.idQuarto, q.numero, q.andar, q.status,
             t.idTipoQuarto, t.nome AS tipoNome, t.descricao, t.capacidade, t.valorDiaria
      FROM quarto q
      INNER JOIN tipoQuarto t ON t.idTipoQuarto = q.idTipoQuarto
      ORDER BY q.numero
    `);
    const [funcionarios] = await pool.query(
      'SELECT idFuncionario, nome, cargo FROM funcionario ORDER BY nome'
    );
    const [servicos] = await pool.query(
      'SELECT idServico, nome, descricao, valUn FROM servico ORDER BY idServico'
    );
    const [formasPagamento] = await pool.query(
      'SELECT idFormaPagamento, descricao FROM formaPagamento ORDER BY idFormaPagamento'
    );

    res.json({ hospedes, quartos, funcionarios, servicos, formasPagamento });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao carregar dados do hotel.', detalhe: err.message });
  }
});

// Consultar reservas
app.get('/api/reservas', async (req, res) => {
  try {
    const { idHospede, status, busca } = req.query;
    let sql = `
      SELECT r.idReserva, r.dtEntrada, r.dtReserva, r.dtSaida, r.numHospedes, r.status,
             r.idHospede, h.nome AS hospedeNome, h.cpf AS hospedeCpf,
             r.idQuarto, q.numero AS quartoNumero, q.andar,
             t.nome AS tipoQuarto, t.capacidade, t.valorDiaria,
             r.idFuncionario, f.nome AS funcionarioNome,
             hosp.idHospedagem, hosp.dtCheckin, hosp.dtCheckout, hosp.valorTotal AS hospedagemValorTotal
      FROM reserva r
      INNER JOIN hospede h ON h.idHospede = r.idHospede
      INNER JOIN quarto q ON q.idQuarto = r.idQuarto
      INNER JOIN tipoQuarto t ON t.idTipoQuarto = q.idTipoQuarto
      INNER JOIN funcionario f ON f.idFuncionario = r.idFuncionario
      LEFT JOIN hospedagem hosp ON hosp.idReserva = r.idReserva
      WHERE 1=1
    `;
    const params = [];

    if (idHospede) {
      sql += ' AND r.idHospede = ?';
      params.push(Number(idHospede));
    }
    if (status && status !== 'TODAS') {
      sql += ' AND r.status = ?';
      params.push(status);
    }
    if (busca) {
      sql += ' AND (CAST(r.idReserva AS CHAR) LIKE ? OR h.nome LIKE ? OR CAST(q.numero AS CHAR) LIKE ?)';
      const termo = `%${busca}%`;
      params.push(termo, termo, termo);
    }

    sql += ' ORDER BY r.idReserva DESC';
    const [rows] = await pool.query(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao consultar reservas.', detalhe: err.message });
  }
});

// Criar reserva
app.post('/api/reservas', async (req, res) => {
  try {
    let {
      idHospede,
      novoHospedeNome,
      novoHospedeCpf,
      novoHospedeDtNascimento,
      novoHospedeTelefone,
      novoHospedeEmail,
      novoHospedeCidade,
      novoHospedeUf,
      idQuarto,
      idFuncionario,
      dtEntrada,
      dtSaida,
      numHospedes,
      status
    } = req.body;

    if (!idQuarto || !dtEntrada || !dtSaida || !numHospedes) {
      return res.status(400).json({ erro: 'Preencha todos os campos obrigatórios da reserva.' });
    }

    const erroRegra = await validarCapacidadeEPeriodo(idQuarto, dtEntrada, dtSaida, numHospedes);
    if (erroRegra) {
      return res.status(400).json({ erro: erroRegra });
    }

    const statusFinal = status || 'ATIVA';
    if (statusFinal !== 'CANCELADA') {
      const conflito = await existeConflitoReserva(idQuarto, dtEntrada, dtSaida);
      if (conflito) {
        return res.status(409).json({
          erro: 'Já existe uma reserva ativa para este quarto no período informado.'
        });
      }
    }

    const hospedeResolvido = await resolverHospede({
      idHospede,
      novoHospedeNome,
      novoHospedeCpf,
      novoHospedeDtNascimento,
      novoHospedeTelefone,
      novoHospedeEmail,
      novoHospedeCidade,
      novoHospedeUf
    });
    if (hospedeResolvido.erro) {
      return res.status(400).json({ erro: hospedeResolvido.erro });
    }

    if (!idFuncionario) {
      const [funcs] = await pool.query('SELECT idFuncionario FROM funcionario ORDER BY idFuncionario ASC LIMIT 1');
      if (!funcs.length) {
        return res.status(400).json({ erro: 'Nenhum funcionário disponível para vincular à reserva.' });
      }
      idFuncionario = funcs[0].idFuncionario;
    }

    const [result] = await pool.query(
      `INSERT INTO reserva (dtEntrada, dtSaida, numHospedes, status, idHospede, idQuarto, idFuncionario)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        dtEntrada,
        dtSaida,
        Number(numHospedes),
        statusFinal,
        Number(hospedeResolvido.idHospede),
        Number(idQuarto),
        Number(idFuncionario)
      ]
    );

    res.status(201).json({ idReserva: result.insertId, mensagem: 'Reserva cadastrada com sucesso.' });
  } catch (err) {
    const statusCode = err.sqlState === '45000' || err.errno === 3819 ? 400 : 500;
    res.status(statusCode).json({ erro: err.sqlMessage || err.message });
  }
});

// Editar ou reagendar reserva
app.put('/api/reservas/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { idHospede, idQuarto, idFuncionario, dtEntrada, dtSaida, numHospedes, status } = req.body;

    const [atuais] = await pool.query(
      'SELECT idQuarto, dtEntrada, dtSaida, numHospedes, status FROM reserva WHERE idReserva = ? LIMIT 1',
      [Number(id)]
    );
    if (!atuais.length) {
      return res.status(404).json({ erro: 'Reserva não encontrada.' });
    }

    const atual = atuais[0];
    const quartoFinal = idQuarto ? Number(idQuarto) : Number(atual.idQuarto);
    const entradaFinal = dtEntrada || atual.dtEntrada;
    const saidaFinal = dtSaida || atual.dtSaida;
    const hospedesFinal = numHospedes ? Number(numHospedes) : Number(atual.numHospedes);
    const statusFinal = status || atual.status;

    const erroRegra = await validarCapacidadeEPeriodo(quartoFinal, entradaFinal, saidaFinal, hospedesFinal);
    if (erroRegra) {
      return res.status(400).json({ erro: erroRegra });
    }

    if (statusFinal !== 'CANCELADA') {
      const conflito = await existeConflitoReserva(quartoFinal, entradaFinal, saidaFinal, Number(id));
      if (conflito) {
        return res.status(409).json({
          erro: 'Já existe uma reserva ativa para este quarto no período informado.'
        });
      }
    }

    const [result] = await pool.query(
      `UPDATE reserva
       SET idHospede = COALESCE(?, idHospede),
           idQuarto = COALESCE(?, idQuarto),
           idFuncionario = COALESCE(?, idFuncionario),
           dtEntrada = ?,
           dtSaida = ?,
           numHospedes = COALESCE(?, numHospedes),
           status = COALESCE(?, status)
       WHERE idReserva = ?`,
      [
        idHospede ? Number(idHospede) : null,
        quartoFinal,
        idFuncionario ? Number(idFuncionario) : null,
        entradaFinal,
        saidaFinal,
        hospedesFinal,
        statusFinal,
        Number(id)
      ]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ erro: 'Reserva não encontrada.' });
    }
    res.json({ mensagem: 'Reserva atualizada com sucesso.' });
  } catch (err) {
    const statusCode = err.sqlState === '45000' || err.errno === 3819 ? 400 : 500;
    res.status(statusCode).json({ erro: err.sqlMessage || err.message });
  }
});

// Cancelar reserva
app.patch('/api/reservas/:id/cancelar', async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query(
      `UPDATE reserva SET status = 'CANCELADA' WHERE idReserva = ?`,
      [Number(id)]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ erro: 'Reserva não encontrada.' });
    }
    res.json({ mensagem: 'Reserva cancelada com sucesso.' });
  } catch (err) {
    res.status(500).json({ erro: err.sqlMessage || err.message });
  }
});

// Excluir reserva
app.delete('/api/reservas/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM reserva WHERE idReserva = ?', [Number(id)]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ erro: 'Reserva não encontrada.' });
    }
    res.json({ mensagem: 'Reserva excluída com sucesso.' });
  } catch (err) {
    const statusCode = err.errno === 1451 ? 409 : 500;
    res.status(statusCode).json({
      erro: err.errno === 1451
        ? 'Não é possível excluir: existe uma hospedagem vinculada a esta reserva.'
        : (err.sqlMessage || err.message)
    });
  }
});

// Hospedagem (Check-in), Consumo, Pagamento e Faturamento
app.get('/api/reservas/:id/faturamento', async (req, res) => {
  try {
    const idReserva = Number(req.params.id);
    const [reservas] = await pool.query(`
      SELECT r.idReserva, r.dtEntrada, r.dtSaida, r.numHospedes, r.status,
             h.idHospede, h.nome AS hospedeNome, h.cpf AS hospedeCpf,
             q.idQuarto, q.numero AS quartoNumero, q.andar, q.status AS statusQuarto,
             t.nome AS tipoQuarto, t.valorDiaria,
             hosp.idHospedagem, hosp.dtCheckin, hosp.dtCheckout, hosp.valorTotal AS hospedagemValorTotal,
             hosp.idFuncionarioCheckin
      FROM reserva r
      INNER JOIN hospede h ON h.idHospede = r.idHospede
      INNER JOIN quarto q ON q.idQuarto = r.idQuarto
      INNER JOIN tipoQuarto t ON t.idTipoQuarto = q.idTipoQuarto
      LEFT JOIN hospedagem hosp ON hosp.idReserva = r.idReserva
      WHERE r.idReserva = ?
      LIMIT 1
    `, [idReserva]);

    if (!reservas.length) {
      return res.status(404).json({ erro: 'Reserva não encontrada.' });
    }

    const r = reservas[0];
    const diarias = calcularDiarias(r.dtEntrada, r.dtSaida);
    const valorDiaria = Number(r.valorDiaria || 0);
    const totalDiarias = Number((diarias * valorDiaria).toFixed(2));

    let consumos = [];
    let pagamentos = [];
    let totalPago = 0;

    if (r.idHospedagem) {
      const [rowsConsumo] = await pool.query(`
        SELECT c.idConsumo, c.idHospedagem, c.idServico, s.nome AS servicoNome, s.valUn,
               c.quant, c.dtConsumo, c.valorCobrado
        FROM consumo c
        INNER JOIN servico s ON s.idServico = c.idServico
        WHERE c.idHospedagem = ?
        ORDER BY c.dtConsumo DESC, c.idConsumo DESC
      `, [Number(r.idHospedagem)]);
      consumos = rowsConsumo;

      const [rowsPag] = await pool.query(`
        SELECT p.idPagamento, p.valor, p.dtPagamento, p.idFormaPagamento, fp.descricao AS formaPagamento
        FROM pagamento p
        INNER JOIN formaPagamento fp ON fp.idFormaPagamento = p.idFormaPagamento
        WHERE p.idHospedagem = ?
        ORDER BY p.dtPagamento DESC, p.idPagamento DESC
      `, [Number(r.idHospedagem)]);
      pagamentos = rowsPag;
      totalPago = Number(pagamentos.reduce((acc, p) => acc + Number(p.valor || 0), 0).toFixed(2));
    }

    const totalConsumos = Number(
      consumos.reduce((acc, item) => acc + Number(item.valorCobrado || 0), 0).toFixed(2)
    );
    const totalGeral = Number((totalDiarias + totalConsumos).toFixed(2));
    const saldoRestante = Number(Math.max(0, totalGeral - totalPago).toFixed(2));

    res.json({
      reserva: r,
      resumo: {
        diarias,
        valorDiaria,
        totalDiarias,
        totalConsumos,
        totalGeral,
        totalPago,
        saldoRestante
      },
      consumos,
      pagamentos
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao calcular faturamento da reserva.', detalhe: err.message });
  }
});

// Registrar check-in (cria registro em hospedagem)
app.post('/api/hospedagens/checkin', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { idReserva, idFuncionarioCheckin, dtCheckin } = req.body;
    if (!idReserva) {
      conn.release();
      return res.status(400).json({ erro: 'Informe a reserva para realizar o check-in.' });
    }

    await conn.beginTransaction();

    const [reservas] = await conn.query(
      'SELECT idReserva, status, idQuarto, idFuncionario FROM reserva WHERE idReserva = ? LIMIT 1',
      [Number(idReserva)]
    );
    if (!reservas.length) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ erro: 'Reserva não encontrada.' });
    }

    const resv = reservas[0];
    if (resv.status === 'CANCELADA') {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ erro: 'Não é possível fazer check-in em uma reserva cancelada.' });
    }

    const [hospExistente] = await conn.query(
      'SELECT idHospedagem FROM hospedagem WHERE idReserva = ? LIMIT 1',
      [Number(idReserva)]
    );
    if (hospExistente.length) {
      await conn.rollback();
      conn.release();
      return res.status(409).json({ erro: 'Esta reserva já possui check-in / hospedagem registrada.' });
    }

    let funcId = idFuncionarioCheckin ? Number(idFuncionarioCheckin) : Number(resv.idFuncionario);
    if (!funcId) {
      const [funcs] = await conn.query('SELECT idFuncionario FROM funcionario ORDER BY idFuncionario ASC LIMIT 1');
      if (!funcs.length) {
        await conn.rollback();
        conn.release();
        return res.status(400).json({ erro: 'Nenhum funcionário disponível para registrar o check-in.' });
      }
      funcId = funcs[0].idFuncionario;
    }

    const checkinFinal = dtCheckin
      ? String(dtCheckin).replace('T', ' ').slice(0, 19)
      : new Date().toISOString().slice(0, 19).replace('T', ' ');

    const [insHosp] = await conn.query(
      `INSERT INTO hospedagem (dtCheckin, dtCheckout, valorTotal, idFuncionarioCheckin, idReserva)
       VALUES (?, NULL, NULL, ?, ?)`,
      [checkinFinal, funcId, Number(idReserva)]
    );

    await conn.query(
      `UPDATE quarto SET status = 'OCUPADO' WHERE idQuarto = ?`,
      [Number(resv.idQuarto)]
    );

    await conn.commit();
    conn.release();
    res.status(201).json({
      idHospedagem: insHosp.insertId,
      mensagem: 'Check-in registrado com sucesso.'
    });
  } catch (err) {
    await conn.rollback();
    conn.release();
    res.status(500).json({ erro: 'Erro ao registrar check-in.', detalhe: err.message });
  }
});

// Lançar consumo na tabela consumo
app.post('/api/hospedagens/:idHospedagem/consumos', async (req, res) => {
  try {
    const idHospedagem = Number(req.params.idHospedagem);
    const { idServico, quant, dtConsumo } = req.body;
    const qtd = Number(quant || 1);

    if (!idServico || !Number.isInteger(qtd) || qtd <= 0) {
      return res.status(400).json({ erro: 'Selecione um serviço e informe uma quantidade inteira maior que zero.' });
    }

    const [hosps] = await pool.query(
      'SELECT idHospedagem, dtCheckout FROM hospedagem WHERE idHospedagem = ? LIMIT 1',
      [idHospedagem]
    );
    if (!hosps.length) {
      return res.status(404).json({ erro: 'Hospedagem não encontrada. Realize o check-in primeiro.' });
    }

    const [servicos] = await pool.query(
      'SELECT idServico, nome, valUn FROM servico WHERE idServico = ? LIMIT 1',
      [Number(idServico)]
    );
    if (!servicos.length) {
      return res.status(404).json({ erro: 'Serviço não encontrado.' });
    }

    const valorCobrado = Number((Number(servicos[0].valUn) * qtd).toFixed(2));
    const dataConsumoFinal = dtConsumo
      ? String(dtConsumo).replace('T', ' ').slice(0, 19)
      : new Date().toISOString().slice(0, 19).replace('T', ' ');

    const [result] = await pool.query(
      `INSERT INTO consumo (idHospedagem, idServico, quant, dtConsumo, valorCobrado)
       VALUES (?, ?, ?, ?, ?)`,
      [idHospedagem, Number(idServico), qtd, dataConsumoFinal, valorCobrado]
    );

    res.status(201).json({
      idConsumo: result.insertId,
      mensagem: `Consumo de ${servicos[0].nome} (${qtd}x) lançado com sucesso.`
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao lançar consumo.', detalhe: err.message });
  }
});

// Excluir item de consumo
app.delete('/api/consumos/:idConsumo', async (req, res) => {
  try {
    const { idConsumo } = req.params;
    const [result] = await pool.query('DELETE FROM consumo WHERE idConsumo = ?', [Number(idConsumo)]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ erro: 'Item de consumo não encontrado.' });
    }
    res.json({ mensagem: 'Consumo removido com sucesso.' });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao remover consumo.', detalhe: err.message });
  }
});

// Registrar pagamento, fechar hospedagem (dtCheckout + valorTotal) e concluir reserva
app.post('/api/pagamentos', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { idHospedagem, idFormaPagamento, valor, dtPagamento, concluirCheckout } = req.body;
    const valorNum = Number(valor);

    if (!idHospedagem || !idFormaPagamento || !Number.isFinite(valorNum) || valorNum <= 0) {
      conn.release();
      return res.status(400).json({ erro: 'Informe a hospedagem, a forma de pagamento e um valor maior que R$ 0,00.' });
    }

    await conn.beginTransaction();

    const [hosps] = await conn.query(`
      SELECT hosp.idHospedagem, hosp.idReserva, r.dtEntrada, r.dtSaida, r.idQuarto, t.valorDiaria
      FROM hospedagem hosp
      INNER JOIN reserva r ON r.idReserva = hosp.idReserva
      INNER JOIN quarto q ON q.idQuarto = r.idQuarto
      INNER JOIN tipoQuarto t ON t.idTipoQuarto = q.idTipoQuarto
      WHERE hosp.idHospedagem = ?
      LIMIT 1
    `, [Number(idHospedagem)]);

    if (!hosps.length) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ erro: 'Hospedagem não encontrada.' });
    }

    const h = hosps[0];
    const [formas] = await conn.query(
      'SELECT idFormaPagamento, descricao FROM formaPagamento WHERE idFormaPagamento = ? LIMIT 1',
      [Number(idFormaPagamento)]
    );
    if (!formas.length) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ erro: 'Forma de pagamento não encontrada.' });
    }

    const pagDataFinal = dtPagamento
      ? String(dtPagamento).replace('T', ' ').slice(0, 19)
      : new Date().toISOString().slice(0, 19).replace('T', ' ');

    const [insPag] = await conn.query(
      `INSERT INTO pagamento (valor, dtPagamento, idFormaPagamento, idHospedagem)
       VALUES (?, ?, ?, ?)`,
      [valorNum, pagDataFinal, Number(idFormaPagamento), Number(idHospedagem)]
    );

    const diarias = calcularDiarias(h.dtEntrada, h.dtSaida);
    const totalDiarias = Number((diarias * Number(h.valorDiaria || 0)).toFixed(2));
    const [somaCons] = await conn.query(
      'SELECT COALESCE(SUM(valorCobrado), 0) AS totalCons FROM consumo WHERE idHospedagem = ?',
      [Number(idHospedagem)]
    );
    const valorTotalEstadia = Number((totalDiarias + Number(somaCons[0].totalCons || 0)).toFixed(2));

    if (concluirCheckout !== false) {
      const checkoutFinal = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await conn.query(
        `UPDATE hospedagem
         SET dtCheckout = COALESCE(dtCheckout, ?), valorTotal = ?
         WHERE idHospedagem = ?`,
        [checkoutFinal, valorTotalEstadia, Number(idHospedagem)]
      );
      await conn.query(
        `UPDATE reserva SET status = 'CONCLUIDA' WHERE idReserva = ?`,
        [Number(h.idReserva)]
      );
      await conn.query(
        `UPDATE quarto SET status = 'DISPONIVEL' WHERE idQuarto = ?`,
        [Number(h.idQuarto)]
      );
    } else {
      await conn.query(
        'UPDATE hospedagem SET valorTotal = ? WHERE idHospedagem = ?',
        [valorTotalEstadia, Number(idHospedagem)]
      );
    }

    await conn.commit();
    conn.release();

    res.status(201).json({
      idPagamento: insPag.insertId,
      mensagem: concluirCheckout !== false
        ? 'Pagamento registrado e check-out / reserva concluídos com sucesso.'
        : 'Pagamento parcial registrado com sucesso.'
    });
  } catch (err) {
    await conn.rollback();
    conn.release();
    res.status(500).json({ erro: 'Erro ao registrar pagamento.', detalhe: err.message });
  }
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => console.log(`Servidor rodando em http://localhost:${PORT}`));