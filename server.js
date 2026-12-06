// Gestão de Revenda — servidor (Express + SQLite / Postgres)
// Login separado por revendedora. Cada registro pertence a um user_id e
// TODA consulta é filtrada por ele. Acessar registro de outra conta = 403.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN_TTL_DAYS = 30;
// Caminho do app no AlwaysData (plano gratuito): o site fica em
// lumikids.alwaysdata.net/gestao-revenda, não na raiz. O prefixo é
// removido aqui, então as rotas internas continuam sendo /api/... e /.
// Também funciona na raiz (localhost, Railway) sem nenhuma configuração.
const BASE_PATH = (process.env.BASE_PATH || '/gestao-revenda').replace(/\/$/, '');
app.use((req, res, next) => {
  if (BASE_PATH && req.path === BASE_PATH) return res.redirect(302, BASE_PATH + '/');
  if (BASE_PATH && req.path.startsWith(BASE_PATH + '/')) {
    req.url = req.url.slice(BASE_PATH.length) || '/';
  }
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
function todayStr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}
function statusFor(valorTotal, totalPago) {
  const v = Number(valorTotal), p = Number(totalPago || 0);
  if (p <= 0) return 'Pendente';
  if (p + 0.009 >= v) return 'Pago';
  return 'Parcial';
}
function normAtivo(v) {
  if (db.isPostgres) return v === true || v === 't' || v === 1;
  return Number(v) === 1;
}
function boolForDb(v) {
  return db.isPostgres ? !!v : (v ? 1 : 0);
}

// ---------- Auth ----------
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Entre com sua conta.' });
  const session = await db.get(
    'SELECT s.*, u.id AS user_id, u.name AS user_name, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1',
    [hashToken(token)]
  );
  if (!session) return res.status(401).json({ error: 'Sessão inválida. Entre novamente.' });
  if (new Date(session.expires_at) < new Date()) {
    await db.run('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
    return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  }
  req.user = { id: Number(session.user_id), name: session.user_name, username: session.username };
  next();
}

async function issueToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await db.run('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)', [userId, hashToken(token), expires]);
  return token;
}

function validUsername(u) { return typeof u === 'string' && /^[a-z0-9._-]{3,30}$/.test(u.trim().toLowerCase()); }

app.post('/api/auth/register', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (name.length < 2) return res.status(400).json({ error: 'Informe seu nome.' });
    if (!validUsername(username)) return res.status(400).json({ error: 'Usuário: 3 a 30 letras/números, sem espaços.' });
    if (password.length < 4) return res.status(400).json({ error: 'Senha com no mínimo 4 caracteres.' });
    const exists = await db.get('SELECT id FROM users WHERE username = $1', [username]);
    if (exists) return res.status(409).json({ error: 'Esse usuário já existe. Escolha outro.' });
    const hash = await bcrypt.hash(password, 10);
    const r = await db.run('INSERT INTO users (name, username, password_hash) VALUES ($1, $2, $3) RETURNING id', [name, username, hash]);
    const userId = r.id || (await db.get('SELECT id FROM users WHERE username = $1', [username])).id;
    const token = await issueToken(userId);
    res.status(201).json({ token, user: { id: userId, name, username } });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível criar a conta.' }); }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const user = await db.get('SELECT * FROM users WHERE username = $1', [username]);
    if (!user) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
    const token = await issueToken(user.id);
    res.json({ token, user: { id: user.id, name: user.name, username: user.username } });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível entrar.' }); }
});

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  const token = (req.headers.authorization || '').slice(7);
  await db.run('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: req.user }));
app.get('/api/health', (req, res) => res.json({ ok: true, db: db.isPostgres ? 'postgres' : 'sqlite', today: todayStr() }));

// ---------- Helpers de posse ----------
// Devolve o registro SOMENTE se pertencer ao usuário logado.
// Se existir mas for de outra conta -> 403 (nunca vaza o conteúdo).
async function owned(table, id, userId) {
  const row = await db.get(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  if (!row) return { status: 404 };
  if (Number(row.user_id) !== Number(userId)) return { status: 403 };
  return { status: 200, row };
}
async function refreshStatus(compraId, userId) {
  const compra = await db.get('SELECT valor_total FROM compras WHERE id = $1 AND user_id = $2', [compraId, userId]);
  if (!compra) return;
  const sum = await db.get('SELECT COALESCE(SUM(valor_pago),0) AS total FROM pagamentos WHERE compra_id = $1 AND user_id = $2', [compraId, userId]);
  const status = statusFor(compra.valor_total, sum.total);
  await db.run('UPDATE compras SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND user_id = $3', [status, compraId, userId]);
}
function compraView(c) {
  const totalPago = Number(c.total_pago || 0);
  const valorTotal = Number(c.valor_total);
  return {
    id: Number(c.id), cliente_id: Number(c.cliente_id), cliente_nome: c.cliente_nome || null,
    cliente_celular: c.cliente_celular || '', descricao_produtos: c.descricao_produtos,
    valor_total: valorTotal, forma_pagamento: c.forma_pagamento, qtd_parcelas: Number(c.qtd_parcelas),
    status: c.status, observacoes: c.observacoes || '', data_compra: String(c.data_compra).slice(0, 10),
    total_pago: totalPago, saldo_restante: Math.max(0, +(valorTotal - totalPago).toFixed(2)),
    valor_parcela: +(valorTotal / Math.max(1, Number(c.qtd_parcelas))).toFixed(2),
  };
}
const COMPRA_SELECT = `SELECT c.*, cl.nome AS cliente_nome, cl.celular AS cliente_celular,
  COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) AS total_pago
  FROM compras c JOIN clientes cl ON cl.id = c.cliente_id`;

// ---------- Dashboard ----------
app.get('/api/dashboard', requireAuth, async (req, res) => {
  try {
    const u = req.user.id;
    const clientes = await db.get('SELECT COUNT(*) AS n FROM clientes WHERE user_id = $1 AND ativo = $2', [u, boolForDb(true)]);
    const compras = await db.query('SELECT c.valor_total, COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) AS pago, c.data_compra FROM compras c WHERE c.user_id = $1', [u]);
    let totalVendas = 0, totalRecebido = 0, saldoAberto = 0;
    const porMes = {};
    for (const c of compras) {
      const v = Number(c.valor_total), p = Number(c.pago);
      totalVendas += v; totalRecebido += p; saldoAberto += Math.max(0, v - p);
      const mes = String(c.data_compra).slice(0, 7);
      porMes[mes] = porMes[mes] || { vendas: 0, recebido: 0 };
      porMes[mes].vendas += v; porMes[mes].recebido += p;
    }
    // Últimos 6 meses (inclui o atual), ordem cronológica
    const meses = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      meses.push({ mes: key, vendas: +(porMes[key]?.vendas || 0).toFixed(2), recebido: +(porMes[key]?.recebido || 0).toFixed(2) });
    }
    const devendo = await db.query(
      `${COMPRA_SELECT} WHERE c.user_id = $1 AND c.valor_total > COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) ORDER BY c.data_compra ASC LIMIT 10`,
      [u]
    );
    res.json({
      total_clientes: Number(clientes.n), total_vendas: +totalVendas.toFixed(2),
      total_recebido: +totalRecebido.toFixed(2), saldo_aberto: +saldoAberto.toFixed(2),
      grafico_6_meses: meses, devendo: devendo.map(compraView),
    });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível carregar o painel.' }); }
});

// ---------- Clientes ----------
app.get('/api/clientes', requireAuth, async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    let rows;
    if (search) {
      const like = `%${search}%`;
      rows = await db.query('SELECT * FROM clientes WHERE user_id = $1 AND (nome LIKE $2 OR celular LIKE $2) ORDER BY nome ASC', [req.user.id, like]);
    } else {
      rows = await db.query('SELECT * FROM clientes WHERE user_id = $1 ORDER BY nome ASC', [req.user.id]);
    }
    const out = [];
    for (const c of rows) {
      const agg = await db.get('SELECT COALESCE(SUM(c.valor_total),0) AS total, COALESCE(SUM(c.valor_total) - (SELECT COALESCE(SUM(p.valor_pago),0) FROM pagamentos p JOIN compras cc ON cc.id = p.compra_id WHERE cc.cliente_id = $2),0) AS aberto FROM compras c WHERE c.cliente_id = $1', [c.id, c.id]);
      // Saldo em aberto correto: soma dos saldos de cada compra
      const compras = await db.query('SELECT c.valor_total, COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) AS pago FROM compras c WHERE c.cliente_id = $1 AND c.user_id = $2', [c.id, req.user.id]);
      const aberto = compras.reduce((s, x) => s + Math.max(0, Number(x.valor_total) - Number(x.pago)), 0);
      out.push({ id: Number(c.id), nome: c.nome, celular: c.celular, observacoes: c.observacoes || '', ativo: normAtivo(c.ativo), total_compras: +Number(agg.total).toFixed(2), saldo_aberto: +aberto.toFixed(2), total_vendas: compras.length });
    }
    res.json(out);
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível listar os clientes.' }); }
});

app.post('/api/clientes', requireAuth, async (req, res) => {
  try {
    const nome = String(req.body.nome || '').trim();
    const celular = String(req.body.celular || '').trim();
    const observacoes = String(req.body.observacoes || '').trim();
    if (nome.length < 2) return res.status(400).json({ error: 'Informe o nome da cliente.' });
    const r = await db.run('INSERT INTO clientes (user_id, nome, celular, observacoes, ativo) VALUES ($1,$2,$3,$4,$5) RETURNING id', [req.user.id, nome, celular, observacoes, boolForDb(true)]);
    const id = r.id || (await db.get('SELECT id FROM clientes WHERE user_id = $1 AND nome = $2 ORDER BY id DESC LIMIT 1', [req.user.id, nome])).id;
    res.status(201).json({ id: Number(id), nome, celular, observacoes, ativo: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível cadastrar a cliente.' }); }
});

app.get('/api/clientes/:id', requireAuth, async (req, res) => {
  const r = await owned('clientes', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa cliente pertence a outra conta.' : 'Cliente não encontrada.' });
  const c = r.row;
  const compras = await db.query(`${COMPRA_SELECT} WHERE c.user_id = $1 AND c.cliente_id = $2 ORDER BY c.data_compra DESC`, [req.user.id, c.id]);
  res.json({ id: Number(c.id), nome: c.nome, celular: c.celular, observacoes: c.observacoes || '', ativo: normAtivo(c.ativo), compras: compras.map(compraView) });
});

app.put('/api/clientes/:id', requireAuth, async (req, res) => {
  const r = await owned('clientes', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa cliente pertence a outra conta.' : 'Cliente não encontrada.' });
  const c = r.row;
  const nome = String(req.body.nome ?? c.nome).trim();
  const celular = String(req.body.celular ?? c.celular).trim();
  const observacoes = String(req.body.observacoes ?? c.observacoes).trim();
  const ativo = req.body.ativo === undefined ? normAtivo(c.ativo) : !!req.body.ativo;
  if (nome.length < 2) return res.status(400).json({ error: 'Informe o nome da cliente.' });
  await db.run('UPDATE clientes SET nome=$1, celular=$2, observacoes=$3, ativo=$4, updated_at=CURRENT_TIMESTAMP WHERE id=$5 AND user_id=$6', [nome, celular, observacoes, boolForDb(ativo), c.id, req.user.id]);
  res.json({ id: Number(c.id), nome, celular, observacoes, ativo });
});

app.delete('/api/clientes/:id', requireAuth, async (req, res) => {
  const r = await owned('clientes', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa cliente pertence a outra conta.' : 'Cliente não encontrada.' });
  await db.run('DELETE FROM clientes WHERE id = $1 AND user_id = $2', [r.row.id, req.user.id]);
  res.json({ ok: true });
});

// ---------- Compras ----------
app.get('/api/compras', requireAuth, async (req, res) => {
  try {
    const status = String(req.query.status || '');
    let sql = `${COMPRA_SELECT} WHERE c.user_id = $1`;
    const params = [req.user.id];
    if (req.query.cliente_id) { sql += ' AND c.cliente_id = $2'; params.push(Number(req.query.cliente_id)); }
    if (status) { sql += ` AND c.status = $${params.length + 1}`; params.push(status); }
    sql += ' ORDER BY c.data_compra DESC, c.id DESC';
    const rows = await db.query(sql, params);
    res.json(rows.map(compraView));
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível listar as vendas.' }); }
});

app.post('/api/compras', requireAuth, async (req, res) => {
  try {
    const clienteId = Number(req.body.cliente_id);
    const cliente = await owned('clientes', clienteId, req.user.id);
    if (cliente.status !== 200) return res.status(cliente.status).json({ error: cliente.status === 403 ? 'Essa cliente pertence a outra conta.' : 'Cliente não encontrada.' });
    const descricao = String(req.body.descricao_produtos || '').trim();
    const valor = Number(req.body.valor_total);
    const forma = String(req.body.forma_pagamento || 'crediario');
    const parcelas = Math.max(1, Math.min(24, Number(req.body.qtd_parcelas || 1)));
    const data = String(req.body.data_compra || todayStr()).slice(0, 10);
    const obs = String(req.body.observacoes || '').trim();
    if (!descricao) return res.status(400).json({ error: 'Descreva os produtos.' });
    if (!valor || valor <= 0) return res.status(400).json({ error: 'Informe um valor maior que zero.' });
    if (!['pix', 'dinheiro', 'cartao', 'crediario'].includes(forma)) return res.status(400).json({ error: 'Forma de pagamento inválida.' });
    const r = await db.run(
      'INSERT INTO compras (user_id, cliente_id, descricao_produtos, valor_total, forma_pagamento, qtd_parcelas, status, observacoes, data_compra) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
      [req.user.id, clienteId, descricao, valor, forma, parcelas, 'Pendente', obs, data]
    );
    const id = r.id || (await db.get('SELECT id FROM compras WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [req.user.id])).id;
    const row = await db.get(`${COMPRA_SELECT} WHERE c.id = $1 AND c.user_id = $2`, [id, req.user.id]);
    res.status(201).json(compraView(row));
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível lançar a venda.' }); }
});

app.get('/api/compras/:id', requireAuth, async (req, res) => {
  const r = await owned('compras', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa venda pertence a outra conta.' : 'Venda não encontrada.' });
  const row = await db.get(`${COMPRA_SELECT} WHERE c.id = $1 AND c.user_id = $2`, [r.row.id, req.user.id]);
  const pagamentos = await db.query('SELECT * FROM pagamentos WHERE compra_id = $1 AND user_id = $2 ORDER BY data_pagamento ASC', [r.row.id, req.user.id]);
  res.json({ ...compraView(row), pagamentos: pagamentos.map(p => ({ id: Number(p.id), valor_pago: Number(p.valor_pago), metodo_pagamento: p.metodo_pagamento, data_pagamento: String(p.data_pagamento).slice(0, 10), observacoes: p.observacoes || '' })) });
});

app.put('/api/compras/:id', requireAuth, async (req, res) => {
  const r = await owned('compras', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa venda pertence a outra conta.' : 'Venda não encontrada.' });
  const c = r.row;
  const descricao = String(req.body.descricao_produtos ?? c.descricao_produtos).trim();
  const valor = Number(req.body.valor_total ?? c.valor_total);
  const forma = String(req.body.forma_pagamento ?? c.forma_pagamento);
  const parcelas = Math.max(1, Math.min(24, Number(req.body.qtd_parcelas ?? c.qtd_parcelas)));
  const data = String(req.body.data_compra ?? c.data_compra).slice(0, 10);
  const obs = String(req.body.observacoes ?? c.observacoes).trim();
  if (!descricao || !valor || valor <= 0) return res.status(400).json({ error: 'Confira a descrição e o valor.' });
  await db.run('UPDATE compras SET descricao_produtos=$1, valor_total=$2, forma_pagamento=$3, qtd_parcelas=$4, observacoes=$5, data_compra=$6, updated_at=CURRENT_TIMESTAMP WHERE id=$7 AND user_id=$8', [descricao, valor, forma, parcelas, obs, data, c.id, req.user.id]);
  await refreshStatus(c.id, req.user.id);
  const row = await db.get(`${COMPRA_SELECT} WHERE c.id = $1 AND c.user_id = $2`, [c.id, req.user.id]);
  res.json(compraView(row));
});

app.delete('/api/compras/:id', requireAuth, async (req, res) => {
  const r = await owned('compras', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa venda pertence a outra conta.' : 'Venda não encontrada.' });
  await db.run('DELETE FROM compras WHERE id = $1 AND user_id = $2', [r.row.id, req.user.id]);
  res.json({ ok: true });
});

// ---------- Pagamentos ----------
app.post('/api/compras/:id/pagamentos', requireAuth, async (req, res) => {
  try {
    const r = await owned('compras', req.params.id, req.user.id);
    if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Essa venda pertence a outra conta.' : 'Venda não encontrada.' });
    const valor = Number(req.body.valor_pago);
    const metodo = String(req.body.metodo_pagamento || 'pix');
    const data = String(req.body.data_pagamento || todayStr()).slice(0, 10);
    const obs = String(req.body.observacoes || '').trim();
    if (!valor || valor <= 0) return res.status(400).json({ error: 'Informe um valor maior que zero.' });
    if (!['pix', 'dinheiro', 'cartao', 'crediario'].includes(metodo)) return res.status(400).json({ error: 'Método inválido.' });
    const ins = await db.run('INSERT INTO pagamentos (user_id, compra_id, valor_pago, metodo_pagamento, data_pagamento, observacoes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [req.user.id, r.row.id, valor, metodo, data, obs]);
    await refreshStatus(r.row.id, req.user.id);
    const id = ins.id || (await db.get('SELECT id FROM pagamentos WHERE compra_id=$1 ORDER BY id DESC LIMIT 1', [r.row.id])).id;
    res.status(201).json({ id: Number(id), valor_pago: valor, metodo_pagamento: metodo, data_pagamento: data, observacoes: obs });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível registrar o pagamento.' }); }
});

app.delete('/api/pagamentos/:id', requireAuth, async (req, res) => {
  const r = await owned('pagamentos', req.params.id, req.user.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.status === 403 ? 'Esse pagamento pertence a outra conta.' : 'Pagamento não encontrado.' });
  const compraId = r.row.compra_id;
  await db.run('DELETE FROM pagamentos WHERE id = $1 AND user_id = $2', [r.row.id, req.user.id]);
  await refreshStatus(compraId, req.user.id);
  res.json({ ok: true });
});

// ---------- Cobranças e relatórios ----------
app.get('/api/cobrancas', requireAuth, async (req, res) => {
  try {
    const rows = await db.query(
      `${COMPRA_SELECT} WHERE c.user_id = $1 AND c.valor_total > COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) ORDER BY c.data_compra ASC, c.id ASC`,
      [req.user.id]
    );
    res.json(rows.map(compraView));
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível listar as cobranças.' }); }
});

app.get('/api/relatorios', requireAuth, async (req, res) => {
  try {
    const periodo = String(req.query.periodo || 'tudo');
    const hoje = todayStr();
    let from = null, to = hoje;
    if (periodo === 'hoje') from = hoje;
    else if (periodo === 'semana') { const d = new Date(); d.setDate(d.getDate() - 6); from = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); }
    else if (periodo === 'mes') from = hoje.slice(0, 8) + '01';
    if (req.query.from) from = String(req.query.from).slice(0, 10);
    if (req.query.to) to = String(req.query.to).slice(0, 10);
    let sql = `${COMPRA_SELECT} WHERE c.user_id = $1`;
    const params = [req.user.id];
    if (from) { sql += ` AND c.data_compra >= $${params.length + 1}`; params.push(from); }
    if (to) { sql += ` AND c.data_compra <= $${params.length + 1}`; params.push(to); }
    sql += ' ORDER BY c.data_compra DESC';
    const rows = await db.query(sql, params);
    const vendas = rows.map(compraView);
    const totalVendas = vendas.reduce((s, v) => s + v.valor_total, 0);
    const totalRecebido = vendas.reduce((s, v) => s + v.total_pago, 0);
    const inadimplentes = vendas.filter(v => v.saldo_restante > 0);
    res.json({ periodo, from: from || null, to, total_vendas: +totalVendas.toFixed(2), total_recebido: +totalRecebido.toFixed(2), saldo_aberto: +(totalVendas - totalRecebido).toFixed(2), quantidade: vendas.length, inadimplentes, vendas });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível gerar o relatório.' }); }
});

// SPA fallback (depois das rotas /api)
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Rota não encontrada.' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function start() {
  await db.init();
  // AlwaysData: o proxy fala com o app pelo endereço IPv6 em HOST
  // (ex.: fd00::7:bdc6) na porta PORT. Escutar só em 0.0.0.0 (IPv4)
  // faz o proxy falhar com "Connection to upstream failed".
  // '::' aceita IPv4 e IPv6; se HOST estiver definido, usa ele.
  const HOST = process.env.HOST || process.env.IP || '::';
  app.listen(PORT, HOST, () => {
    console.log(`[server] Gestão de Revenda no ar em http://[${HOST}]:${PORT} (banco: ${db.isPostgres ? 'postgres' : 'sqlite'})`);
  });
}
if (require.main === module) start();
module.exports = app;
