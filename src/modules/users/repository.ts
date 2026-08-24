import type { Pool, PoolClient } from 'pg';

export interface UserRow {
  id: number;
  name: string;
  last_name: string;
  email: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, name, last_name, email, created_at, updated_at';

export async function insertUser(
  client: Pool | PoolClient,
  data: { name: string; lastName: string; email: string },
): Promise<UserRow> {
  const { rows } = await client.query<UserRow>(
    `INSERT INTO users (name, last_name, email) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
    [data.name, data.lastName, data.email],
  );
  return rows[0];
}

export async function findUserById(
  client: Pool | PoolClient,
  id: number,
): Promise<UserRow | null> {
  const { rows } = await client.query<UserRow>(
    `SELECT ${COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function findUsersByIds(
  client: Pool | PoolClient,
  ids: number[],
): Promise<UserRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await client.query<UserRow>(
    `SELECT ${COLUMNS} FROM users WHERE id = ANY($1::bigint[])`,
    [ids],
  );
  return rows;
}

export async function listUsers(pool: Pool): Promise<UserRow[]> {
  const { rows } = await pool.query<UserRow>(`SELECT ${COLUMNS} FROM users ORDER BY id`);
  return rows;
}
