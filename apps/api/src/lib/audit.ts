import type { Request } from 'express';
import type { Db } from '../db.js';

/**
 * Appends to the audit log inside the caller's transaction, so the log entry
 * and the change it describes commit (or roll back) together.
 * Never put patient health details in `details`; ids and field names only.
 */
export async function audit(
  db: Db,
  req: Request | null,
  action: string,
  entity: string,
  entityId: string | null,
  details?: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `insert into audit_log (clinic_id, user_id, action, entity, entity_id, details, ip)
     values (app_clinic_id(), app_user_id(), $1, $2, $3, $4, $5)`,
    [action, entity, entityId, details ? JSON.stringify(details) : null, req?.ip ?? null],
  );
}
