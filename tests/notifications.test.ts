import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { setupTestApp, teardownTestApp, truncateAll } from './helpers/testDb';

let app: FastifyInstance;
let pool: Pool;
let notifyServer: http.Server;
let notifyCallCount = 0;

beforeAll(async () => {
  notifyServer = http.createServer((req, res) => {
    notifyCallCount += 1;
    req.on('data', () => {});
    req.on('end', () => {
      if (notifyCallCount < 3) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  await new Promise<void>((resolve) => notifyServer.listen(0, resolve));
  const { port } = notifyServer.address() as AddressInfo;
  // Debe fijarse ANTES de setupTestApp: src/config/env.ts valida process.env
  // una sola vez, al importarse.
  process.env.NOTIFY_URL = `http://localhost:${port}/notify`;

  ({ app, pool } = await setupTestApp());
}, 60_000);

afterAll(async () => {
  await teardownTestApp(app);
  await new Promise<void>((resolve) => notifyServer.close(() => resolve()));
});

beforeEach(async () => {
  await truncateAll(pool);
  notifyCallCount = 0;
});

async function createTask(title = 'T'): Promise<number> {
  const res = await request(app.server).post('/tasks').send({ title });
  return res.body.id as number;
}

async function createUser(email: string): Promise<number> {
  const res = await request(app.server)
    .post('/users')
    .send({ name: 'Test', lastName: 'User', email });
  return res.body.id as number;
}

describe('reintentos de notificación', () => {
  it('reintenta en 5xx hasta tener éxito y registra los 3 intentos', async () => {
    const taskId = await createTask();
    const userId = await createUser('retry@example.com');
    await request(app.server).post(`/tasks/${taskId}/assign`).send({ userIds: [userId] });
    await request(app.server).post(`/tasks/${taskId}/complete`).send({ userId });

    // Backoff real: ~1s + ~2s entre los 3 intentos.
    await new Promise((resolve) => setTimeout(resolve, 4500));

    const notifRes = await request(app.server).get(`/tasks/${taskId}/notifications`);
    const attempts = notifRes.body.attempts as Array<{ attemptNumber: number; succeeded: boolean }>;

    expect(notifRes.body.status).toBe('delivered');
    expect(attempts).toHaveLength(3);
    expect(attempts.map((a) => a.attemptNumber)).toEqual([1, 2, 3]);
    expect(attempts[0].succeeded).toBe(false);
    expect(attempts[1].succeeded).toBe(false);
    expect(attempts[2].succeeded).toBe(true);
    expect(notifyCallCount).toBe(3);
  }, 15_000);
});
