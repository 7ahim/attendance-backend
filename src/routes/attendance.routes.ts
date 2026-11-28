import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { shiftConfig } from '../config/shift';
import { pool } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { assertCanAccessDepartment, getUser, requireRole } from '../middleware/rbac';
import { asyncHandler } from '../utils/asyncHandler';
import { isEarlyLeave, isLateCheckIn } from '../utils/attendanceRules';
import { clock } from '../utils/clock';
import { HttpError } from '../utils/httpError';
import { createFilter } from '../utils/sqlFilter';
import { localParts } from '../utils/time';
import { dateString, emptyBody, fromBeforeTo, pagination } from '../utils/validation';

export const attendanceRouter = Router();

// Every attendance endpoint needs a logged-in user.
attendanceRouter.use(authenticate);

// ---------- validation ----------

const dateRange = {
  from: dateString.optional(),
  to: dateString.optional(),
};

const myHistoryQuery = z
  .object({ ...dateRange, ...pagination })
  .strict()
  .refine(fromBeforeTo, { message: '"from" must not be after "to"', path: ['from'] });

const listQuery = z
  .object({
    ...dateRange,
    ...pagination,
    userId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
  })
  .strict()
  .refine(fromBeforeTo, { message: '"from" must not be after "to"', path: ['from'] });

// ---------- database helpers ----------

type AttendanceStatus = 'present' | 'on_leave';

interface AttendanceRow {
  id: string | null; // null for "on_leave" days: there is no attendance record
  user_id: string;
  work_date: string; // DATE is parsed as a plain string in src/db/pool.ts
  check_in_at: Date | null;
  check_out_at: Date | null;
  is_late: boolean;
  left_early: boolean;
  worked_minutes: number | null;
  status?: AttendanceStatus; // only present on rows from the list queries
}

interface AttendanceListRow extends AttendanceRow {
  user_name: string;
  department_id: string | null;
  department_name: string | null;
}

const ATTENDANCE_COLUMNS =
  'id, user_id, work_date, check_in_at, check_out_at, is_late, left_early, worked_minutes';

function toDto(row: AttendanceRow) {
  return {
    id: row.id,
    userId: row.user_id,
    workDate: row.work_date,
    status: row.status ?? 'present',
    checkInAt: row.check_in_at,
    checkOutAt: row.check_out_at,
    isLate: row.is_late,
    leftEarly: row.left_early,
    workedMinutes: row.worked_minutes,
  };
}

function toListDto(row: AttendanceListRow) {
  return {
    ...toDto(row),
    userName: row.user_name,
    departmentId: row.department_id,
    departmentName: row.department_name,
  };
}

// One row per attendance record, plus one "on_leave" row per day of every APPROVED leave
// request on which the person has no attendance record. Pending and rejected leave never show.
const RECORDS_CTE = `
  WITH records AS (
    SELECT id, user_id, work_date, check_in_at, check_out_at, is_late, left_early,
           worked_minutes, 'present'::text AS status
    FROM attendance
    UNION ALL
    SELECT NULL::uuid, lr.user_id, gs::date, NULL::timestamptz, NULL::timestamptz,
           FALSE, FALSE, NULL::int, 'on_leave'::text
    FROM leave_requests lr
    CROSS JOIN LATERAL generate_series(
      lr.start_date::timestamp, lr.end_date::timestamp, interval '1 day'
    ) AS gs
    WHERE lr.status = 'approved'
      AND NOT EXISTS (
        SELECT 1 FROM attendance a2
        WHERE a2.user_id = lr.user_id AND a2.work_date = gs::date
      )
  )`;

const LIST_SELECT = `
  ${RECORDS_CTE}
  SELECT a.id, a.user_id, a.work_date, a.status, a.check_in_at, a.check_out_at, a.is_late,
         a.left_early, a.worked_minutes,
         u.name AS user_name, u.department_id, d.name AS department_name
  FROM records a
  JOIN users u ON u.id = a.user_id
  LEFT JOIN departments d ON d.id = u.department_id`;

const COUNT_SELECT = `
  ${RECORDS_CTE}
  SELECT count(*)::int AS total
  FROM records a
  JOIN users u ON u.id = a.user_id`;

async function runPagedQuery(
  filter: ReturnType<typeof createFilter>,
  page: number,
  limit: number,
) {
  const where = filter.where();
  const filterParams = [...filter.params];

  const count = await pool.query<{ total: number }>(`${COUNT_SELECT} ${where}`, filterParams);

  const n = filterParams.length;
  const { rows } = await pool.query<AttendanceListRow>(
    `${LIST_SELECT} ${where}
     ORDER BY a.work_date DESC, u.name ASC, a.user_id ASC
     LIMIT $${n + 1} OFFSET $${n + 2}`,
    [...filterParams, limit, (page - 1) * limit],
  );

  return { data: rows.map(toListDto), page, limit, total: count.rows[0].total };
}

// ---------- routes ----------

// Check in for today (office time zone). Server time is used, never client time.
attendanceRouter.post(
  '/check-in',
  asyncHandler(async (req, res) => {
    emptyBody.parse(req.body);
    const user = getUser(req);

    const now = clock.now();
    const local = localParts(now, env.OFFICE_TIMEZONE);
    const late = isLateCheckIn(local.minutes, shiftConfig);

    // UNIQUE (user_id, work_date) makes a second check-in impossible, even with
    // parallel requests: the database lets exactly one INSERT win.
    const { rows } = await pool.query<AttendanceRow>(
      `INSERT INTO attendance (user_id, work_date, check_in_at, is_late)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, work_date) DO NOTHING
       RETURNING ${ATTENDANCE_COLUMNS}`,
      [user.id, local.date, now, late],
    );

    if (rows.length === 0) {
      throw new HttpError(409, 'Already checked in today');
    }
    res.status(201).json({ attendance: toDto(rows[0]) });
  }),
);

// Check out of today's open record.
attendanceRouter.post(
  '/check-out',
  asyncHandler(async (req, res) => {
    emptyBody.parse(req.body);
    const user = getUser(req);

    const now = clock.now();
    const local = localParts(now, env.OFFICE_TIMEZONE);
    const early = isEarlyLeave(local.minutes, shiftConfig);

    // One atomic UPDATE: only an open record of this user for today can be changed.
    const { rows } = await pool.query<AttendanceRow>(
      `UPDATE attendance
       SET check_out_at = $3::timestamptz,
           left_early = $4,
           worked_minutes = floor(extract(epoch FROM ($3::timestamptz - check_in_at)) / 60)::int
       WHERE user_id = $1 AND work_date = $2
         AND check_out_at IS NULL
         AND check_in_at < $3::timestamptz
       RETURNING ${ATTENDANCE_COLUMNS}`,
      [user.id, local.date, now, early],
    );

    if (rows.length > 0) {
      res.status(200).json({ attendance: toDto(rows[0]) });
      return;
    }

    // Nothing updated: tell the user why.
    const existing = await pool.query(
      'SELECT 1 FROM attendance WHERE user_id = $1 AND work_date = $2',
      [user.id, local.date],
    );
    if (existing.rows.length === 0) {
      throw new HttpError(404, 'No check-in found for today');
    }
    throw new HttpError(409, 'Already checked out today');
  }),
);

// My own history. The user id comes from the login, never from the request.
attendanceRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    const query = myHistoryQuery.parse(req.query);
    const user = getUser(req);

    const filter = createFilter();
    filter.add('a.user_id = ?', user.id);
    if (query.from) filter.add('a.work_date >= ?', query.from);
    if (query.to) filter.add('a.work_date <= ?', query.to);

    res.status(200).json(await runPagedQuery(filter, query.page, query.limit));
  }),
);

// Admin: all records. Manager: only records of their own department (forced server-side).
attendanceRouter.get(
  '/',
  requireRole('admin', 'manager'),
  asyncHandler(async (req, res) => {
    const query = listQuery.parse(req.query);
    const user = getUser(req);

    const filter = createFilter();

    if (user.role === 'manager') {
      if (user.departmentId === null) {
        throw new HttpError(403, 'Forbidden');
      }
      // A manager asking for another department is refused, not silently ignored.
      if (query.departmentId) {
        assertCanAccessDepartment(user, query.departmentId);
      }
      // Always applied for managers, whatever else is in the query.
      filter.add('u.department_id = ?', user.departmentId);
    } else if (query.departmentId) {
      filter.add('u.department_id = ?', query.departmentId);
    }

    if (query.userId) filter.add('a.user_id = ?', query.userId);
    if (query.from) filter.add('a.work_date >= ?', query.from);
    if (query.to) filter.add('a.work_date <= ?', query.to);

    res.status(200).json(await runPagedQuery(filter, query.page, query.limit));
  }),
);