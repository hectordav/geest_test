import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { FastifyInstance } from 'fastify';
import { startTestDb, stopTestDb } from './helpers/testDb';

let app: FastifyInstance;

beforeAll(async () => {
  await startTestDb();
  const { buildApp } = await import('../src/app');
  app = buildApp();
  await app.ready();
}, 60_000);

afterAll(async () => {
  await app.close();
  await stopTestDb();
});

describe('GET /health', () => {
  it('responde 200 cuando la base de datos está disponible', async () => {
    const res = await request(app.server).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('up');
    expect(typeof res.body.uptimeSeconds).toBe('number');
  });
});
