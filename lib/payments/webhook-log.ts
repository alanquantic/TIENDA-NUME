import { eq } from 'drizzle-orm';
import { db } from '../db';
import { webhookEvents } from '../db/schema';
import type { PaymentMethod } from './settings';
import { claimWebhookEvent } from './webhook-claim';

/**
 * Bitácora de avisos de las pasarelas en `webhook_events`.
 * Devuelve el id del registro si hay que procesar el aviso, o null si es un
 * duplicado de uno ya procesado (o que se está procesando ahora mismo). Un
 * aviso que antes terminó con error se vuelve a procesar (ver `webhook-claim`).
 */
export async function recordWebhookEvent(
  provider: PaymentMethod,
  eventId: string,
  eventType: string,
  payload: unknown,
): Promise<string | null> {
  return claimWebhookEvent(db, { provider, eventId, eventType, payload });
}

export async function markWebhookEvent(
  rowId: string,
  result: { orderId?: string | null; error?: unknown },
): Promise<void> {
  await db
    .update(webhookEvents)
    .set(
      result.error
        ? {
            status: 'failed',
            relatedOrderId: result.orderId ?? null,
            error: result.error instanceof Error ? result.error.message : String(result.error),
          }
        : { status: 'processed', relatedOrderId: result.orderId ?? null, processedAt: new Date() },
    )
    .where(eq(webhookEvents.id, rowId));
}
