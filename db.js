// Banco de dados: SQLite local (padrão) ou Postgres quando DATABASE_URL estiver definido
// (Railway) ou quando as variáveis separadas do Postgres estiverem definidas (AlwaysData:
// PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD).
// Todas as tabelas carregam user_id — nenhum dado é compartilhado entre contas.
const fs = require("fs");
const path = require("path");

// AlwaysData entrega o Postgres em variáveis separadas, não em DATABASE_URL.
// Se DATABASE_URL não existir, monta a URL a partir de PGHOST/PGUSER/PGPASSWORD.
function effectiveDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const { PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD } = process.env;
  if (PGHOST && PGDATABASE && PGUSER) {
    const port = PGPORT || "5432";
    const user = encodeURIComponent(PGUSER);
    const pass = PGPASSWORD ? ":" + encodeURIComponent(PGPASSWORD) : "";
    return `postgresql://${user}${pass}@${PGHOST}:${port}/${PGDATABASE}`;
  }
  return null;
}

const DATABASE_URL = effectiveDatabaseUrl();
const isPostgres =
  !!DATABASE_URL && /^(postgres|postgresql):\/\//i.test(DATABASE_URL);

let pool = null;
let sqlite = null;

const SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  celular TEXT NOT NULL DEFAULT '',
  observacoes TEXT NOT NULL DEFAULT '',
  ativo INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS compras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  descricao_produtos TEXT NOT NULL,
  valor_total REAL NOT NULL,
  forma_pagamento TEXT NOT NULL DEFAULT 'crediario',
  qtd_parcelas INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'Pendente',
  observacoes TEXT NOT NULL DEFAULT '',
  data_compra TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS pagamentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  compra_id INTEGER NOT NULL REFERENCES compras(id) ON DELETE CASCADE,
  valor_pago REAL NOT NULL,
  metodo_pagamento TEXT NOT NULL DEFAULT 'pix',
  data_pagamento TEXT NOT NULL,
  observacoes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_clientes_user ON clientes(user_id);
CREATE INDEX IF NOT EXISTS idx_compras_user ON compras(user_id);
CREATE INDEX IF NOT EXISTS idx_compras_cliente ON compras(cliente_id);
CREATE INDEX IF NOT EXISTS idx_pagamentos_user ON pagamentos(user_id);
CREATE INDEX IF NOT EXISTS idx_pagamentos_compra ON pagamentos(compra_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
`;

const PG_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS clientes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  celular TEXT NOT NULL DEFAULT '',
  observacoes TEXT NOT NULL DEFAULT '',
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS compras (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  descricao_produtos TEXT NOT NULL,
  valor_total NUMERIC(12,2) NOT NULL,
  forma_pagamento TEXT NOT NULL DEFAULT 'crediario',
  qtd_parcelas INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'Pendente',
  observacoes TEXT NOT NULL DEFAULT '',
  data_compra DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pagamentos (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  compra_id INTEGER NOT NULL REFERENCES compras(id) ON DELETE CASCADE,
  valor_pago NUMERIC(12,2) NOT NULL,
  metodo_pagamento TEXT NOT NULL DEFAULT 'pix',
  data_pagamento DATE NOT NULL,
  observacoes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_clientes_user ON clientes(user_id);
CREATE INDEX IF NOT EXISTS idx_compras_user ON compras(user_id);
CREATE INDEX IF NOT EXISTS idx_compras_cliente ON compras(cliente_id);
CREATE INDEX IF NOT EXISTS idx_pagamentos_user ON pagamentos(user_id);
CREATE INDEX IF NOT EXISTS idx_pagamentos_compra ON pagamentos(compra_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
`;

// Converte placeholders $1,$2... para ? no SQLite.
function toSqliteSql(sql) {
  return sql.replace(/\$(\d+)/g, "?$1");
}

async function init() {
  if (isPostgres) {
    const { Pool, types } = require("pg");
    // DATE vira texto 'AAAA-MM-DD' (senão o pg devolve objeto Date e as datas quebram) e NUMERIC vira número.
    types.setTypeParser(1082, (v) => v);
    types.setTypeParser(1700, (v) => parseFloat(v));
    // AlwaysData: Postgres interno não precisa de SSL. Desligue com PGSSL=false
    // ou PGSSLMODE=disable. Railway / externos: mantém SSL com rejectUnauthorized:false.
    const sslOff =
      process.env.PGSSL === "false" || process.env.PGSSLMODE === "disable";
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: sslOff ? false : { rejectUnauthorized: false },
      max: 5,
    });
    pool.on("error", (e) => console.error("[db] erro no pool:", e.message));
    await pool.query(PG_DDL);
    console.log("[db] Postgres conectado");
  } else {
    const { DatabaseSync } = require("node:sqlite");
    const file =
      process.env.DATABASE_FILE || path.join(__dirname, "data", "app.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    sqlite = new DatabaseSync(file);
    sqlite.exec("PRAGMA foreign_keys = ON;");
    sqlite.exec(SQLITE_DDL);
    console.log("[db] SQLite em " + file);
  }
}

async function query(sql, params = []) {
  if (isPostgres) {
    const res = await pool.query(sql, params);
    return res.rows;
  }
  const stmt = sqlite.prepare(toSqliteSql(sql));
  return stmt.all(...params);
}

async function get(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

// run() devolve { id, changes } — funciona nos dois bancos.
async function run(sql, params = []) {
  if (isPostgres) {
    const returning = /RETURNING/i.test(sql);
    const res = await pool.query(sql, params);
    if (returning && res.rows[0])
      return { id: res.rows[0].id, changes: res.rowCount, row: res.rows[0] };
    return { id: null, changes: res.rowCount };
  }
  const stmt = sqlite.prepare(toSqliteSql(sql));
  const info = stmt.run(...params);
  return { id: Number(info.lastInsertRowid), changes: info.changes };
}

async function close() {
  if (pool) await pool.end();
  if (sqlite) sqlite.close();
}

module.exports = { init, query, get, run, close, isPostgres };
