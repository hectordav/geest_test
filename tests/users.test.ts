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

describe('POST /users', () => {
  it('crea un usuario', async () => {
    const res = await request(app.server)
      .post('/users')
      .send({ name: 'Ada', lastName: 'Lovelace', email: 'Ada@Example.com' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    });
    expect(typeof res.body.id).toBe('number');
  });

  it('falla si falta un campo', async () => {
    const res = await request(app.server)
      .post('/users')
      .send({ name: 'Ada', lastName: 'Lovelace' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('falla si el email es inválido', async () => {
    const res = await request(app.server)
      .post('/users')
      .send({ name: 'Ada', lastName: 'Lovelace', email: 'not-an-email' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('falla si el email ya existe (case-insensitive)', async () => {
    await request(app.server)
      .post('/users')
      .send({ name: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' });

    const res = await request(app.server)
      .post('/users')
      .send({ name: 'Otra', lastName: 'Persona', email: 'ADA@EXAMPLE.COM' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('falla si el body trae campos no declarados en el contrato', async () => {
    const res = await request(app.server)
      .post('/users')
      .send({ name: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', role: 'admin' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});
