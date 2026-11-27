import { Pool } from 'pg';
import { env } from '../config/env';

// One shared connection pool for the whole app.
export const pool = new Pool({ connectionString: env.DATABASE_URL });

// An idle client can error (e.g. DB restarts). Log the message only, never the connection string.
pool.on('error', (err) => {
  console.error('Unexpected database pool error:', err.message);
});
