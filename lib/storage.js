/*
 * Storage layer.
 * - With POSTGRES_URL / DATABASE_URL set (Vercel + Neon/Postgres): app state
 *   lives in a Postgres table as JSONB.
 * - Without it (local dev): falls back to ./data/data.json on disk.
 */
const fs = require('fs');
const path = require('path');

const CONN = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';

const DEFAULT_DATA = { budgets: [], bills: [], subscriptions: [], months: {} };

// ---- Postgres backend ---------------------------------------------------

let pool = null;
let tableReady = null;

function getPool() {
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: CONN,
      // Neon and other hosted Postgres require TLS; local postgres doesn't.
      ssl: /localhost|127\.0\.0\.1/.test(CONN) ? false : { rejectUnauthorized: false },
      max: 1,
    });
  }
  return pool;
}

function ensureTable() {
  if (!tableReady) {
    tableReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS app_state (
        id INTEGER PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
  }
  return tableReady;
}

async function pgLoad() {
  await ensureTable();
  const res = await getPool().query('SELECT data FROM app_state WHERE id = 1');
  return res.rows.length ? res.rows[0].data : DEFAULT_DATA;
}

async function pgSave(data) {
  await ensureTable();
  await getPool().query(
    `INSERT INTO app_state (id, data) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET data = $1, updated_at = now()`,
    [JSON.stringify(data)]
  );
}

// ---- file backend (local dev fallback) ----------------------------------

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_PATH = path.join(DATA_DIR, 'data.json');

async function fileLoad() {
  try {
    return JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  } catch (e) {
    return DEFAULT_DATA;
  }
}

async function fileSave(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DATA_PATH);
}

// --------------------------------------------------------------------------

module.exports = {
  usingPostgres: !!CONN,
  loadData: CONN ? pgLoad : fileLoad,
  saveData: CONN ? pgSave : fileSave,
};
