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

describe('POST /tasks', () => {
  it('crea una tarea', async () => {
    const res = await request(app.server).post('/tasks').send({ title: 'Migrar API' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Migrar API', status: 'open', assignees: [], pendingCount: 0 });
  });

  it('falla sin título', async () => {
    const res = await request(app.server).post('/tasks').send({ description: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('acepta descripción vacía', async () => {
    const res = await request(app.server)
      .post('/tasks')
      .send({ title: 'Con desc vacía', description: '' });
    expect(res.status).toBe(201);
    expect(res.body.description).toBe('');
  });
});

describe('POST /tasks/:idTask/assign', () => {
  it('falla con usuario inexistente y no inserta nada', async () => {
    const taskId = await createTask();
    const userId = await createUser('a@example.com');

    const res = await request(app.server)
      .post(`/tasks/${taskId}/assign`)
      .send({ userIds: [userId, 999999] });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('USER_NOT_FOUND');

    const { rows } = await pool.query('SELECT * FROM task_assignments WHERE task_id = $1', [
      taskId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('no duplica si se asigna dos veces al mismo usuario', async () => {
    const taskId = await createTask();
    const userId = await createUser('b@example.com');

    const res1 = await request(app.server).post(`/tasks/${taskId}/assign`).send({ userIds: [userId] });
    expect(res1.body.message).toBe('Usuarios asignados correctamente');

    const res2 = await request(app.server)
      .post(`/tasks/${taskId}/assign`)
      .send({ userIds: [userId] });

    expect(res2.status).toBe(200);
    expect(res2.body.alreadyAssigned).toEqual([userId]);

    const { rows } = await pool.query('SELECT * FROM task_assignments WHERE task_id = $1', [
      taskId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('rechaza userIds duplicados en el mismo request', async () => {
    const taskId = await createTask();
    const userId = await createUser('dup@example.com');

    const res = await request(app.server)
      .post(`/tasks/${taskId}/assign`)
      .send({ userIds: [userId, userId] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /tasks/:idTask/complete', () => {
  it('falla si el usuario no está asignado', async () => {
    const taskId = await createTask();
    const userId = await createUser('c@example.com');

    const res = await request(app.server).post(`/tasks/${taskId}/complete`).send({ userId });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('USER_NOT_ASSIGNED');
  });

  it('archiva la tarea y registra una notificación cuando todos completan', async () => {
    const taskId = await createTask();
    const user1 = await createUser('d1@example.com');
    const user2 = await createUser('d2@example.com');
    await request(app.server)
      .post(`/tasks/${taskId}/assign`)
      .send({ userIds: [user1, user2] });

    const res1 = await request(app.server)
      .post(`/tasks/${taskId}/complete`)
      .send({ userId: user1 });
    expect(res1.body).toMatchObject({ taskStatus: 'open', archived: false, remaining: 1 });

    const res2 = await request(app.server)
      .post(`/tasks/${taskId}/complete`)
      .send({ userId: user2 });
    expect(res2.body).toMatchObject({ taskStatus: 'archived', archived: true, remaining: 0 });

    // El envío de notificación es asíncrono respecto al request HTTP.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const notifRes = await request(app.server).get(`/tasks/${taskId}/notifications`);
    expect(notifRes.body.taskId).toBe(taskId);
    expect(notifRes.body.attempts).toHaveLength(1);
  });
});

describe('GET /tasks', () => {
  it('filtra por status', async () => {
    await createTask('Abierta');
    const res = await request(app.server).get('/tasks').query({ status: 'open' });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body.every((t: { status: string }) => t.status === 'open')).toBe(true);
  });
});

describe('GET /tasks/:idTask/notifications', () => {
  it('reporta status not_applicable si la tarea no se ha archivado', async () => {
    const taskId = await createTask();
    const res = await request(app.server).get(`/tasks/${taskId}/notifications`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ taskId, status: 'not_applicable', attempts: [] });
  });
});
