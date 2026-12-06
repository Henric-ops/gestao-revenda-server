// Gestão de Revenda — servidor (Express + SQLite / Postgres)
// Login separado por revendedora. Cada registro pertence a um user_id e
// TODA consulta é filtrada por ele. Acessar registro de outra conta = 403.
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const db = require("./db");

const app = express();
app.set("trust proxy", 1);
// Erros em rotas async viram resposta JSON (no Express 4 a requisição ficaria pendurada).
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
for (const m of ["get", "post", "put", "delete"]) {
  const orig = app[m].bind(app);
  app[m] = (p, ...hs) =>
    hs.length
      ? orig(
          p,
          ...hs.map((h) =>
            typeof h === "function" && h.constructor.name === "AsyncFunction"
              ? wrap(h)
              : h,
          ),
        )
      : orig(p);
}
process.on("unhandledRejection", (e) =>
  console.error("[unhandledRejection]", e),
);
const PORT = process.env.PORT || 3000;
const TOKEN_TTL_DAYS = 30;
// Caminho do app no AlwaysData (plano gratuito): o site fica em
// lumikids.alwaysdata.net/gestao-revenda, não na raiz. O prefixo é
// removido aqui, então as rotas internas continuam sendo /api/... e /.
// Também funciona na raiz (localhost, Railway) sem nenhuma configuração.
const BASE_PATH = (process.env.BASE_PATH || "/gestao-revenda").replace(
  /\/$/,
  "",
);
app.use((req, res, next) => {
  if (BASE_PATH && req.path === BASE_PATH)
    return res.redirect(302, BASE_PATH + "/");
  if (BASE_PATH && req.path.startsWith(BASE_PATH + "/")) {
    req.url = req.url.slice(BASE_PATH.length) || "/";
  }
  next();
});

app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
  });
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public")));

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function todayStr() {
  return new Date().toLocaleDateString("en-CA", {
    timeZone: "America/Sao_Paulo",
  });
}
function statusFor(valorTotal, totalPago) {
  const v = Number(valorTotal),
    p = Number(totalPago || 0);
  if (p <= 0) return "Pendente";
  if (p + 0.009 >= v) return "Pago";
  return "Parcial";
}
function normAtivo(v) {
  if (db.isPostgres) return v === true || v === "t" || v === 1;
  return Number(v) === 1;
}
function parseId(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
const money = (v) => Math.round(Number(v) * 100) / 100;
const FORMAS = ["pix", "dinheiro", "cartao", "crediario"];
const brl = (n) => "R$ " + Number(n).toFixed(2).replace(".", ",");
function isUnique(e) {
  return e && (e.code === "23505" || /UNIQUE/i.test(e.message || ""));
}
// Limite de tentativas de login (por IP + usuário): 8 erros = 15 min de pausa.
const fails = new Map();
const JANELA = 15 * 60 * 1000;
const throttled = (k) => {
  const f = fails.get(k);
  return !!f && f.n >= 8 && Date.now() - f.t < JANELA;
};
const noteFail = (k) => {
  const f = fails.get(k);
  if (!f || Date.now() - f.t >= JANELA) fails.set(k, { n: 1, t: Date.now() });
  else f.n++;
};
setInterval(
  () => {
    for (const [k, f] of fails) if (Date.now() - f.t >= JANELA) fails.delete(k);
  },
  60 * 60 * 1000,
).unref();
const DUMMY_HASH = bcrypt.hashSync("sem-usuario", 10);
function boolForDb(v) {
  return db.isPostgres ? !!v : v ? 1 : 0;
}

// ---------- Auth ----------
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Entre com sua conta." });
  const session = await db.get(
    "SELECT s.*, u.id AS user_id, u.name AS user_name, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1",
    [hashToken(token)],
  );
  if (!session)
    return res.status(401).json({ error: "Sessão inválida. Entre novamente." });
  if (new Date(session.expires_at) < new Date()) {
    await db.run("DELETE FROM sessions WHERE token_hash = $1", [
      hashToken(token),
    ]);
    return res.status(401).json({ error: "Sessão expirada. Entre novamente." });
  }
  req.user = {
    id: Number(session.user_id),
    name: session.user_name,
    username: session.username,
  };
  next();
}

async function issueToken(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  await db.run("DELETE FROM sessions WHERE expires_at < $1", [
    new Date().toISOString(),
  ]);
  const expires = new Date(
    Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  await db.run(
    "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
    [userId, hashToken(token), expires],
  );
  return token;
}

function validUsername(u) {
  return (
    typeof u === "string" && /^[a-z0-9._-]{3,30}$/.test(u.trim().toLowerCase())
  );
}

app.post("/api/auth/register", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const username = String(req.body.username || "")
      .trim()
      .toLowerCase();
    const password = String(req.body.password || "");
    if (name.length < 2 || name.length > 80)
      return res
        .status(400)
        .json({ error: "Informe seu nome (até 80 letras)." });
    if (!validUsername(username))
      return res
        .status(400)
        .json({ error: "Usuário: 3 a 30 letras/números, sem espaços." });
    if (password.length < 6)
      return res
        .status(400)
        .json({ error: "Senha com no mínimo 6 caracteres." });
    const exists = await db.get("SELECT id FROM users WHERE username = $1", [
      username,
    ]);
    if (exists)
      return res
        .status(409)
        .json({ error: "Esse usuário já existe. Escolha outro." });
    const hash = await bcrypt.hash(password, 10);
    const r = await db.run(
      "INSERT INTO users (name, username, password_hash) VALUES ($1, $2, $3) RETURNING id",
      [name, username, hash],
    );
    const userId =
      r.id ||
      (await db.get("SELECT id FROM users WHERE username = $1", [username])).id;
    const token = await issueToken(userId);
    res.status(201).json({ token, user: { id: userId, name, username } });
  } catch (e) {
    if (isUnique(e))
      return res
        .status(409)
        .json({ error: "Esse usuário já existe. Escolha outro." });
    console.error(e);
    res.status(500).json({ error: "Não foi possível criar a conta." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const username = String(req.body.username || "")
      .trim()
      .toLowerCase();
    const password = String(req.body.password || "");
    const key = req.ip + "|" + username;
    if (throttled(key))
      return res.status(429).json({
        error: "Muitas tentativas erradas. Aguarde 15 minutos e tente de novo.",
      });
    const user = await db.get("SELECT * FROM users WHERE username = $1", [
      username,
    ]);
    const ok = await bcrypt.compare(
      password,
      user ? user.password_hash : DUMMY_HASH,
    );
    if (!user || !ok) {
      noteFail(key);
      return res.status(401).json({ error: "Usuário ou senha incorretos." });
    }
    fails.delete(key);
    const token = await issueToken(user.id);
    res.json({
      token,
      user: { id: user.id, name: user.name, username: user.username },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível entrar." });
  }
});

app.post("/api/auth/logout", requireAuth, async (req, res) => {
  const token = (req.headers.authorization || "").slice(7);
  await db.run("DELETE FROM sessions WHERE token_hash = $1", [
    hashToken(token),
  ]);
  res.json({ ok: true });
});

app.post("/api/auth/password", requireAuth, async (req, res) => {
  const atual = String(req.body.atual || ""),
    nova = String(req.body.nova || "");
  if (nova.length < 6)
    return res
      .status(400)
      .json({ error: "A nova senha precisa ter 6 ou mais caracteres." });
  const u = await db.get("SELECT password_hash FROM users WHERE id = $1", [
    req.user.id,
  ]);
  if (!(await bcrypt.compare(atual, u.password_hash)))
    return res.status(400).json({ error: "A senha atual está incorreta." });
  await db.run("UPDATE users SET password_hash = $1 WHERE id = $2", [
    await bcrypt.hash(nova, 10),
    req.user.id,
  ]);
  await db.run("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [
    req.user.id,
    hashToken((req.headers.authorization || "").slice(7)),
  ]);
  res.json({ ok: true });
});

app.get("/api/exportar", requireAuth, async (req, res) => {
  const rows = (
    await db.query(
      `${COMPRA_SELECT} WHERE c.user_id = $1 ORDER BY c.data_compra DESC, c.id DESC`,
      [req.user.id],
    )
  ).map(compraView);
  const q = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const num = (n) => Number(n).toFixed(2).replace(".", ",");
  const head = [
    "Data",
    "Cliente",
    "Celular",
    "Produtos",
    "Forma",
    "Parcelas",
    "Total",
    "Pago",
    "Falta",
    "Situação",
    "Próx. vencimento",
  ];
  const lines = rows.map((v) =>
    [
      v.data_compra,
      v.cliente_nome,
      v.cliente_celular,
      v.descricao_produtos,
      v.forma_pagamento,
      v.qtd_parcelas,
      num(v.valor_total),
      num(v.total_pago),
      num(v.saldo_restante),
      v.status,
      v.proximo_vencimento || "",
    ]
      .map(q)
      .join(";"),
  );
  res.set({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="cosmetiq-vendas.csv"',
  });
  res.send("\ufeff" + [head.map(q).join(";"), ...lines].join("\r\n"));
});

app.get("/api/auth/me", requireAuth, (req, res) =>
  res.json({ user: req.user }),
);
app.get("/api/health", (req, res) =>
  res.json({
    ok: true,
    db: db.isPostgres ? "postgres" : "sqlite",
    today: todayStr(),
  }),
);

// ---------- Helpers de posse ----------
// Devolve o registro SOMENTE se pertencer ao usuário logado.
// Se existir mas for de outra conta -> 403 (nunca vaza o conteúdo).
async function owned(table, id, userId) {
  const n = parseId(id);
  if (!n) return { status: 404 };
  const row = await db.get(`SELECT * FROM ${table} WHERE id = $1`, [n]);
  if (!row) return { status: 404 };
  if (Number(row.user_id) !== Number(userId)) return { status: 403 };
  return { status: 200, row };
}
async function refreshStatus(compraId, userId) {
  const compra = await db.get(
    "SELECT valor_total FROM compras WHERE id = $1 AND user_id = $2",
    [compraId, userId],
  );
  if (!compra) return;
  const sum = await db.get(
    "SELECT COALESCE(SUM(valor_pago),0) AS total FROM pagamentos WHERE compra_id = $1 AND user_id = $2",
    [compraId, userId],
  );
  const status = statusFor(compra.valor_total, sum.total);
  await db.run(
    "UPDATE compras SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND user_id = $3",
    [status, compraId, userId],
  );
}
function addMonths(s, i) {
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + i, 1));
  const last = new Date(
    Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0),
  ).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}
const byVenc = (a, b) =>
  String(a.proximo_vencimento || "").localeCompare(
    String(b.proximo_vencimento || ""),
  );
// Vencimento da próxima parcela em aberto: parcela i vence i meses depois da data da venda.
function compraView(c) {
  const v = compraView0(c);
  v.proximo_vencimento = null;
  v.situacao = "paga";
  if (v.saldo_restante > 0.009) {
    const n = Math.max(1, v.qtd_parcelas);
    const idx = Math.min(
      n - 1,
      Math.floor((v.total_pago + 0.009) / (v.valor_total / n)),
    );
    const venc = addMonths(v.data_compra, idx),
      h = todayStr();
    v.proximo_vencimento = venc;
    v.situacao = venc < h ? "atrasada" : venc === h ? "hoje" : "a_vencer";
  }
  return v;
}
function compraView0(c) {
  const totalPago = Number(c.total_pago || 0);
  const valorTotal = Number(c.valor_total);
  return {
    id: Number(c.id),
    cliente_id: Number(c.cliente_id),
    cliente_nome: c.cliente_nome || null,
    cliente_celular: c.cliente_celular || "",
    descricao_produtos: c.descricao_produtos,
    valor_total: valorTotal,
    forma_pagamento: c.forma_pagamento,
    qtd_parcelas: Number(c.qtd_parcelas),
    status: c.status,
    observacoes: c.observacoes || "",
    data_compra: String(c.data_compra).slice(0, 10),
    total_pago: totalPago,
    saldo_restante: Math.max(0, +(valorTotal - totalPago).toFixed(2)),
    valor_parcela: +(valorTotal / Math.max(1, Number(c.qtd_parcelas))).toFixed(
      2,
    ),
  };
}
const COMPRA_SELECT = `SELECT c.*, cl.nome AS cliente_nome, cl.celular AS cliente_celular,
  COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) AS total_pago
  FROM compras c JOIN clientes cl ON cl.id = c.cliente_id`;

// ---------- Dashboard ----------
app.get("/api/dashboard", requireAuth, async (req, res) => {
  try {
    const u = req.user.id;
    const clientes = await db.get(
      "SELECT COUNT(*) AS n FROM clientes WHERE user_id = $1 AND ativo = $2",
      [u, boolForDb(true)],
    );
    const compras = await db.query(
      "SELECT c.valor_total, COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) AS pago, c.data_compra FROM compras c WHERE c.user_id = $1",
      [u],
    );
    let totalVendas = 0,
      totalRecebido = 0,
      saldoAberto = 0;
    const porMes = {};
    for (const c of compras) {
      const v = Number(c.valor_total),
        p = Number(c.pago);
      totalVendas += v;
      totalRecebido += p;
      saldoAberto += Math.max(0, v - p);
      const mes = String(c.data_compra).slice(0, 7);
      porMes[mes] = porMes[mes] || { vendas: 0, recebido: 0 };
      porMes[mes].vendas += v;
      porMes[mes].recebido += p;
    }
    // Últimos 6 meses (inclui o atual), ordem cronológica
    const meses = [];
    const [ay, am] = todayStr().split("-").map(Number);
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(ay, am - 1 - i, 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      meses.push({
        mes: key,
        vendas: +(porMes[key]?.vendas || 0).toFixed(2),
        recebido: +(porMes[key]?.recebido || 0).toFixed(2),
      });
    }
    const devendo = await db.query(
      `${COMPRA_SELECT} WHERE c.user_id = $1 AND c.valor_total - COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) > 0.009 ORDER BY c.data_compra ASC`,
      [u],
    );
    res.json({
      total_clientes: Number(clientes.n),
      total_vendas: +totalVendas.toFixed(2),
      total_recebido: +totalRecebido.toFixed(2),
      saldo_aberto: +saldoAberto.toFixed(2),
      grafico_6_meses: meses,
      devendo: devendo.map(compraView).sort(byVenc).slice(0, 10),
      atrasadas: devendo.filter((x) => compraView(x).situacao === "atrasada")
        .length,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível carregar o painel." });
  }
});

// ---------- Clientes ----------
app.get("/api/clientes", requireAuth, async (req, res) => {
  const search = String(req.query.search || "")
    .trim()
    .slice(0, 60);
  const rows = search
    ? await db.query(
        "SELECT * FROM clientes WHERE user_id = $1 AND (LOWER(nome) LIKE LOWER($2) OR celular LIKE $2) ORDER BY LOWER(nome) ASC",
        [req.user.id, `%${search}%`],
      )
    : await db.query(
        "SELECT * FROM clientes WHERE user_id = $1 ORDER BY LOWER(nome) ASC",
        [req.user.id],
      );
  const compras = await db.query(
    "SELECT c.cliente_id, c.valor_total, COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) AS pago FROM compras c WHERE c.user_id = $1",
    [req.user.id],
  );
  const agg = new Map();
  for (const x of compras) {
    const a = agg.get(Number(x.cliente_id)) || { total: 0, aberto: 0, n: 0 };
    a.total += Number(x.valor_total);
    a.aberto += Math.max(0, Number(x.valor_total) - Number(x.pago));
    a.n++;
    agg.set(Number(x.cliente_id), a);
  }
  res.json(
    rows.map((c) => {
      const a = agg.get(Number(c.id)) || { total: 0, aberto: 0, n: 0 };
      return {
        id: Number(c.id),
        nome: c.nome,
        celular: c.celular,
        observacoes: c.observacoes || "",
        ativo: normAtivo(c.ativo),
        total_compras: +a.total.toFixed(2),
        saldo_aberto: +a.aberto.toFixed(2),
        total_vendas: a.n,
      };
    }),
  );
});

app.post("/api/clientes", requireAuth, async (req, res) => {
  try {
    const nome = String(req.body.nome || "").trim();
    const celular = String(req.body.celular || "").trim();
    const observacoes = String(req.body.observacoes || "").trim();
    if (nome.length < 2 || nome.length > 80)
      return res
        .status(400)
        .json({ error: "Informe o nome da cliente (até 80 letras)." });
    const r = await db.run(
      "INSERT INTO clientes (user_id, nome, celular, observacoes, ativo) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [req.user.id, nome, celular, observacoes, boolForDb(true)],
    );
    const id =
      r.id ||
      (
        await db.get(
          "SELECT id FROM clientes WHERE user_id = $1 AND nome = $2 ORDER BY id DESC LIMIT 1",
          [req.user.id, nome],
        )
      ).id;
    res
      .status(201)
      .json({ id: Number(id), nome, celular, observacoes, ativo: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível cadastrar a cliente." });
  }
});

app.get("/api/clientes/:id", requireAuth, async (req, res) => {
  const r = await owned("clientes", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Essa cliente pertence a outra conta."
          : "Cliente não encontrada.",
    });
  const c = r.row;
  const compras = await db.query(
    `${COMPRA_SELECT} WHERE c.user_id = $1 AND c.cliente_id = $2 ORDER BY c.data_compra DESC`,
    [req.user.id, c.id],
  );
  res.json({
    id: Number(c.id),
    nome: c.nome,
    celular: c.celular,
    observacoes: c.observacoes || "",
    ativo: normAtivo(c.ativo),
    compras: compras.map(compraView),
  });
});

app.put("/api/clientes/:id", requireAuth, async (req, res) => {
  const r = await owned("clientes", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Essa cliente pertence a outra conta."
          : "Cliente não encontrada.",
    });
  const c = r.row;
  const nome = String(req.body.nome ?? c.nome).trim();
  const celular = String(req.body.celular ?? c.celular).trim();
  const observacoes = String(req.body.observacoes ?? c.observacoes).trim();
  const ativo =
    req.body.ativo === undefined ? normAtivo(c.ativo) : !!req.body.ativo;
  if (nome.length < 2 || nome.length > 80)
    return res
      .status(400)
      .json({ error: "Informe o nome da cliente (até 80 letras)." });
  await db.run(
    "UPDATE clientes SET nome=$1, celular=$2, observacoes=$3, ativo=$4, updated_at=CURRENT_TIMESTAMP WHERE id=$5 AND user_id=$6",
    [nome, celular, observacoes, boolForDb(ativo), c.id, req.user.id],
  );
  res.json({ id: Number(c.id), nome, celular, observacoes, ativo });
});

app.delete("/api/clientes/:id", requireAuth, async (req, res) => {
  const r = await owned("clientes", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Essa cliente pertence a outra conta."
          : "Cliente não encontrada.",
    });
  const tem = await db.get(
    "SELECT COUNT(*) AS n FROM compras WHERE cliente_id = $1 AND user_id = $2",
    [r.row.id, req.user.id],
  );
  if (Number(tem.n) > 0)
    return res.status(409).json({
      error:
        "Essa cliente tem vendas. Marque como inativa em vez de apagar, para não perder o histórico.",
    });
  await db.run("DELETE FROM clientes WHERE id = $1 AND user_id = $2", [
    r.row.id,
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------- Compras ----------
app.get("/api/compras", requireAuth, async (req, res) => {
  try {
    const status = String(req.query.status || "");
    let sql = `${COMPRA_SELECT} WHERE c.user_id = $1`;
    const params = [req.user.id];
    if (req.query.cliente_id) {
      const cid = parseId(req.query.cliente_id);
      if (!cid) return res.json([]);
      sql += " AND c.cliente_id = $2";
      params.push(cid);
    }
    if (status) {
      sql += ` AND c.status = $${params.length + 1}`;
      params.push(status);
    }
    sql += " ORDER BY c.data_compra DESC, c.id DESC";
    const rows = await db.query(sql, params);
    res.json(rows.map(compraView));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível listar as vendas." });
  }
});

app.post("/api/compras", requireAuth, async (req, res) => {
  try {
    const clienteId = Number(req.body.cliente_id);
    const cliente = await owned("clientes", clienteId, req.user.id);
    if (cliente.status !== 200)
      return res.status(cliente.status).json({
        error:
          cliente.status === 403
            ? "Essa cliente pertence a outra conta."
            : "Cliente não encontrada.",
      });
    if (!normAtivo(cliente.row.ativo))
      return res.status(400).json({
        error: "Essa cliente está inativa. Reative para lançar vendas.",
      });
    const descricao = String(req.body.descricao_produtos || "").trim();
    const valor = money(req.body.valor_total);
    const forma = String(req.body.forma_pagamento || "crediario");
    const parcelas = Math.max(
      1,
      Math.min(24, parseInt(req.body.qtd_parcelas, 10) || 1),
    );
    const data = String(req.body.data_compra || todayStr()).slice(0, 10);
    const obs = String(req.body.observacoes || "").trim();
    if (!descricao || descricao.length > 300)
      return res
        .status(400)
        .json({ error: "Descreva os produtos (até 300 letras)." });
    if (!validDate(data))
      return res.status(400).json({ error: "Data da venda inválida." });
    if (!(valor > 0) || valor > 1000000)
      return res
        .status(400)
        .json({ error: "Informe um valor entre R$ 0,01 e R$ 1.000.000,00." });
    if (!["pix", "dinheiro", "cartao", "crediario"].includes(forma))
      return res.status(400).json({ error: "Forma de pagamento inválida." });
    const r = await db.run(
      "INSERT INTO compras (user_id, cliente_id, descricao_produtos, valor_total, forma_pagamento, qtd_parcelas, status, observacoes, data_compra) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
      [
        req.user.id,
        clienteId,
        descricao,
        valor,
        forma,
        parcelas,
        "Pendente",
        obs,
        data,
      ],
    );
    const id =
      r.id ||
      (
        await db.get(
          "SELECT id FROM compras WHERE user_id=$1 ORDER BY id DESC LIMIT 1",
          [req.user.id],
        )
      ).id;
    const row = await db.get(
      `${COMPRA_SELECT} WHERE c.id = $1 AND c.user_id = $2`,
      [id, req.user.id],
    );
    res.status(201).json(compraView(row));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível lançar a venda." });
  }
});

app.get("/api/compras/:id", requireAuth, async (req, res) => {
  const r = await owned("compras", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Essa venda pertence a outra conta."
          : "Venda não encontrada.",
    });
  const row = await db.get(
    `${COMPRA_SELECT} WHERE c.id = $1 AND c.user_id = $2`,
    [r.row.id, req.user.id],
  );
  const pagamentos = await db.query(
    "SELECT * FROM pagamentos WHERE compra_id = $1 AND user_id = $2 ORDER BY data_pagamento ASC",
    [r.row.id, req.user.id],
  );
  res.json({
    ...compraView(row),
    pagamentos: pagamentos.map((p) => ({
      id: Number(p.id),
      valor_pago: Number(p.valor_pago),
      metodo_pagamento: p.metodo_pagamento,
      data_pagamento: String(p.data_pagamento).slice(0, 10),
      observacoes: p.observacoes || "",
    })),
  });
});

app.put("/api/compras/:id", requireAuth, async (req, res) => {
  const r = await owned("compras", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Essa venda pertence a outra conta."
          : "Venda não encontrada.",
    });
  const c = r.row;
  const descricao = String(
    req.body.descricao_produtos ?? c.descricao_produtos,
  ).trim();
  const valor = money(req.body.valor_total ?? c.valor_total);
  const forma = String(req.body.forma_pagamento ?? c.forma_pagamento);
  const parcelas = Math.max(
    1,
    Math.min(24, parseInt(req.body.qtd_parcelas ?? c.qtd_parcelas, 10) || 1),
  );
  const data = String(req.body.data_compra ?? c.data_compra).slice(0, 10);
  const obs = String(req.body.observacoes ?? c.observacoes).trim();
  if (!descricao || descricao.length > 300 || !(valor > 0) || valor > 1000000)
    return res.status(400).json({ error: "Confira a descrição e o valor." });
  if (!FORMAS.includes(forma))
    return res.status(400).json({ error: "Forma de pagamento inválida." });
  if (!validDate(data))
    return res.status(400).json({ error: "Data da venda inválida." });
  const jaPago = await db.get(
    "SELECT COALESCE(SUM(valor_pago),0) AS t FROM pagamentos WHERE compra_id = $1 AND user_id = $2",
    [c.id, req.user.id],
  );
  if (valor + 0.009 < Number(jaPago.t))
    return res.status(400).json({
      error: `O valor não pode ser menor que o já pago (${brl(jaPago.t)}).`,
    });
  await db.run(
    "UPDATE compras SET descricao_produtos=$1, valor_total=$2, forma_pagamento=$3, qtd_parcelas=$4, observacoes=$5, data_compra=$6, updated_at=CURRENT_TIMESTAMP WHERE id=$7 AND user_id=$8",
    [descricao, valor, forma, parcelas, obs, data, c.id, req.user.id],
  );
  await refreshStatus(c.id, req.user.id);
  const row = await db.get(
    `${COMPRA_SELECT} WHERE c.id = $1 AND c.user_id = $2`,
    [c.id, req.user.id],
  );
  res.json(compraView(row));
});

app.delete("/api/compras/:id", requireAuth, async (req, res) => {
  const r = await owned("compras", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Essa venda pertence a outra conta."
          : "Venda não encontrada.",
    });
  await db.run("DELETE FROM compras WHERE id = $1 AND user_id = $2", [
    r.row.id,
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------- Pagamentos ----------
app.post("/api/compras/:id/pagamentos", requireAuth, async (req, res) => {
  try {
    const r = await owned("compras", req.params.id, req.user.id);
    if (r.status !== 200)
      return res.status(r.status).json({
        error:
          r.status === 403
            ? "Essa venda pertence a outra conta."
            : "Venda não encontrada.",
      });
    const valor = money(req.body.valor_pago);
    const metodo = String(req.body.metodo_pagamento || "pix");
    const data = String(req.body.data_pagamento || todayStr()).slice(0, 10);
    const obs = String(req.body.observacoes || "").trim();
    if (!(valor > 0) || valor > 1000000)
      return res
        .status(400)
        .json({ error: "Informe um valor entre R$ 0,01 e R$ 1.000.000,00." });
    if (!FORMAS.includes(metodo))
      return res.status(400).json({ error: "Método inválido." });
    if (!validDate(data))
      return res.status(400).json({ error: "Data do pagamento inválida." });
    const pg = await db.get(
      "SELECT COALESCE(SUM(valor_pago),0) AS t FROM pagamentos WHERE compra_id = $1 AND user_id = $2",
      [r.row.id, req.user.id],
    );
    const saldo = money(Number(r.row.valor_total) - Number(pg.t));
    if (saldo <= 0.009)
      return res.status(400).json({ error: "Essa venda já está toda paga." });
    if (valor > saldo + 0.009)
      return res
        .status(400)
        .json({ error: `O valor passa do que falta pagar (${brl(saldo)}).` });
    const ins = await db.run(
      "INSERT INTO pagamentos (user_id, compra_id, valor_pago, metodo_pagamento, data_pagamento, observacoes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [req.user.id, r.row.id, valor, metodo, data, obs],
    );
    await refreshStatus(r.row.id, req.user.id);
    const id =
      ins.id ||
      (
        await db.get(
          "SELECT id FROM pagamentos WHERE compra_id=$1 ORDER BY id DESC LIMIT 1",
          [r.row.id],
        )
      ).id;
    res.status(201).json({
      id: Number(id),
      valor_pago: valor,
      metodo_pagamento: metodo,
      data_pagamento: data,
      observacoes: obs,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível registrar o pagamento." });
  }
});

app.delete("/api/pagamentos/:id", requireAuth, async (req, res) => {
  const r = await owned("pagamentos", req.params.id, req.user.id);
  if (r.status !== 200)
    return res.status(r.status).json({
      error:
        r.status === 403
          ? "Esse pagamento pertence a outra conta."
          : "Pagamento não encontrado.",
    });
  const compraId = r.row.compra_id;
  await db.run("DELETE FROM pagamentos WHERE id = $1 AND user_id = $2", [
    r.row.id,
    req.user.id,
  ]);
  await refreshStatus(compraId, req.user.id);
  res.json({ ok: true });
});

// ---------- Cobranças e relatórios ----------
app.get("/api/cobrancas", requireAuth, async (req, res) => {
  try {
    const rows = await db.query(
      `${COMPRA_SELECT} WHERE c.user_id = $1 AND c.valor_total - COALESCE((SELECT SUM(valor_pago) FROM pagamentos p WHERE p.compra_id = c.id),0) > 0.009 ORDER BY c.data_compra ASC, c.id ASC`,
      [req.user.id],
    );
    res.json(rows.map(compraView));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível listar as cobranças." });
  }
});

app.get("/api/relatorios", requireAuth, async (req, res) => {
  try {
    const periodo = String(req.query.periodo || "tudo");
    const hoje = todayStr();
    let from = null,
      to = hoje;
    if (periodo === "hoje") from = hoje;
    else if (periodo === "semana") {
      const d = new Date();
      d.setDate(d.getDate() - 6);
      from = d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
    } else if (periodo === "mes") from = hoje.slice(0, 8) + "01";
    if (req.query.from) {
      from = String(req.query.from).slice(0, 10);
      if (!validDate(from))
        return res.status(400).json({ error: "Data inicial inválida." });
    }
    if (req.query.to) {
      to = String(req.query.to).slice(0, 10);
      if (!validDate(to))
        return res.status(400).json({ error: "Data final inválida." });
    }
    let sql = `${COMPRA_SELECT} WHERE c.user_id = $1`;
    const params = [req.user.id];
    if (from) {
      sql += ` AND c.data_compra >= $${params.length + 1}`;
      params.push(from);
    }
    if (to) {
      sql += ` AND c.data_compra <= $${params.length + 1}`;
      params.push(to);
    }
    sql += " ORDER BY c.data_compra DESC";
    const rows = await db.query(sql, params);
    const vendas = rows.map(compraView);
    const totalVendas = vendas.reduce((s, v) => s + v.valor_total, 0);
    const totalRecebido = vendas.reduce((s, v) => s + v.total_pago, 0);
    const inadimplentes = vendas.filter((v) => v.saldo_restante > 0);
    res.json({
      periodo,
      from: from || null,
      to,
      total_vendas: +totalVendas.toFixed(2),
      total_recebido: +totalRecebido.toFixed(2),
      saldo_aberto: +(totalVendas - totalRecebido).toFixed(2),
      quantidade: vendas.length,
      inadimplentes,
      vendas,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Não foi possível gerar o relatório." });
  }
});

// SPA fallback (depois das rotas /api)
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/"))
    return res.status(404).json({ error: "Rota não encontrada." });
  if (path.extname(req.path)) return res.status(404).send("Não encontrado");
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === "entity.parse.failed")
    return res.status(400).json({ error: "Dados inválidos." });
  if (err.type === "entity.too.large")
    return res.status(413).json({ error: "Dados grandes demais." });
  console.error(err);
  res
    .status(500)
    .json({ error: "Algo deu errado no servidor. Tente de novo." });
});

async function start() {
  await db.init();
  // AlwaysData: o proxy fala com o app pelo endereço IPv6 em HOST
  // (ex.: fd00::7:bdc6) na porta PORT. Escutar só em 0.0.0.0 (IPv4)
  // faz o proxy falhar com "Connection to upstream failed".
  // '::' aceita IPv4 e IPv6; se HOST estiver definido, usa ele.
  const HOST = process.env.HOST || process.env.IP || "::";
  app.listen(PORT, HOST, () => {
    console.log(
      `[server] Cosmetiq no ar em http://[${HOST}]:${PORT} (banco: ${db.isPostgres ? "postgres" : "sqlite"})`,
    );
  });
}
if (require.main === module) start();
module.exports = app;
