import './setupEnv';
import { runMigrations } from '../src/db/migrate';
import { pool } from '../src/db/pool';
import { assertTestDatabase } from './helpers/db';

// Runs once before all tests: make sure the test database has the latest schema.
export default async function globalSetup(): Promise<void> {
  assertTestDatabase();
  await runMigrations(pool, () => undefined);
  await pool.end();
}
