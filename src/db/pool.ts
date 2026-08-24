import { Pool, PoolClient, types } from 'pg';
import { env } from '../config/env';

// pg devuelve BIGINT (OID 20) como string por defecto para no perder precisión.
// El contrato pide "IDs numéricos" y aquí son autoincrementales pequeños, así
// que se parsean como number en toda la app.
types.setTypeParser(20, (val: string) => parseInt(val, 10));

export const pool = new Pool({ connectionString: env.DATABASE_URL });

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
