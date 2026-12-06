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
      AND status = 'ATIVA'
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

// Página inicial (Home com informações do hotel e login)
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Autenticação por perfil e CPF (11 dígitos)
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
    return res.json({
      usuario: {
        perfil: 'funcionario',
        id: f.idFuncionario,
        nome: f.nome,
        cargo: f.cargo,
        cpf: f.cpf
      },
      redirecionar: '/admin.html'
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro interno ao autenticar.', detalhe: err.message });
  }
});

// Primeiro acesso / cadastro rápido de hóspede para fazer a primeira reserva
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

// Listar todos os funcionários (painel do gerente)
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

// Cadastrar novo funcionário (acesso interno do painel admin / gerente)
app.post('/api/funcionarios', async (req, res) => {
  try {
    const { nome, cpf, cargo, dtAdmissao, salario } = req.body;
    const nomeLimpo = String(nome || '').trim();
    const cpfLimpo = String(cpf || '').replace(/\D/g, '');
    const cargoLimpo = String(cargo || '').trim();

    if (!nomeLimpo || cpfLimpo.length !== 11 || !cargoLimpo) {
      return res.status(400).json({ erro: 'Informe nome completo, CPF válido (11 dígitos) e cargo do funcionário.' });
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

    const salarioFinal = salario !== undefined && salario !== null && salario !== ''
      ? Number(salario)
      : 0;

    const [result] = await pool.query(
      `INSERT INTO funcionario (nome, cpf, cargo, dtAdmissao, salario)
       VALUES (?, ?, ?, ?, ?)`,
      [nomeLimpo, cpfLimpo, cargoLimpo, admissaoFinal, salarioFinal]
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

// Atualizar dados de um funcionário (painel do gerente)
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

    const salarioFinal = salario !== undefined && salario !== null && salario !== ''
      ? Number(salario)
      : 0;

    const [result] = await pool.query(
      `UPDATE funcionario
       SET nome = ?, cpf = ?, cargo = ?, dtAdmissao = ?, salario = ?
       WHERE idFuncionario = ?`,
      [nomeLimpo, cpfLimpo, cargoLimpo, admissaoFinal, salarioFinal, Number(id)]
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

// Excluir funcionário (painel do gerente)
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
        ? 'Não é possível excluir: existem reservas ou registros vinculados a este funcionário.'
        : (err.sqlMessage || err.message)
    });
  }
});

// Dados institucionais e opções de formulário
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

    res.json({ hospedes, quartos, funcionarios, servicos });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao carregar dados do hotel.', detalhe: err.message });
  }
});

// Consultar reservas (geral ou filtrada)
app.get('/api/reservas', async (req, res) => {
  try {
    const { idHospede, status, busca } = req.query;
    let sql = `
      SELECT r.idReserva, r.dtEntrada, r.dtReserva, r.dtSaida, r.numHospedes, r.status,
             r.idHospede, h.nome AS hospedeNome, h.cpf AS hospedeCpf,
             r.idQuarto, q.numero AS quartoNumero, q.andar,
             t.nome AS tipoQuarto, t.capacidade, t.valorDiaria,
             r.idFuncionario, f.nome AS funcionarioNome
      FROM reserva r
      INNER JOIN hospede h ON h.idHospede = r.idHospede
      INNER JOIN quarto q ON q.idQuarto = r.idQuarto
      INNER JOIN tipoQuarto t ON t.idTipoQuarto = q.idTipoQuarto
      INNER JOIN funcionario f ON f.idFuncionario = r.idFuncionario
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

// Criar reserva (hóspede existente ou novo + funcionário/admin)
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
    if (statusFinal === 'ATIVA') {
      const conflito = await existeConflitoReserva(idQuarto, dtEntrada, dtSaida);
      if (conflito) {
        return res.status(409).json({
          erro: 'Já existe uma reserva ATIVA para este quarto no período informado.'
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

// Editar ou reagendar reserva (usado tanto na edição do hóspede quanto no reagendamento do admin)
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

    if (statusFinal === 'ATIVA') {
      const conflito = await existeConflitoReserva(quartoFinal, entradaFinal, saidaFinal, Number(id));
      if (conflito) {
        return res.status(409).json({
          erro: 'Já existe uma reserva ATIVA para este quarto no período informado.'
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

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => console.log(`Servidor rodando em http://localhost:${PORT}`));