import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { withTransaction } from '../db/transaction';
import { authenticate } from '../middleware/auth';
import { createAdminWriteLimiter, createApiLimiter } from '../middleware/rateLimit';
import { getUser, requireRole } from '../middleware/rbac';
import { recordAudit } from '../services/audit';
import { ROLES, Role } from '../types/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { isForeignKeyViolation, isUniqueViolation } from '../utils/dbErrors';
import { HttpError } from '../utils/httpError';
import { hashPassword } from '../utils/password';
import { idParams, pagination } from '../utils/validation';

// Account management is for admins only.
export const userRouter = Router();

// Rate limit first (so even logged-out floods are counted), then login, then the admin check.
const writeLimiter = createAdminWriteLimiter();
userRouter.use(createApiLimiter(), authenticate, requireRole('admin'));

const createBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().toLowerCase().email().max(254),
    // bcrypt only uses the first 72 bytes, so longer passwords are rejected.
    password: z.string().min(8).max(72),
    role: z.enum(ROLES),
    departmentId: z.string().uuid().nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.role !== 'admin' && !value.departmentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['departmentId'],
        message: 'managers and employees must belong to a department',
      });
    }
    if (value.role === 'admin' && value.departmentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['departmentId'],
        message: 'admins do not belong to a department',
      });
    }
  });

const listQuery = z.object({ ...pagination }).strict();

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  department_id: string | null;
  department_name?: string | null;
  created_at: Date;
}

// Never include password_hash here.
function toDto(row: UserRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    departmentId: row.department_id,
    departmentName: row.department_name ?? null,
    createdAt: row.created_at,
  };
}

// All active accounts.
userRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { page, limit } = listQuery.parse(req.query);

    const count = await pool.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM users WHERE is_active',
    );
    const { rows } = await pool.query<UserRow>(
      `SELECT u.id, u.name, u.email, u.role, u.department_id, d.name AS department_name, u.created_at
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.is_active
       ORDER BY u.name ASC, u.id ASC
       LIMIT $1 OFFSET $2`,
      [limit, (page - 1) * limit],
    );

    res.status(200).json({ data: rows.map(toDto), page, limit, total: count.rows[0].total });
  }),
);

userRouter.post(
  '/',
  writeLimiter,
  asyncHandler(async (req, res) => {
    const body = createBody.parse(req.body);
    const admin = getUser(req);
    const passwordHash = await hashPassword(body.password);

    try {
      const created = await withTransaction(async (client) => {
        const { rows } = await client.query<UserRow>(
          `INSERT INTO users (name, email, password_hash, role, department_id)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, name, email, role, department_id, created_at`,
          [body.name, body.email, passwordHash, body.role, body.departmentId ?? null],
        );
        await recordAudit(client, {
          actorId: admin.id,
          action: 'user.created',
          entityType: 'user',
          entityId: rows[0].id,
          // No password, no hash.
          details: { email: body.email, role: body.role, departmentId: body.departmentId ?? null },
        });
        return rows[0];
      });
      res.status(201).json({ user: toDto(created) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists');
      if (isForeignKeyViolation(err)) throw new HttpError(400, 'Department not found');
      throw err;
    }
  }),
);

// "Delete" = deactivate. The person can no longer log in and disappears from the list, but their
// attendance and leave history stay, so reports and the audit log remain correct.
userRouter.delete(
  '/:id',
  writeLimiter,
  asyncHandler(async (req, res) => {
    const { id } = idParams.parse(req.params);
    const admin = getUser(req);

    // An admin cannot remove themselves, so there is always at least one admin left.
    if (id === admin.id) throw new HttpError(400, 'You cannot delete your own account');

    await withTransaction(async (client) => {
      const found = await client.query<{
        email: string;
        role: Role;
        is_active: boolean;
        department_id: string | null;
      }>('SELECT email, role, is_active, department_id FROM users WHERE id = $1 FOR UPDATE', [id]);
      const target = found.rows[0];
      if (!target || !target.is_active) throw new HttpError(404, 'User not found');

      // Every department must keep at least one active manager (they approve its leave requests).
      // The department's managers are locked first, so two admins deleting the last two managers
      // at the same moment cannot both succeed.
      if (target.role === 'manager' && target.department_id !== null) {
        const managers = await client.query<{ id: string }>(
          `SELECT id FROM users
           WHERE department_id = $1 AND role = 'manager' AND is_active
           FOR UPDATE`,
          [target.department_id],
        );
        if (managers.rows.every((m) => m.id === id)) {
          throw new HttpError(
            409,
            'This is the last manager of the department. Add another manager before deleting this one.',
          );
        }
      }

      await client.query('UPDATE users SET is_active = FALSE WHERE id = $1', [id]);
      await recordAudit(client, {
        actorId: admin.id,
        action: 'user.deleted',
        entityType: 'user',
        entityId: id,
        details: { email: target.email, role: target.role },
      });
    });

    res.status(204).end();
  }),
);