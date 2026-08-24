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

describe('Idempotency-Key', () => {
  it('mismo key + mismo body: misma respuesta, un solo efecto', async () => {
    const body = { name: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };

    const res1 = await request(app.server).post('/users').set('Idempotency-Key', 'k1').send(body);
    const res2 = await request(app.server).post('/users').set('Idempotency-Key', 'k1').send(body);

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);
    expect(res2.body).toEqual(res1.body);
    expect(res2.headers['idempotent-replay']).toBe('true');

    const { rows } = await pool.query('SELECT * FROM users');
    expect(rows).toHaveLength(1);
  });

  it('dos requests idénticos en paralelo: misma respuesta, un solo usuario creado', async () => {
    const body = { name: 'Alan', lastName: 'Turing', email: 'alan@example.com' };

    const [res1, res2] = await Promise.all([
      request(app.server).post('/users').set('Idempotency-Key', 'k2').send(body),
      request(app.server).post('/users').set('Idempotency-Key', 'k2').send(body),
    ]);

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);
    expect(res1.body).toEqual(res2.body);

    const { rows } = await pool.query('SELECT * FROM users');
    expect(rows).toHaveLength(1);
  });

  it('mismo key con body distinto → IDEMPOTENCY_KEY_CONFLICT', async () => {
    await request(app.server)
      .post('/users')
      .set('Idempotency-Key', 'k3')
      .send({ name: 'A', lastName: 'B', email: 'a@example.com' });

    const res = await request(app.server)
      .post('/users')
      .set('Idempotency-Key', 'k3')
      .send({ name: 'C', lastName: 'D', email: 'c@example.com' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('sin header Idempotency-Key: se ejecuta sin protección (dos efectos)', async () => {
    const res1 = await request(app.server)
      .post('/tasks')
      .send({ title: 'Sin idempotencia' });
    const res2 = await request(app.server)
      .post('/tasks')
      .send({ title: 'Sin idempotencia' });

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);
    expect(res1.body.id).not.toBe(res2.body.id);
  });
});
