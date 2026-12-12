'use strict';
/**
 * Banco de dados: Postgres (DATABASE_URL) em produção; SQLite local (node:sqlite)
 * como fallback para rodar/testar sem infra. Migração automática na subida:
 * uma tabela kv(collection,id,data) guarda os registros como JSON.
 * Volume esperado (assinantes/analises/eventos de um SaaS pequeno) e baixo;
 * consultas sao feitas em memoria sobre a colecao.
 */
const fs = require('fs');
const path = require('path');

let pool = null;
let sqlite = null;
let mode = 'sqlite';

async function init() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
    });
    mode = 'postgres';
    await pool.query(`CREATE TABLE IF NOT EXISTS kv (
      collection TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL,
      PRIMARY KEY (collection, id))`);
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
    fs.mkdirSync(dir, { recursive: true });
    sqlite = new DatabaseSync(path.join(dir, 'app.db'));
    sqlite.exec(`CREATE TABLE IF NOT EXISTS kv (
      collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (collection, id))`);
    mode = 'sqlite';
  }
  return mode;
}

async function get(collection, id) {
  if (pool) {
    const r = await pool.query('SELECT data FROM kv WHERE collection=$1 AND id=$2', [collection, id]);
    return r.rows[0] ? r.rows[0].data : null;
  }
  const row = sqlite.prepare('SELECT data FROM kv WHERE collection=? AND id=?').get(collection, id);
  return row ? JSON.parse(row.data) : null;
}

async function put(collection, id, data) {
  if (pool) {
    await pool.query(
      `INSERT INTO kv(collection,id,data) VALUES($1,$2,$3::jsonb)
       ON CONFLICT(collection,id) DO UPDATE SET data=EXCLUDED.data`,
      [collection, id, JSON.stringify(data)]);
  } else {
    sqlite.prepare('INSERT OR REPLACE INTO kv(collection,id,data) VALUES(?,?,?)')
      .run(collection, id, JSON.stringify(data));
  }
  return data;
}

async function del(collection, id) {
  if (pool) await pool.query('DELETE FROM kv WHERE collection=$1 AND id=$2', [collection, id]);
  else sqlite.prepare('DELETE FROM kv WHERE collection=? AND id=?').run(collection, id);
}

async function all(collection) {
  if (pool) {
    const r = await pool.query('SELECT data FROM kv WHERE collection=$1', [collection]);
    return r.rows.map((x) => x.data);
  }
  return sqlite.prepare('SELECT data FROM kv WHERE collection=?').all(collection)
    .map((x) => JSON.parse(x.data));
}

async function close() {
  if (pool) await pool.end();
  if (sqlite) sqlite.close();
  pool = null; sqlite = null;
}

module.exports = { init, get, put, del, all, close, get mode() { return mode; } };
