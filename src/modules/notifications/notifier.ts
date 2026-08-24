import { pool } from '../../db/pool';
import { insertAttempt } from './repository';

export interface ArchivedTaskPayload {
  taskId: number;
  title: string;
  archivedAt: string;
}

export interface DeliveryResult {
  succeeded: boolean;
  isClientError: boolean; // 4xx: determinista, no se reintenta
  errorMessage: string | null;
}

const TIMEOUT_MS = 5000;

/**
 * Un solo intento de entrega contra `targetUrl` (el NOTIFY_URL congelado en el
 * momento de encolar, no el actual — ver notification_outbox.target_url).
 * Persiste el resultado en notification_attempts. El reintento y el backoff
 * son responsabilidad del worker de outbox (./outbox.ts).
 */
export async function attemptDelivery(
  targetUrl: string,
  payload: ArchivedTaskPayload,
  attemptNumber: number,
): Promise<DeliveryResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const errorMessage = res.ok ? null : `Unexpected status ${res.status}`;
    await insertAttempt(pool, {
      taskId: payload.taskId,
      attemptNumber,
      httpStatus: res.status,
      succeeded: res.ok,
      errorMessage,
      durationMs: Date.now() - startedAt,
      requestBody: payload,
    });

    return { succeeded: res.ok, isClientError: !res.ok && res.status < 500, errorMessage };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    await insertAttempt(pool, {
      taskId: payload.taskId,
      attemptNumber,
      httpStatus: null,
      succeeded: false,
      errorMessage,
      durationMs: Date.now() - startedAt,
      requestBody: payload,
    });
    return { succeeded: false, isClientError: false, errorMessage };
  } finally {
    clearTimeout(timer);
  }
}
