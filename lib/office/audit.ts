import 'server-only';
import { db } from '../db';
import { adminAuditLog } from '../db/schema';
import type { OrderActor } from '../external-purchase';
import type { OfficeSystem } from './systems';

export type AuditAction =
  | 'office_order.create'
  | 'office_order.hook'
  | 'access.lookup'
  | 'access.resend';

export type AuditStatus = 'ok' | 'error' | 'not_configured';

/** Registra una acción del admin. Nunca lanza: la bitácora no debe frenar la venta. */
export async function logAdminAction(entry: {
  actor: OrderActor;
  action: AuditAction;
  status: AuditStatus;
  system?: OfficeSystem | null;
  customerEmail?: string | null;
  orderId?: string | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(adminAuditLog).values({
      actorId: entry.actor.id,
      actorEmail: entry.actor.email,
      action: entry.action,
      status: entry.status,
      system: entry.system ?? null,
      customerEmail: entry.customerEmail?.trim().toLowerCase() ?? null,
      orderId: entry.orderId ?? null,
      detail: entry.detail ?? {},
    });
  } catch (err) {
    console.error('[bitácora] no se pudo registrar', entry.action, entry.customerEmail, err);
  }
}
