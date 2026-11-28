import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { withTransaction } from '../db/transaction';
import { authenticate } from '../middleware/auth';
import { assertCanAccessDepartment, getUser, requireRole } from '../middleware/rbac';
import { recordAudit } from '../services/audit';
import { asyncHandler } from '../utils/asyncHandler';
import { isUniqueViolation } from '../utils/dbErrors';
import { HttpError } from '../utils/httpError';
import { idParams } from '../utils/validation';

export const departmentRouter = Router();

departmentRouter.use(authenticate);
// Employees have no department endpoints at all.
departmentRouter.use(requireRole('admin', 'manager'));

const departmentBody = z.object({ name: z.string().trim().min(1).max(100) }).strict();

interface DepartmentRow {
  id: string;
  name: string;
  created_at: Date;
  member_count?: number;
}

function toDto(row: DepartmentRow) {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    ...(row.member_count !== undefined && { memberCount: row.member_count }),
  };
}

const DUPLICATE_NAME = 'A department with this name already exists';

// Admin: all departments. Manager: only their own.
departmentRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = getUser(req);

    const base = `
      SELECT d.id, d.name, d.created_at,
             (SELECT count(*)::int FROM users u
               WHERE u.department_id = d.id AND u.is_active) AS member_count
      FROM departments d`;

    const result =
      user.role === 'admin'
        ? await pool.query<DepartmentRow>(`${base} ORDER BY d.name`)
        : await pool.query<DepartmentRow>(`${base} WHERE d.id = $1 ORDER BY d.name`, [
            user.departmentId,
          ]);

    res.status(200).json({ data: result.rows.map(toDto) });
  }),
);

departmentRouter.post(
  '/',
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const { name } = departmentBody.parse(req.body);
    const admin = getUser(req);

    try {
      const department = await withTransaction(async (client) => {
        const { rows } = await client.query<DepartmentRow>(
          'INSERT INTO departments (name) VALUES ($1) RETURNING id, name, created_at',
          [name],
        );
        await recordAudit(client, {
          actorId: admin.id,
          action: 'department.created',
          entityType: 'department',
          entityId: rows[0].id,
          details: { name },
        });
        return rows[0];
      });
      res.status(201).json({ department: toDto(department) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, DUPLICATE_NAME);
      throw err;
    }
  }),
);

departmentRouter.patch(
  '/:id',
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const { id } = idParams.parse(req.params);
    const { name } = departmentBody.parse(req.body);
    const admin = getUser(req);

    try {
      const department = await withTransaction(async (client) => {
        const current = await client.query<{ name: string }>(
          'SELECT name FROM departments WHERE id = $1 FOR UPDATE',
          [id],
        );
        if (current.rows.length === 0) throw new HttpError(404, 'Department not found');

        const { rows } = await client.query<DepartmentRow>(
          'UPDATE departments SET name = $2 WHERE id = $1 RETURNING id, name, created_at',
          [id, name],
        );
        await recordAudit(client, {
          actorId: admin.id,
          action: 'department.renamed',
          entityType: 'department',
          entityId: id,
          details: { from: current.rows[0].name, to: name },
        });
        return rows[0];
      });
      res.status(200).json({ department: toDto(department) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, DUPLICATE_NAME);
      throw err;
    }
  }),
);

// Members of a department. A manager may only ask about their own department.
departmentRouter.get(
  '/:id/users',
  asyncHandler(async (req, res) => {
    const { id } = idParams.parse(req.params);
    const user = getUser(req);

    // Checked before touching the database: a manager learns nothing about other departments.
    assertCanAccessDepartment(user, id);

    const department = await pool.query('SELECT 1 FROM departments WHERE id = $1', [id]);
    if (department.rows.length === 0) throw new HttpError(404, 'Department not found');

    const { rows } = await pool.query<{
      id: string;
      name: string;
      email: string;
      role: string;
      is_active: boolean;
    }>(
      `SELECT id, name, email, role, is_active
       FROM users WHERE department_id = $1 ORDER BY name`,
      [id],
    );

    res.status(200).json({
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        isActive: row.is_active,
      })),
    });
  }),
);
