import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { pool } from '../db/pool';
import { withTransaction } from '../db/transaction';
import { authenticate } from '../middleware/auth';
import {
  assertCanAccessDepartment,
  assertCanReviewLeave,
  canAccessUser,
  getUser,
  requireRole,
} from '../middleware/rbac';
import { recordAudit } from '../services/audit';
import { asyncHandler } from '../utils/asyncHandler';
import { clock } from '../utils/clock';
import { HttpError } from '../utils/httpError';
import { createFilter } from '../utils/sqlFilter';
import { daysInclusive, localParts } from '../utils/time';
import { dateString, emptyBody, idParams, pagination } from '../utils/validation';
import { Role } from '../types/auth';

export const leaveRouter = Router();

leaveRouter.use(authenticate);

const MAX_LEAVE_DAYS = 60;
const STATUSES = ['pending', 'approved', 'rejected'] as const;

// ---------- validation ----------

const createBody = z
  .object({
    startDate: dateString,
    endDate: dateString,
    reason: z.string().trim().min(1).max(500),
  })
  .strict()
  .refine((value) => value.startDate <= value.endDate, {
    message: '"endDate" must not be before "startDate"',
    path: ['endDate'],
  })
  .refine((value) => daysInclusive(value.startDate, value.endDate) <= MAX_LEAVE_DAYS, {
    message: `a request can cover at most ${MAX_LEAVE_DAYS} days`,
    path: ['endDate'],
  });

const myListQuery = z
  .object({ status: z.enum(STATUSES).optional(), ...pagination })
  .strict();

const listQuery = z
  .object({
    status: z.enum(STATUSES).optional(),
    userId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    ...pagination,
  })
  .strict();

// ---------- database helpers ----------

interface LeaveRow {
  id: string;
  user_id: string;
  start_date: string; // DATE is parsed as a plain string in src/db/pool.ts
  end_date: string;
  reason: string;
  status: (typeof STATUSES)[number];
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

interface LeaveListRow extends LeaveRow {
  user_name: string;
  department_id: string | null;
  department_name: string | null;
}

const LEAVE_COLUMNS =
  'id, user_id, start_date, end_date, reason, status, reviewed_by, reviewed_at, created_at';

function toDto(row: LeaveRow) {
  return {
    id: row.id,
    userId: row.user_id,
    startDate: row.start_date,
    endDate: row.end_date,
    reason: row.reason,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
  };
}

function toListDto(row: LeaveListRow) {
  return {
    ...toDto(row),
    userName: row.user_name,
    departmentId: row.department_id,
    departmentName: row.department_name,
  };
}

const LIST_SELECT = `
  SELECT lr.id, lr.user_id, lr.start_date, lr.end_date, lr.reason, lr.status,
         lr.reviewed_by, lr.reviewed_at, lr.created_at,
         u.name AS user_name, u.department_id, d.name AS department_name
  FROM leave_requests lr
  JOIN users u ON u.id = lr.user_id
  LEFT JOIN departments d ON d.id = u.department_id`;

const COUNT_SELECT = `
  SELECT count(*)::int AS total
  FROM leave_requests lr
  JOIN users u ON u.id = lr.user_id`;

async function runPagedQuery(filter: ReturnType<typeof createFilter>, page: number, limit: number) {
  const where = filter.where();
  const filterParams = [...filter.params];

  const count = await pool.query<{ total: number }>(`${COUNT_SELECT} ${where}`, filterParams);

  const n = filterParams.length;
  const { rows } = await pool.query<LeaveListRow>(
    `${LIST_SELECT} ${where}
     ORDER BY lr.created_at DESC, lr.id ASC
     LIMIT $${n + 1} OFFSET $${n + 2}`,
    [...filterParams, limit, (page - 1) * limit],
  );

  return { data: rows.map(toListDto), page, limit, total: count.rows[0].total };
}

// ---------- routes ----------

// Apply for leave. The requester is always the logged-in user. Admins do not request leave.
leaveRouter.post(
  '/',
  requireRole('manager', 'employee'),
  asyncHandler(async (req, res) => {
    const body = createBody.parse(req.body);
    const user = getUser(req);

    const today = localParts(clock.now(), env.OFFICE_TIMEZONE).date;
    if (body.startDate < today) {
      throw new HttpError(400, 'Leave cannot start in the past');
    }

    // One statement: insert only if this user has no pending/approved request that overlaps.
    const { rows } = await pool.query<LeaveRow>(
      `INSERT INTO leave_requests (user_id, start_date, end_date, reason)
       SELECT $1::uuid, $2::date, $3::date, $4::text
       WHERE NOT EXISTS (
         SELECT 1 FROM leave_requests
         WHERE user_id = $1::uuid
           AND status IN ('pending', 'approved')
           AND start_date <= $3::date
           AND end_date >= $2::date
       )
       RETURNING ${LEAVE_COLUMNS}`,
      [user.id, body.startDate, body.endDate, body.reason],
    );

    if (rows.length === 0) {
      throw new HttpError(409, 'You already have a pending or approved leave request on these dates');
    }
    res.status(201).json({ leaveRequest: toDto(rows[0]) });
  }),
);

// My own requests.
leaveRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    const query = myListQuery.parse(req.query);
    const user = getUser(req);

    const filter = createFilter();
    filter.add('lr.user_id = ?', user.id);
    if (query.status) filter.add('lr.status = ?', query.status);

    res.status(200).json(await runPagedQuery(filter, query.page, query.limit));
  }),
);

// Admin: managers' requests only. Manager: only employees of their own department.
// Both are forced server-side, so each reviewer only sees the requests they can act on.
leaveRouter.get(
  '/',
  requireRole('admin', 'manager'),
  asyncHandler(async (req, res) => {
    const query = listQuery.parse(req.query);
    const user = getUser(req);

    const filter = createFilter();

    if (user.role === 'manager') {
      if (user.departmentId === null) throw new HttpError(403, 'Forbidden');
      if (query.departmentId) assertCanAccessDepartment(user, query.departmentId);
      filter.add('u.department_id = ?', user.departmentId);
      filter.add('u.role = ?', 'employee');
    } else {
      filter.add('u.role = ?', 'manager');
      if (query.departmentId) filter.add('u.department_id = ?', query.departmentId);
    }

    if (query.userId) filter.add('lr.user_id = ?', query.userId);
    if (query.status) filter.add('lr.status = ?', query.status);

    res.status(200).json(await runPagedQuery(filter, query.page, query.limit));
  }),
);

// One request: its owner, a manager of the owner's department, or an admin.
leaveRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = idParams.parse(req.params);
    const user = getUser(req);

    const { rows } = await pool.query<LeaveListRow>(`${LIST_SELECT} WHERE lr.id = $1`, [id]);
    const row = rows[0];
    if (!row) throw new HttpError(404, 'Leave request not found');

    if (!canAccessUser(user, { id: row.user_id, departmentId: row.department_id })) {
      throw new HttpError(403, 'Forbidden');
    }
    res.status(200).json({ leaveRequest: toListDto(row) });
  }),
);

// Approve or reject. The decision, the reviewer and the audit entry are saved in one transaction.
function reviewHandler(decision: 'approved' | 'rejected') {
  return asyncHandler(async (req, res) => {
    const { id } = idParams.parse(req.params);
    emptyBody.parse(req.body);
    const reviewer = getUser(req);

    const updated = await withTransaction(async (client) => {
      // FOR UPDATE locks the row: two reviewers cannot decide the same request at once.
      const found = await client.query<{
        id: string;
        user_id: string;
        start_date: string;
        end_date: string;
        status: string;
        requester_role: Role;
        requester_department_id: string | null;
      }>(
        `SELECT lr.id, lr.user_id, lr.start_date, lr.end_date, lr.status,
                u.role AS requester_role, u.department_id AS requester_department_id
         FROM leave_requests lr
         JOIN users u ON u.id = lr.user_id
         WHERE lr.id = $1
         FOR UPDATE OF lr`,
        [id],
      );
      const request = found.rows[0];
      if (!request) throw new HttpError(404, 'Leave request not found');

      // Permission first, so a blocked reviewer never learns the request's status.
      assertCanReviewLeave(reviewer, {
        id: request.user_id,
        role: request.requester_role,
        departmentId: request.requester_department_id,
      });

      if (request.status !== 'pending') {
        throw new HttpError(409, `Leave request is already ${request.status}`);
      }

      const result = await client.query<LeaveRow>(
        `UPDATE leave_requests
         SET status = $2, reviewed_by = $3, reviewed_at = now()
         WHERE id = $1
         RETURNING ${LEAVE_COLUMNS}`,
        [id, decision, reviewer.id],
      );

      await recordAudit(client, {
        actorId: reviewer.id,
        action: `leave.${decision}`,
        entityType: 'leave_request',
        entityId: id,
        details: {
          requesterId: request.user_id,
          startDate: request.start_date,
          endDate: request.end_date,
        },
      });

      return result.rows[0];
    });

    res.status(200).json({ leaveRequest: toDto(updated) });
  });
}

leaveRouter.post('/:id/approve', requireRole('admin', 'manager'), reviewHandler('approved'));
leaveRouter.post('/:id/reject', requireRole('admin', 'manager'), reviewHandler('rejected'));