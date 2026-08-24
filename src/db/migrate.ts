import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { pool as defaultPool } from './pool';

const MIGRATIONS_DIR = path.join(__dirname, '../../db/migrations');

export async function runMigrations(pool: Pool = defaultPool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename    TEXT PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const { rows } = await pool.query(
      'SELECT 1 FROM schema_migrations WHERE filename = $1',
      [file],
    );
    if (rows.length > 0) continue;

    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf-8');
    // Cada archivo trae su propio BEGIN/COMMIT; se envía como una sola query
    // (protocolo simple de pg) para que ambas sentencias corran en su transacción.
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log('Migraciones aplicadas.');
      return defaultPool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
