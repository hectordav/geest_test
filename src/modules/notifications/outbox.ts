import os from 'node:os';
import type { PoolClient } from 'pg';
import { env } from '../../config/env';
import { pool, withTransaction } from '../../db/pool';
import { attemptDelivery, type ArchivedTaskPayload } from './notifier';

const BASE_DELAY_MS = 1000;
// Debe superar el timeout del notifier (5s): mientras dure, ningún otro poll
// puede reclamar el trabajo (ver claimNextJob). Sustituye al estado
// 'processing' que el enum outbox_status no tiene.
const LEASE_MS = 6000;
const POLL_INTERVAL_MS = 500;
const WORKER_ID = `${os.hostname()}:${process.pid}`;

let pollTimer: NodeJS.Timeout | null = null;
let processing = false;

export async function enqueueNotification(
  client: PoolClient,
  payload: ArchivedTaskPayload,
): Promise<void> {
  // target_url se congela con el NOTIFY_URL vigente al encolar: si el env
  // cambia después, este trabajo sigue apuntando a donde se prometió avisar.
  await client.query(
    `INSERT INTO notification_outbox (task_id, payload, target_url) VALUES ($1, $2::jsonb, $3)`,
    [payload.taskId, JSON.stringify(payload), env.NOTIFY_URL],
  );
}

export function startOutboxWorker(): void {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    void processOutboxOnce();
  }, POLL_INTERVAL_MS);
  pollTimer.unref();
}

export function stopOutboxWorker(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export async function processOutboxOnce(): Promise<void> {
  if (processing) return; // evita solapes dentro del mismo proceso; SKIP LOCKED cubre otras instancias
  processing = true;
  try {
    for (;;) {
      const job = await claimNextJob();
      if (!job) break;
      await handleJob(job);
    }
  } finally {
    processing = false;
  }
}

interface OutboxJob {
  id: number;
  attempts: number;
  max_attempts: number;
  target_url: string;
  payload: ArchivedTaskPayload;
}

async function claimNextJob(): Promise<OutboxJob | null> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ id: number }>(
      `SELECT id
         FROM notification_outbox
        WHERE status = 'pending' AND next_attempt_at <= now()
        ORDER BY next_attempt_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1`,
    );
    const candidate = rows[0];
    if (!candidate) return null;

    // attempts = attempts + 1 marca el intento como "en curso"; extender
    // next_attempt_at como lease impide que un segundo poll lo vuelva a
    // tomar mientras el HTTP call sigue en vuelo.
    const claimed = await client.query<OutboxJob>(
      `UPDATE notification_outbox
          SET attempts = attempts + 1, locked_at = now(), locked_by = $2,
              next_attempt_at = now() + ($3 || ' milliseconds')::interval
        WHERE id = $1
        RETURNING id, attempts, max_attempts, target_url, payload`,
      [candidate.id, WORKER_ID, LEASE_MS],
    );
    return claimed.rows[0];
  });
}

async function handleJob(job: OutboxJob): Promise<void> {
  const result = await attemptDelivery(job.target_url, job.payload, job.attempts);

  if (result.succeeded) {
    await pool.query(
      `UPDATE notification_outbox
          SET status = 'delivered', completed_at = now(), last_error = NULL
        WHERE id = $1`,
      [job.id],
    );
    return;
  }

  if (result.isClientError || job.attempts >= job.max_attempts) {
    await pool.query(
      `UPDATE notification_outbox
          SET status = 'failed', completed_at = now(), last_error = $2
        WHERE id = $1`,
      [job.id, result.errorMessage],
    );
    return;
  }

  const delayMs = Math.round(BASE_DELAY_MS * 2 ** (job.attempts - 1) + Math.random() * 250);
  await pool.query(
    `UPDATE notification_outbox
        SET next_attempt_at = now() + ($2 || ' milliseconds')::interval, last_error = $3
      WHERE id = $1`,
    [job.id, delayMs, result.errorMessage],
  );

  // Empuja el siguiente intento cerca de su propio backoff, en vez de
  // depender solo del poll periódico (que es la red de seguridad).
  const nudge = setTimeout(() => void processOutboxOnce(), delayMs + 50);
  nudge.unref();
}
