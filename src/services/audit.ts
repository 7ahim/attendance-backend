import { PoolClient } from 'pg';

export interface AuditEntry {
  actorId: string;
  action: string; // e.g. 'leave.approved'
  entityType: string; // e.g. 'leave_request'
  entityId: string;
  // Keep this small and never put passwords, tokens or other secrets in it.
  details?: Record<string, unknown>;
}

// Pass the same client as the change itself, so both are saved in one transaction.
export async function recordAudit(client: Pick<PoolClient, 'query'>, entry: AuditEntry): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [entry.actorId, entry.action, entry.entityType, entry.entityId, JSON.stringify(entry.details ?? {})],
  );
}
