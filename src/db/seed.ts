import bcrypt from 'bcrypt';
import { z } from 'zod';
import { env } from '../config/env';
import { pool } from './pool';

// Dev/demo data only. Refuse to run against production.
if (env.NODE_ENV === 'production') {
  console.error('Refusing to seed in production.');
  process.exit(1);
}

// The shared demo password comes from the environment, never from the code.
const seedPassword = z.string().min(12, 'must be at least 12 characters').safeParse(process.env.SEED_PASSWORD);
if (!seedPassword.success) {
  console.error(`SEED_PASSWORD: ${seedPassword.error.issues[0]?.message ?? 'is required'}`);
  process.exit(1);
}

const DEPARTMENTS = ['Engineering', 'Sales'];

type SeedUser = {
  name: string;
  email: string;
  role: 'admin' | 'manager' | 'employee';
  department: string | null;
};

const USERS: SeedUser[] = [
  { name: 'Alice Admin', email: 'admin@predigle.com', role: 'admin', department: null },
  { name: 'Mark Manager', email: 'manager.eng@predigle.com', role: 'manager', department: 'Engineering' },
  { name: 'Sara Manager', email: 'manager.sales@predigle.com', role: 'manager', department: 'Sales' },
  { name: 'Evan Employee', email: 'evan@predigle.com', role: 'employee', department: 'Engineering' },
  { name: 'Emma Employee', email: 'emma@predigle.com', role: 'employee', department: 'Engineering' },
  { name: 'Eli Employee', email: 'eli@predigle.com', role: 'employee', department: 'Engineering' },
  { name: 'Ella Employee', email: 'ella@predigle.com', role: 'employee', department: 'Sales' },
  { name: 'Ethan Employee', email: 'ethan@predigle.com', role: 'employee', department: 'Sales' },
];

async function seed(): Promise<void> {
  const passwordHash = await bcrypt.hash(seedPassword.data as string, 12);

  for (const name of DEPARTMENTS) {
    await pool.query('INSERT INTO departments (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [
      name,
    ]);
  }

  for (const user of USERS) {
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role, department_id)
       VALUES ($1, $2, $3, $4, (SELECT id FROM departments WHERE name = $5))
       ON CONFLICT (email) DO NOTHING`,
      [user.name, user.email, passwordHash, user.role, user.department],
    );
    console.log(`seeded ${user.role.padEnd(8)} ${user.email}`);
  }
}

seed()
  .then(() => pool.end())
  .catch((err: unknown) => {
    console.error('Seed failed:', err instanceof Error ? err.message : 'unknown error');
    process.exitCode = 1;
    return pool.end();
  });
