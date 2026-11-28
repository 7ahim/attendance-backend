import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import { asyncHandler } from '../utils/asyncHandler';
import { createFilter } from '../utils/sqlFilter';
import { pagination } from '../utils/validation';

export const auditRouter = Router();

// Only admins may read the audit log.
auditRouter.use(authenticate, requireRole('admin'));

const listQuery = z
  .object({
    entityType: z.string().min(1).max(50).optional(),
    entityId: z.string().min(1).max(100).optional(),
    actorId: z.string().uuid().optional(),
    ...pagination,
  })
  .strict();

interface AuditRow {
  id: string; // BIGSERIAL comes back from pg as a string
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  details: Record<string, unknown>;
  created_at: Date;
}

auditRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = listQuery.parse(req.query);

    const filter = createFilter();
    if (query.entityType) filter.add('al.entity_type = ?', query.entityType);
    if (query.entityId) filter.add('al.entity_id = ?', query.entityId);
    if (query.actorId) filter.add('al.actor_id = ?', query.actorId);

    const where = filter.where();
    const filterParams = [...filter.params];
    const n = filterParams.length;

    const count = await pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM audit_log al ${where}`,
      filterParams,
    );
    const { rows } = await pool.query<AuditRow>(
      `SELECT al.id, al.actor_id, u.name AS actor_name, al.action, al.entity_type,
              al.entity_id, al.details, al.created_at
       FROM audit_log al
       LEFT JOIN users u ON u.id = al.actor_id
       ${where}
       ORDER BY al.created_at DESC, al.id DESC
       LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...filterParams, query.limit, (query.page - 1) * query.limit],
    );

    res.status(200).json({
      data: rows.map((row) => ({
        id: row.id,
        actorId: row.actor_id,
        actorName: row.actor_name,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        details: row.details,
        createdAt: row.created_at,
      })),
      page: query.page,
      limit: query.limit,
      total: count.rows[0].total,
    });
  }),
);
