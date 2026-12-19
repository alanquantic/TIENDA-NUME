/**
 * Reglas del cron de pedidos abandonados (sin base de datos, para probarlas).
 *
 * - Un pedido sin pago se cancela tras 1 hora (el cron corre cada hora: entre
 *   1 y 2 horas después de creado), salvo que la pasarela tenga un pago en
 *   espera.
 * - Una ficha de efectivo o transferencia (OXXO, SPEI…) se respeta hasta 48
 *   horas después de su vencimiento.
 * - Cada revisión queda en `metadata.expireCheck`: los pedidos en espera se
 *   saltan hasta que vence su margen, y los demás se revisan del que lleva más
 *   tiempo sin revisarse al más reciente. Así ninguno se queda atorado detrás
 *   de muchos pagos en espera.
 */

import { and, eq, lt, sql, type SQL } from 'drizzle-orm';
import { orders } from '../db/schema';
import type { MpPaymentSummary } from './mercadopago';

/** Un pedido sin pago después de este tiempo se considera abandonado. */
export const ABANDON_AFTER_MS = 60 * 60 * 1000;
/** Margen después del vencimiento de una ficha de efectivo o transferencia. */
export const CASH_GRACE_MS = 48 * 60 * 60 * 1000;
/** Tipos de pago de Mercado Pago que se pagan fuera de línea con una ficha. */
const CASH_PAYMENT_TYPES = new Set(['ticket', 'atm', 'bank_transfer']);
const OPEN_STATUSES = new Set(['pending', 'in_process', 'authorized']);

export type GatewayVerdict =
  | { verdict: 'paid'; payment: MpPaymentSummary }
  /** `until`: hasta cuándo esperar; null si la pasarela no da fecha (se revisa en cada corrida). */
  | { verdict: 'waiting'; until: Date | null }
  | { verdict: 'abandoned' };

/** Qué pasó con los pagos de Mercado Pago de un pedido. */
export function mpPaymentsVerdict(payments: MpPaymentSummary[], now: Date): GatewayVerdict {
  const approved = payments.find((p) => p.status === 'approved');
  if (approved) return { verdict: 'paid', payment: approved };

  let waiting = false;
  let openEnded = false;
  let until = 0;
  for (const p of payments) {
    const cash = CASH_PAYMENT_TYPES.has(p.payment_type_id ?? '');
    const expires = p.date_of_expiration ? Date.parse(p.date_of_expiration) : null;
    const expiredTicket = p.status === 'cancelled' && cash && p.status_detail === 'expired';
    if (!OPEN_STATUSES.has(p.status) && !expiredTicket) continue;
    if (expires == null || Number.isNaN(expires)) {
      if (expiredTicket) continue;
      waiting = true;
      openEnded = true;
      continue;
    }
    const end = expires + (cash ? CASH_GRACE_MS : 0);
    if (end > now.getTime()) {
      waiting = true;
      until = Math.max(until, end);
    }
  }
  if (!waiting) return { verdict: 'abandoned' };
  return { verdict: 'waiting', until: openEnded ? null : new Date(until) };
}

/** Lo que se guarda en `metadata.expireCheck` después de revisar un pedido. */
export type ExpireCheck = { checkedAt: string; waitUntil: string | null };

export function expireCheckOf(metadata: unknown): ExpireCheck | null {
  const check = (metadata as { expireCheck?: Partial<ExpireCheck> } | null)?.expireCheck;
  return check && typeof check.checkedAt === 'string'
    ? { checkedAt: check.checkedAt, waitUntil: typeof check.waitUntil === 'string' ? check.waitUntil : null }
    : null;
}

/** Pedidos pendientes que toca revisar: más de 1 hora, no de oficina, sin un pago en espera vigente. */
export function abandonedOrdersWhere(now: Date): SQL {
  const cutoff = new Date(now.getTime() - ABANDON_AFTER_MS);
  return and(
    eq(orders.status, 'pending'),
    lt(orders.createdAt, cutoff),
    sql`(${orders.metadata}->>'origin') IS DISTINCT FROM 'office'`,
    sql`coalesce((${orders.metadata}->'expireCheck'->>'waitUntil')::timestamptz, '-infinity'::timestamptz) <= ${now.toISOString()}::timestamptz`,
  )!;
}

/** Primero los que llevan más tiempo sin revisarse (o nunca se revisaron). */
export const abandonedOrdersOrderBy: SQL = sql`coalesce((${orders.metadata}->'expireCheck'->>'checkedAt')::timestamptz, ${orders.createdAt}) asc`;
