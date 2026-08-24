import type { Pool, PoolClient } from 'pg';

export interface NotificationAttemptRow {
  id: number;
  task_id: number;
  attempt_number: number;
  http_status: number | null;
  succeeded: boolean;
  error_message: string | null;
  duration_ms: number | null;
  request_body: unknown;
  attempted_at: Date;
}

export interface InsertAttemptInput {
  taskId: number;
  attemptNumber: number;
  httpStatus: number | null;
  succeeded: boolean;
  errorMessage: string | null;
  durationMs: number | null;
  requestBody: unknown;
}

export async function insertAttempt(
  client: Pool | PoolClient,
  data: InsertAttemptInput,
): Promise<void> {
  await client.query(
    `INSERT INTO notification_attempts
       (task_id, attempt_number, http_status, succeeded, error_message, duration_ms, request_body)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      data.taskId,
      data.attemptNumber,
      data.httpStatus,
      data.succeeded,
      data.errorMessage,
      data.durationMs,
      JSON.stringify(data.requestBody),
    ],
  );
}

export async function listAttempts(
  pool: Pool,
  taskId: number,
): Promise<NotificationAttemptRow[]> {
  const { rows } = await pool.query<NotificationAttemptRow>(
    `SELECT * FROM notification_attempts WHERE task_id = $1 ORDER BY attempt_number ASC`,
    [taskId],
  );
  return rows;
}

export type OutboxJobStatus = 'pending' | 'delivered' | 'failed' | 'not_applicable';

export async function findOutboxStatus(pool: Pool, taskId: number): Promise<OutboxJobStatus> {
  const { rows } = await pool.query<{ status: 'pending' | 'delivered' | 'failed' }>(
    `SELECT status FROM notification_outbox WHERE task_id = $1`,
    [taskId],
  );
  return rows[0]?.status ?? 'not_applicable';
}
