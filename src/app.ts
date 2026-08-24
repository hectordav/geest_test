import Fastify, { FastifyInstance } from 'fastify';
import { env } from './config/env';
import { pool } from './db/pool';
import { registerDocs } from './docs';
import { registerExplain } from './explain';
import { registerErrorHandler } from './http/errors';
import { idempotencyOnSend } from './http/idempotency';
import { startOutboxWorker, stopOutboxWorker } from './modules/notifications/outbox';
import { userRoutes } from './modules/users/routes';
import { taskRoutes } from './modules/tasks/routes';

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: { level: env.LOG_LEVEL } });

  registerErrorHandler(app);
  app.addHook('onSend', idempotencyOnSend);
  app.register(registerDocs);
  app.register(registerExplain);

  startOutboxWorker();
  app.addHook('onClose', async () => stopOutboxWorker());

  app.get('/health', async (req, reply) => {
    try {
      await pool.query('SELECT 1');
      return reply
        .status(200)
        .send({ status: 'ok', db: 'up', uptimeSeconds: Math.round(process.uptime()) });
    } catch (err) {
      req.log.error(err);
      return reply
        .status(503)
        .send({ error: { code: 'INTERNAL_ERROR', message: 'Database unavailable' } });
    }
  });

  app.register(userRoutes);
  app.register(taskRoutes);

  return app;
}
