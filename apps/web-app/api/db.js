const { Pool } = require('pg');
function buildConfig() {
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL, max: 10 };
  }
  const host = process.env.POSTGRES_HOST || '127.0.0.1';
  const port = Number(process.env.POSTGRES_PORT || '5432');
  const user = process.env.POSTGRES_USER || 'app';
  const password = process.env.POSTGRES_PASSWORD || 'app';
  const database = process.env.POSTGRES_DB || 'cursorauto';
  return { host, port, user, password, database, max: 10 };
}

const pool = new Pool(buildConfig());

pool.on('error', (err) => {
  console.error('Postgres pool error', err);
});

async function query(text, params) {
  return pool.query(text, params);
}

async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function shutdown() {
  await pool.end();
}

module.exports = { pool, query, withTransaction, shutdown, buildConfig, config };
