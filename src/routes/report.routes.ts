import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { assertCanAccessDepartment, assertCanAccessUser, getUser } from '../middleware/rbac';
import { asyncHandler } from '../utils/asyncHandler';
import { toCsv } from '../utils/csv';
import { HttpError } from '../utils/httpError';
import { createFilter } from '../utils/sqlFilter';

export const reportRouter = Router();

// Reports contain personal data, so every report endpoint needs a logged-in user.
reportRouter.use(authenticate);

// ---------- validation ----------

// "2026-03" only: a year and a real month number (01-12).
const reportQuery = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be in YYYY-MM format'),
    userId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
  })
  .strict();

type ReportQuery = z.infer<typeof reportQuery>;

// ---------- who may see what ----------

interface Scope {
  userId?: string;
  departmentId?: string;
}

// Decides, on the server, which users this person may get a report for.
// The result is always applied to the SQL query, whatever else is in the request.
async function resolveScope(req: Request, query: ReportQuery): Promise<Scope> {
  const user = getUser(req);

  if (user.role === 'employee') {
    // Employees only ever get their own report.
    if (query.departmentId || (query.userId && query.userId !== user.id)) {
      throw new HttpError(403, 'Forbidden');
    }
    return { userId: user.id };
  }

  if (user.role === 'manager') {
    if (user.departmentId === null) {
      throw new HttpError(403, 'Forbidden');
    }
    if (query.departmentId) {
      assertCanAccessDepartment(user, query.departmentId);
    }
    if (query.userId) {
      const { rows } = await pool.query<{ id: string; department_id: string | null }>(
        'SELECT id, department_id FROM users WHERE id = $1',
        [query.userId],
      );
      // An unknown user and a user from another department both give the same 403.
      if (rows.length === 0) {
        throw new HttpError(403, 'Forbidden');
      }
      assertCanAccessUser(user, { id: rows[0].id, departmentId: rows[0].department_id });
    }
    // Always the manager's own department.
    return { userId: query.userId, departmentId: user.departmentId };
  }

  // Admin: anything, optionally narrowed by the query.
  return { userId: query.userId, departmentId: query.departmentId };
}

// ---------- database ----------

interface ReportRow {
  user_id: string;
  name: string;
  email: string;
  department_name: string | null;
  days_present: number;
  late_count: number;
  early_leave_count: number;
  leave_days: number;
  total_minutes: number;
}

// `month` is the placeholder of the first day of the month, e.g. "$3".
// leave_days follows the same rule as "on_leave" in the attendance list: a calendar day
// of APPROVED leave inside the month on which the person has no attendance record.
function reportSelect(month: string): string {
  return `
  SELECT u.id AS user_id, u.name, u.email, d.name AS department_name,
         count(a.id)::int AS days_present,
         (count(a.id) FILTER (WHERE a.is_late))::int AS late_count,
         (count(a.id) FILTER (WHERE a.left_early))::int AS early_leave_count,
         COALESCE(sum(a.worked_minutes), 0)::int AS total_minutes,
         (SELECT count(DISTINCT leave_day::date)::int
            FROM leave_requests l
            CROSS JOIN LATERAL generate_series(
              GREATEST(l.start_date, ${month}::date)::timestamp,
              LEAST(l.end_date, (${month}::date + interval '1 month')::date - 1)::timestamp,
              interval '1 day'
            ) AS leave_day
           WHERE l.user_id = u.id
             AND l.status = 'approved'
             AND NOT EXISTS (
               SELECT 1 FROM attendance a2
               WHERE a2.user_id = u.id AND a2.work_date = leave_day::date
             )) AS leave_days
  FROM users u
  LEFT JOIN departments d ON d.id = u.department_id
  LEFT JOIN attendance a
         ON a.user_id = u.id
        AND a.work_date >= ${month}::date
        AND a.work_date < (${month}::date + interval '1 month')`;
}

async function loadReport(month: string, scope: Scope): Promise<ReportRow[]> {
  // Same filter helper as the other routes: values go in as parameters, never into the SQL text.
  const filter = createFilter();
  if (scope.userId) filter.add('u.id = ?', scope.userId);
  if (scope.departmentId) filter.add('u.department_id = ?', scope.departmentId);

  const monthPlaceholder = `$${filter.params.length + 1}`;
  const { rows } = await pool.query<ReportRow>(
    `${reportSelect(monthPlaceholder)} ${filter.where()}
     GROUP BY u.id, d.name
     ORDER BY u.name ASC, u.id ASC
     LIMIT 1000`,
    [...filter.params, `${month}-01`],
  );
  return rows;
}

function toDto(row: ReportRow) {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    departmentName: row.department_name,
    daysPresent: row.days_present,
    lateCount: row.late_count,
    earlyLeaveCount: row.early_leave_count,
    leaveDays: row.leave_days,
    totalMinutes: row.total_minutes,
    totalHours: Math.round((row.total_minutes / 60) * 100) / 100,
  };
}

// ---------- routes ----------

// Monthly summary as JSON.
reportRouter.get(
  '/monthly',
  asyncHandler(async (req, res) => {
    const query = reportQuery.parse(req.query);
    const scope = await resolveScope(req, query);
    const rows = await loadReport(query.month, scope);

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ month: query.month, data: rows.map(toDto) });
  }),
);

// The same summary as a CSV download. Every text cell goes through csvCell (formula-safe).
reportRouter.get(
  '/monthly/export',
  asyncHandler(async (req, res) => {
    const query = reportQuery.parse(req.query);
    const scope = await resolveScope(req, query);
    const rows = (await loadReport(query.month, scope)).map(toDto);

    const csv = toCsv(
      [
        'Name',
        'Email',
        'Department',
        'Days present',
        'Late count',
        'Early leave count',
        'Leave days',
        'Total hours',
      ],
      rows.map((row) => [
        row.name,
        row.email,
        row.departmentName ?? '',
        row.daysPresent,
        row.lateCount,
        row.earlyLeaveCount,
        row.leaveDays,
        row.totalHours,
      ]),
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-report-${query.month}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(csv);
  }),
);
