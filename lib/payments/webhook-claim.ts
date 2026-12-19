/**
 * Quién procesa un aviso de pasarela (sin importar la base, para probarlo).
 *
 * Cada aviso queda en `webhook_events` con su id único por pasarela. Si la
 * pasarela lo reintenta:
 * - ya procesado → es un duplicado y se ignora;
 * - terminó con error (la pasarela recibió 500) → se vuelve a procesar;
 * - se quedó a medias (`pending` hace más de 10 minutos: la función se cortó)
 *   → se vuelve a procesar.
 * El UPDATE condicionado deja que solo un reintento lo reclame. Procesarlo de
 * nuevo es seguro: `fulfillOrder` ignora pedidos ya pagados o retenidos y la
 * desactivación de tarjetas guarda qué avisos ya aplicó.
 */

import { and, eq, lt, or, type SQL } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { webhookEvents } from '../db/schema';
import type { PaymentMethod } from './settings';

/** Un aviso en `pending` más de esto se da por interrumpido. */
export const STALE_WEBHOOK_MS = 10 * 60 * 1000;

/** Avisos que un reintento puede volver a tomar: con error o interrumpidos. */
export function reclaimableWebhookCondition(now: Date): SQL {
  return or(
    eq(webhookEvents.status, 'failed'),
    and(eq(webhookEvents.status, 'pending'), lt(webhookEvents.receivedAt, new Date(now.getTime() - STALE_WEBHOOK_MS))),
  )!;
}

type WebhookDb = Pick<PgDatabase<PgQueryResultHKT, Record<string, never>>, 'insert' | 'update'>;

/** Devuelve el id del registro si hay que procesar el aviso, o null si es un duplicado. */
export async function claimWebhookEvent(
  database: WebhookDb,
  input: { provider: PaymentMethod; eventId: string; eventType: string; payload: unknown; now?: Date },
): Promise<string | null> {
  const now = input.now ?? new Date();
  const payload = (input.payload ?? {}) as Record<string, unknown>;
  const inserted = await database
    .insert(webhookEvents)
    .values({ provider: input.provider, eventId: input.eventId, eventType: input.eventType, status: 'pending', payload })
    .onConflictDoNothing({ target: [webhookEvents.provider, webhookEvents.eventId] })
    .returning({ id: webhookEvents.id });
  if (inserted[0]) return inserted[0].id;

  const [reclaimed] = await database
    .update(webhookEvents)
    .set({ status: 'pending', error: null, receivedAt: now, payload })
    .where(
      and(
        eq(webhookEvents.provider, input.provider),
        eq(webhookEvents.eventId, input.eventId),
        reclaimableWebhookCondition(now),
      ),
    )
    .returning({ id: webhookEvents.id });
  return reclaimed?.id ?? null;
}
