import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { setupTestApp, teardownTestApp, truncateAll } from './helpers/testDb';

let app: FastifyInstance;
let pool: Pool;

beforeAll(async () => {
  ({ app, pool } = await setupTestApp());
}, 60_000);

afterAll(async () => {
  await teardownTestApp(app);
});

beforeEach(async () => {
  await truncateAll(pool);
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

describe('concurrencia en /complete', () => {
  it('dos completes concurrentes en las últimas dos asignaciones archivan y notifican exactamente una vez', async () => {
    const taskId = await createTask();
    const user1 = await createUser('f1@example.com');
    const user2 = await createUser('f2@example.com');
    await request(app.server)
      .post(`/tasks/${taskId}/assign`)
      .send({ userIds: [user1, user2] });

    const [res1, res2] = await Promise.all([
      request(app.server).post(`/tasks/${taskId}/complete`).send({ userId: user1 }),
      request(app.server).post(`/tasks/${taskId}/complete`).send({ userId: user2 }),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    // El SELECT ... FOR UPDATE serializa las dos transacciones: la que corre
    // primero ve NOT EXISTS(pendientes)=false (la otra sigue pendiente) y no
    // archiva; la segunda sí. Exactamente una de las dos respuestas es 'archived'.
    const statuses = [res1.body.taskStatus, res2.body.taskStatus].sort();
    expect(statuses).toEqual(['archived', 'open']);

    const detail = await request(app.server).get(`/tasks/${taskId}`);
    expect(detail.body.status).toBe('archived');

    await new Promise((resolve) => setTimeout(resolve, 300));
    const notifRes = await request(app.server).get(`/tasks/${taskId}/notifications`);
    expect(notifRes.body.attempts).toHaveLength(1);
  });
});
