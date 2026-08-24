import { pool, withTransaction } from '../../db/pool';
import { Errors } from '../../http/errors';
import { findUsersByIds } from '../users/repository';
import { enqueueNotification, processOutboxOnce } from '../notifications/outbox';
import { findOutboxStatus, listAttempts } from '../notifications/repository';
import * as repo from './repository';

export async function createTask(data: { title: string; description?: string | null }) {
  const task = await repo.insertTask(pool, { title: data.title, description: data.description ?? undefined });
  return toTaskDto(task, []);
}

export async function getTasks(status?: 'open' | 'archived') {
  const tasks = await repo.listTasks(pool, status);
  const assignments = await repo.findAssignmentsByTasks(pool, tasks.map((t) => t.id));

  const byTask = new Map<number, repo.AssignmentDetailRow[]>();
  for (const a of assignments) {
    const list = byTask.get(a.task_id) ?? [];
    list.push(a);
    byTask.set(a.task_id, list);
  }

  return tasks.map((task) => toTaskDto(task, byTask.get(task.id) ?? []));
}

export async function getTaskDetail(taskId: number) {
  const task = await repo.findTaskById(pool, taskId);
  if (!task) throw Errors.taskNotFound();

  const assignments = await repo.findAssignmentsByTask(pool, taskId);
  return toTaskDto(task, assignments);
}

export async function assignUsers(taskId: number, userIds: number[]) {
  const task = await repo.findTaskById(pool, taskId);
  if (!task) throw Errors.taskNotFound();
  if (task.status === 'archived') throw Errors.taskAlreadyArchived();

  // Todos los userIds se validan antes de insertar cualquiera: si falta uno,
  // no se inserta nada (comportamiento atómico exigido por el contrato).
  const existingUsers = await findUsersByIds(pool, userIds);
  if (existingUsers.length !== userIds.length) throw Errors.userNotFound();

  return withTransaction(async (client) => {
    const inserted = await repo.insertAssignments(client, taskId, userIds);
    const insertedSet = new Set(inserted);
    const alreadyAssigned = userIds.filter((id) => !insertedSet.has(id));
    return {
      message: 'Usuarios asignados correctamente',
      assigned: inserted,
      alreadyAssigned,
    };
  });
}

export async function completeAssignment(taskId: number, userId: number) {
  const result = await withTransaction(async (client) => {
    // Bloquea la tarea: serializa a los completes concurrentes de la misma tarea.
    const taskRes = await client.query<{ id: number; status: 'open' | 'archived' }>(
      'SELECT id, status FROM tasks WHERE id = $1 FOR UPDATE',
      [taskId],
    );
    if (taskRes.rowCount === 0) throw Errors.taskNotFound();

    const userRes = await client.query('SELECT id FROM users WHERE id = $1', [userId]);
    if (userRes.rowCount === 0) throw Errors.userNotFound();

    const assignmentRes = await client.query(
      'SELECT is_completed FROM task_assignments WHERE task_id = $1 AND user_id = $2',
      [taskId, userId],
    );
    if (assignmentRes.rowCount === 0) throw Errors.userNotAssigned();

    // Idempotente por naturaleza: completar dos veces no cambia nada.
    await client.query(
      `UPDATE task_assignments SET is_completed = TRUE, completed_at = now()
        WHERE task_id = $1 AND user_id = $2 AND is_completed = FALSE`,
      [taskId, userId],
    );

    const remainingRes = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM task_assignments WHERE task_id = $1 AND is_completed = FALSE',
      [taskId],
    );
    const remaining = remainingRes.rows[0].count;

    // La condición status='open' garantiza que exactamente una transacción
    // concurrente obtenga la fila devuelta.
    const archiveRes = await client.query<{ id: number; title: string; archived_at: Date }>(
      `UPDATE tasks SET status = 'archived', archived_at = now()
        WHERE id = $1
          AND status = 'open'
          AND NOT EXISTS (
            SELECT 1 FROM task_assignments WHERE task_id = $1 AND is_completed = FALSE
          )
        RETURNING id, title, archived_at`,
      [taskId],
    );

    const justArchived = archiveRes.rows[0] ?? null;
    if (justArchived) {
      // Misma transacción que archiva: el compromiso de notificar es
      // durable aunque el proceso muera antes de que el worker lo procese.
      await enqueueNotification(client, {
        taskId: justArchived.id,
        title: justArchived.title,
        archivedAt: justArchived.archived_at.toISOString(),
      });
    }

    const finalStatus = justArchived ? 'archived' : taskRes.rows[0].status;
    return { archived: justArchived !== null, finalStatus, remaining };
  });

  if (result.archived) {
    // Después del COMMIT: nunca I/O de red con el lock de la fila tomado.
    // Empujón inmediato para el camino feliz; el worker periódico es la red
    // de seguridad si el proceso muere antes de que esto corra.
    void processOutboxOnce();
  }

  return {
    message: result.archived ? 'Tarea completada y archivada' : 'Participación registrada',
    taskStatus: result.finalStatus,
    archived: result.archived,
    remaining: result.remaining,
  };
}

export async function getNotificationAttempts(taskId: number) {
  const task = await repo.findTaskById(pool, taskId);
  if (!task) throw Errors.taskNotFound();

  const [status, attempts] = await Promise.all([
    findOutboxStatus(pool, taskId),
    listAttempts(pool, taskId),
  ]);

  return {
    taskId,
    status,
    attempts: attempts.map((a) => ({
      attemptNumber: a.attempt_number,
      httpStatus: a.http_status,
      succeeded: a.succeeded,
      errorMessage: a.error_message,
      durationMs: a.duration_ms,
      attemptedAt: a.attempted_at,
    })),
  };
}

function toTaskDto(task: repo.TaskRow, assignments: repo.AssignmentDetailRow[]) {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    createdAt: task.created_at,
    archivedAt: task.archived_at,
    assignees: assignments.map((a) => ({
      userId: a.user_id,
      name: a.name,
      lastName: a.last_name,
      completed: a.is_completed,
      completedAt: a.completed_at,
    })),
    pendingCount: assignments.filter((a) => !a.is_completed).length,
  };
}
