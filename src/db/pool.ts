import { Pool, types } from 'pg';
import { env } from '../config/env';

// By default pg turns a DATE into a JS Date in the server's time zone, which can shift the day.
// Keep DATE columns (e.g. work_date) as plain 'YYYY-MM-DD' strings. 1082 is the DATE type id.
types.setTypeParser(1082, (value: string) => value);

// One shared connection pool for the whole app.
export const pool = new Pool({ connectionString: env.DATABASE_URL });

// An idle client can error (e.g. DB restarts). Log the message only, never the connection string.
pool.on('error', (err) => {
  console.error('Unexpected database pool error:', err.message);
});