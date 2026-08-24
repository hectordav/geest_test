import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../db/pool';
import { Errors } from './errors';

declare module 'fastify' {
  interface FastifyRequest {
    idempotency?: { key: string; endpoint: string };
  }
}

const POLL_INTERVAL_MS = 50;
const POLL_TIMEOUT_MS = 5000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Claves ordenadas recursivamente para que el mismo body en distinto orden
// de propiedades produzca el mismo hash.
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.keys(obj)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = canonicalize(obj[key]);
        return acc;
      }, {});
  }
  return value;
}

function hashBody(body: unknown): string {
  const canonical = JSON.stringify(canonicalize(body ?? {}));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

interface KeyRow {
  state: 'in_progress' | 'completed';
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

/**
 * Sin header Idempotency-Key, la operación se ejecuta normal (documentado,
 * no bloqueante). Con header: la tabla `idempotency_keys` es el árbitro de la
 * carrera vía UNIQUE(idempotency_key, endpoint) — el motor decide quién
 * ejecuta, no la aplicación.
 */
export async function idempotencyPreHandler(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const rawKey = req.headers['idempotency-key'];
  if (!rawKey || Array.isArray(rawKey)) return;

  const key = rawKey;
  const endpoint = `${req.method} ${req.url.split('?')[0]}`;
  const requestHash = hashBody(req.body);

  const deadline = Date.now() + POLL_TIMEOUT_MS;

  for (;;) {
    const insertRes = await pool.query(
      `INSERT INTO idempotency_keys (idempotency_key, endpoint, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key, endpoint) DO NOTHING
       RETURNING id`,
      [key, endpoint, requestHash],
    );

    if ((insertRes.rowCount ?? 0) > 0) {
      // Gané la carrera: soy el dueño, dejo correr el handler.
      req.idempotency = { key, endpoint };
      return;
    }

    const { rows } = await pool.query<KeyRow>(
      `SELECT state, request_hash, response_status, response_body
         FROM idempotency_keys
        WHERE idempotency_key = $1 AND endpoint = $2`,
      [key, endpoint],
    );
    const row = rows[0];

    if (!row) {
      // El dueño anterior falló con 5xx y borró la fila; reintento la carrera.
      continue;
    }

    if (row.request_hash !== requestHash) {
      throw Errors.idempotencyKeyConflict();
    }

    if (row.state === 'completed') {
      reply.header('Idempotent-Replay', 'true');
      await reply.status(row.response_status ?? 200).send(row.response_body);
      return;
    }

    if (Date.now() > deadline) {
      throw Errors.idempotentRequestInProgress();
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

export async function idempotencyOnSend(
  req: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
): Promise<unknown> {
  const owner = req.idempotency;
  if (!owner) return payload;

  if (reply.statusCode >= 500) {
    // Permite que un reintento legítimo vuelva a intentarlo.
    await pool.query(
      'DELETE FROM idempotency_keys WHERE idempotency_key = $1 AND endpoint = $2',
      [owner.key, owner.endpoint],
    );
    return payload;
  }

  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  await pool.query(
    `UPDATE idempotency_keys
        SET state = 'completed', response_status = $1, response_body = $2::jsonb, completed_at = now()
      WHERE idempotency_key = $3 AND endpoint = $4`,
    [reply.statusCode, body, owner.key, owner.endpoint],
  );
  return payload;
}
