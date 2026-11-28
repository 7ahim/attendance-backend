import bcrypt from 'bcrypt';
import { pool } from '../../src/db/pool';
import { Role } from '../../src/types/auth';

export { pool };

// Safety net: tests TRUNCATE tables, so refuse to run against anything not named like a test DB.
export function assertTestDatabase(): void {
  const dbName = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
  if (!dbName.includes('test')) {
    throw new Error(`Refusing to run tests against non-test database "${dbName}"`);
  }
}

export async function resetDb(): Promise<void> {
  assertTestDatabase();
  await pool.query(
    'TRUNCATE audit_log, leave_requests, attendance, users, departments RESTART IDENTITY CASCADE',
  );
}

export async function createDepartment(name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO departments (name) VALUES ($1) RETURNING id',
    [name],
  );
  return rows[0].id;
}

export interface NewUser {
  email: string;
  password: string;
  role: Role;
  name?: string;
  departmentId?: string | null;
  isActive?: boolean;
}

export async function createUser(user: NewUser): Promise<string> {
  // Low bcrypt cost keeps tests fast; production uses 12.
  const hash = await bcrypt.hash(user.password, 4);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (name, email, password_hash, role, department_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      user.name ?? 'Test User',
      user.email,
      hash,
      user.role,
      user.departmentId ?? null,
      user.isActive ?? true,
    ],
  );
  return rows[0].id;
}

export async function closePool(): Promise<void> {
  await pool.end();
}

export interface NewAttendance {
  userId: string;
  workDate: string; // YYYY-MM-DD
  checkInAt: string; // ISO timestamp
  checkOutAt?: string | null;
  isLate?: boolean;
  leftEarly?: boolean;
  workedMinutes?: number | null;
}

// Creates a fixture row directly in the database (bypasses the API and the clock).
export async function insertAttendance(row: NewAttendance): Promise<void> {
  await pool.query(
    `INSERT INTO attendance
       (user_id, work_date, check_in_at, check_out_at, is_late, left_early, worked_minutes)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      row.userId,
      row.workDate,
      row.checkInAt,
      row.checkOutAt ?? null,
      row.isLate ?? false,
      row.leftEarly ?? false,
      row.workedMinutes ?? null,
    ],
  );
}