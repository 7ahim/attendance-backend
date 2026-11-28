import { PoolClient } from 'pg';
import { pool } from './pool';

// Runs fn inside BEGIN/COMMIT. If anything throws, everything is rolled back,
// so a change and its audit entry are saved together or not at all.
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
