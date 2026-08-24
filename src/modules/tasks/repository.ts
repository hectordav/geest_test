import type { Pool, PoolClient } from 'pg';

export interface TaskRow {
  id: number;
  title: string;
  description: string | null;
  status: 'open' | 'archived';
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface AssignmentDetailRow {
  task_id: number;
  user_id: number;
  is_completed: boolean;
  completed_at: Date | null;
  name: string;
  last_name: string;
}

export interface UserTaskRow {
  id: number;
  title: string;
  status: 'open' | 'archived';
  is_completed: boolean;
  completed_at: Date | null;
}

export async function insertTask(
  client: Pool | PoolClient,
  data: { title: string; description?: string },
): Promise<TaskRow> {
  const { rows } = await client.query<TaskRow>(
    `INSERT INTO tasks (title, description) VALUES ($1, $2) RETURNING *`,
    [data.title, data.description ?? null],
  );
  return rows[0];
}

export async function findTaskById(
  client: Pool | PoolClient,
  id: number,
): Promise<TaskRow | null> {
  const { rows } = await client.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function listTasks(
  pool: Pool,
  status?: 'open' | 'archived',
): Promise<TaskRow[]> {
  if (status) {
    const { rows } = await pool.query<TaskRow>(
      'SELECT * FROM tasks WHERE status = $1 ORDER BY id',
      [status],
    );
    return rows;
  }
  const { rows } = await pool.query<TaskRow>('SELECT * FROM tasks ORDER BY id');
  return rows;
}

export async function findAssignmentsByTask(
  pool: Pool | PoolClient,
  taskId: number,
): Promise<AssignmentDetailRow[]> {
  const { rows } = await pool.query<AssignmentDetailRow>(
    `SELECT ta.task_id, ta.user_id, ta.is_completed, ta.completed_at, u.name, u.last_name
       FROM task_assignments ta
       JOIN users u ON u.id = ta.user_id
      WHERE ta.task_id = $1
      ORDER BY ta.user_id`,
    [taskId],
  );
  return rows;
}

export async function findAssignmentsByTasks(
  pool: Pool,
  taskIds: number[],
): Promise<AssignmentDetailRow[]> {
  if (taskIds.length === 0) return [];
  const { rows } = await pool.query<AssignmentDetailRow>(
    `SELECT ta.task_id, ta.user_id, ta.is_completed, ta.completed_at, u.name, u.last_name
       FROM task_assignments ta
       JOIN users u ON u.id = ta.user_id
      WHERE ta.task_id = ANY($1::bigint[])
      ORDER BY ta.task_id, ta.user_id`,
    [taskIds],
  );
  return rows;
}

export async function insertAssignments(
  client: PoolClient,
  taskId: number,
  userIds: number[],
): Promise<number[]> {
  const { rows } = await client.query<{ user_id: number }>(
    `INSERT INTO task_assignments (task_id, user_id)
     SELECT $1, unnest($2::bigint[])
     ON CONFLICT (task_id, user_id) DO NOTHING
     RETURNING user_id`,
    [taskId, userIds],
  );
  return rows.map((r) => r.user_id);
}

export async function findPendingTasksByUser(
  pool: Pool,
  userId: number,
): Promise<Array<{ id: number; title: string; status: 'open' | 'archived' }>> {
  const { rows } = await pool.query<{ id: number; title: string; status: 'open' | 'archived' }>(
    `SELECT t.id, t.title, t.status
       FROM tasks t
       JOIN task_assignments ta ON ta.task_id = t.id
      WHERE ta.user_id = $1 AND ta.is_completed = FALSE
      ORDER BY t.id`,
    [userId],
  );
  return rows;
}

export async function findTasksByUser(pool: Pool, userId: number): Promise<UserTaskRow[]> {
  const { rows } = await pool.query<UserTaskRow>(
    `SELECT t.id, t.title, t.status, ta.is_completed, ta.completed_at
       FROM tasks t
       JOIN task_assignments ta ON ta.task_id = t.id
      WHERE ta.user_id = $1
      ORDER BY t.id`,
    [userId],
  );
  return rows;
}
