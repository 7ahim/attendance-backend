import { promises as fs } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { pool } from './pool';

// Works from both src/db (tsx) and dist/db (compiled): migrations/ sits at the repo root.
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

// Arbitrary number: stops two instances migrating at the same time.
const LOCK_ID = 727274;

export async function runMigrations(
  db: Pool,
  log: (message: string) => void = console.log,
): Promise<void> {
  const client = await db.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const applied = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations',
    );
    const done = new Set(applied.rows.map((row) => row.filename));

    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((file) => file.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (done.has(file)) {
        log(`skip     ${file}`);
        continue;
      }
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      try {
        // Each file runs in its own transaction: all of it applies, or none of it.
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`applied  ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    client.release();
  }
}

// Only run when called from the command line (npm run db:migrate), not when imported by tests.
if (require.main === module) {
  runMigrations(pool)
    .then(() => pool.end())
    .catch((err: unknown) => {
      console.error('Migration failed:', err instanceof Error ? err.message : 'unknown error');
      process.exitCode = 1;
      return pool.end();
    });
}