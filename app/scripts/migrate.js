'use strict';

// Runs SQL files in migrations/ in order, once each.
// This runs as a SEPARATE process (a Kubernetes Job / Argo CD PreSync hook), NOT at API startup.
// Otherwise 5 replicas starting together would all try to migrate at once.
// The advisory lock is a second safety net if two migration runs ever overlap.

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const LOCK_ID = 727274; // any constant bigint, shared by all migration runs

async function main() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL || 'postgres://ticketing:ticketing@localhost:5432/ticketing',
  });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);

    const dir = path.join(__dirname, '..', 'migrations');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const { rows } = await client.query('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.name));

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      console.log(`applying ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`${file} failed: ${err.message}`);
      }
    }
    console.log('migrations up to date');
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1); // non-zero exit fails the Job, so the deploy stops
});
