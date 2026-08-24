import 'dotenv/config';
import { env } from './config/env';
import { pool } from './db/pool';
import { runMigrations } from './db/migrate';
import { buildApp } from './app';

async function main(): Promise<void> {
  await runMigrations(pool);

  const app = buildApp();
  await app.listen({ port: env.PORT, host: '0.0.0.0' });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`Received ${signal}, shutting down`);
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
