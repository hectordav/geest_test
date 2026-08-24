import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';

let sharedPool: Pool | null = null;

/**
 * @testcontainers/postgresql no funciona en este entorno: el contenedor queda
 * "healthy" en ~1s (verificado con `docker inspect` / `docker logs`), pero el
 * wait-strategy de la librería nunca detecta el puerto como expuesto y agota
 * siempre el timeout de 10s — es un problema de esa librería con esta versión
 * de Docker Desktop, no de la infraestructura. Se usa el fallback que la
 * propia spec contempla: Postgres real vía `docker compose up -d db` +
 * TEST_DATABASE_URL + TRUNCATE entre tests.
 *
 * Los módulos de la app se importan dinámicamente después de fijar el env,
 * porque src/config/env.ts valida process.env al importarse.
 */
export async function startTestDb(): Promise<Pool> {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    throw new Error(
      'TEST_DATABASE_URL no está definida. Corre `docker compose up -d db` y exporta ' +
        'TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/geest_test antes de "npm test".',
    );
  }

  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.NOTIFY_URL ??= 'http://localhost:9999/notify';
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';

  const { pool } = await import('../../src/db/pool');
  const { runMigrations } = await import('../../src/db/migrate');
  await runMigrations(pool);
  sharedPool = pool;
  return pool;
}

export async function stopTestDb(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

export async function truncateAll(pool: Pool): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      notification_attempts, task_assignments, idempotency_keys, tasks, users
    RESTART IDENTITY CASCADE
  `);
}

export async function setupTestApp(): Promise<{ app: FastifyInstance; pool: Pool }> {
  const pool = await startTestDb();
  const { buildApp } = await import('../../src/app');
  const app = buildApp();
  await app.ready();
  return { app, pool };
}

export async function teardownTestApp(app: FastifyInstance): Promise<void> {
  await app.close();
  await stopTestDb();
}
