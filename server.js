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
        return res.status(401).json({ erro: 'Cliente não encontrado com este CPF.' });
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

// Criar reserva (hóspede ou funcionário/admin)
app.post('/api/reservas', async (req, res) => {
  try {
    let { idHospede, idQuarto, idFuncionario, dtEntrada, dtSaida, numHospedes, status } = req.body;

    if (!idHospede || !idQuarto || !dtEntrada || !dtSaida || !numHospedes) {
      return res.status(400).json({ erro: 'Preencha todos os campos obrigatórios da reserva.' });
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
        status || 'ATIVA',
        Number(idHospede),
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
        idQuarto ? Number(idQuarto) : null,
        idFuncionario ? Number(idFuncionario) : null,
        dtEntrada,
        dtSaida,
        numHospedes ? Number(numHospedes) : null,
        status || null,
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