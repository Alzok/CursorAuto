#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
require('dotenv').config();
const { pool } = require('./db');

async function ensureHistoryTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS migration_history (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function runMigration(name, sql) {
  const client = await pool.connect();
  const noTx = /^--\s*no-transaction/m.test(sql);
  try {
    if (!noTx) await client.query('BEGIN');
    await client.query(sql);
    if (!noTx) await client.query('COMMIT');
  } catch (err) {
    if (!noTx) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
  await pool.query('INSERT INTO migration_history (name) VALUES ($1)', [name]);
}

async function main() {
  await ensureHistoryTable();
  const dir = path.join(__dirname, 'migrations');
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    : [];
  const appliedRes = await pool.query('SELECT name FROM migration_history ORDER BY name');
  const applied = new Set(appliedRes.rows.map((row) => row.name));
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    process.stdout.write(`Applying migration ${file}... `);
    await runMigration(file, sql);
    console.log('done');
  }
  await pool.end();
}

main().catch((err) => {
  console.error('Migration failed:', err);
  pool.end().catch(() => {});
  process.exit(1);
});
