import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db';
import { orders, type Order } from '../db/schema';
import { notifyOrderFailed } from '../fulfillment';
import { cancelPendingOrder } from '../gift-hold';
import { completeOrderPayment } from './complete';
import { searchMpPaymentsForOrder } from './mercadopago';
import { capturePpOrder, getPpOrder } from './paypal';
import type { PaymentMode } from './settings';
import {
  abandonedOrdersOrderBy,
  abandonedOrdersWhere,
  mpPaymentsVerdict,
  type ExpireCheck,
} from './expire-rules';
/** Pedidos más viejos que esto se cancelan sin correo (llegaría fuera de contexto). */
const NOTIFY_WITHIN_MS = 48 * 60 * 60 * 1000;
/** Máximo de pedidos revisados por corrida del cron. */
const BATCH = 25;

type Verdict = { verdict: 'paid' } | { verdict: 'waiting'; until: Date | null } | { verdict: 'abandoned' };

function modeOf(order: Order): PaymentMode {
  return (order.metadata as { paymentMode?: string })?.paymentMode === 'production'
    ? 'production'
    : 'sandbox';
}

/**
 * Pregunta a la pasarela qué pasó con el pedido antes de cancelarlo:
 * si sí se pagó (aviso perdido) se completa; si hay un pago en espera se
 * respeta (una ficha de OXXO o transferencia, hasta 48 horas después de que
 * venza).
 */
async function checkWithGateway(order: Order, now: Date): Promise<Verdict> {
  const mode = modeOf(order);

  if (order.provider === 'mercadopago') {
    const payments = await searchMpPaymentsForOrder(mode, order.id);
    const verdict = mpPaymentsVerdict(payments, now);
    if (verdict.verdict === 'paid') {
      await completeOrderPayment(order.id, {
        paymentId: String(verdict.payment.id),
        amount: verdict.payment.transaction_amount,
        currency: verdict.payment.currency_id,
      });
      return { verdict: 'paid' };
    }
    return verdict;
  }

  if (order.provider === 'paypal' && order.externalCheckoutId) {
    let state = await getPpOrder(mode, order.externalCheckoutId);
    // Aprobado pero nunca capturado (el cliente cerró antes de volver).
    if (state.status === 'APPROVED') state = await capturePpOrder(mode, order.externalCheckoutId);
    if (state.status === 'COMPLETED' && state.captureId) {
      await completeOrderPayment(order.id, {
        paymentId: state.captureId,
        amount: state.amount ?? '0',
        currency: state.currency ?? '',
      });
      return { verdict: 'paid' };
    }
    return state.status === 'PENDING' ? { verdict: 'waiting', until: null } : { verdict: 'abandoned' };
  }

  // Pedidos de Stripe (ya retirado) u otros: no hay a quién preguntar.
  return { verdict: 'abandoned' };
}

/** Anota la revisión en el pedido (solo si sigue pendiente), sin pisar el resto de su metadata. */
async function recordExpireCheck(orderId: string, check: ExpireCheck): Promise<void> {
  await db
    .update(orders)
    .set({
      metadata: sql`coalesce(${orders.metadata}, '{}'::jsonb) || ${JSON.stringify({ expireCheck: check })}::jsonb`,
    })
    .where(and(eq(orders.id, orderId), eq(orders.status, 'pending')));
}

/** ¿El cliente terminó pagando en otro pedido posterior? Entonces no se le avisa. */
async function paidLater(order: Order): Promise<boolean> {
  const [row] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        sql`lower(${orders.customerEmail}) = ${order.customerEmail.toLowerCase()}`,
        gt(orders.createdAt, order.createdAt),
        sql`${orders.status} in ('paid', 'fulfilled')`,
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Cancela pedidos pendientes sin pago tras 1 hora y avisa al cliente que no se
 * hizo ningún cargo. Lo corre el cron horario. Ver las reglas (margen de las
 * fichas, orden de revisión) en `expire-rules.ts`.
 */
export async function expireAbandonedOrders(): Promise<{
  revisados: number;
  cancelados: number;
  avisados: number;
  pagados: number;
  enEspera: number;
}> {
  const now = new Date();
  const pending = await db
    .select()
    .from(orders)
    .where(abandonedOrdersWhere(now))
    .orderBy(abandonedOrdersOrderBy)
    .limit(BATCH);

  const stats = { revisados: pending.length, cancelados: 0, avisados: 0, pagados: 0, enEspera: 0 };

  for (const order of pending) {
    let result: Verdict;
    try {
      result = await checkWithGateway(order, now);
    } catch (err) {
      // Pasarela caída o error: no se cancela a ciegas; se reintenta en otra
      // corrida, detrás de los que llevan más tiempo sin revisarse.
      console.error('[expire] no se pudo revisar el pedido', order.number, err);
      await recordExpireCheck(order.id, { checkedAt: now.toISOString(), waitUntil: null }).catch(() => {});
      continue;
    }

    if (result.verdict === 'paid') {
      stats.pagados++;
      continue;
    }
    if (result.verdict === 'waiting') {
      stats.enEspera++;
      // Se salta en las próximas corridas hasta que vence su margen.
      await recordExpireCheck(order.id, {
        checkedAt: now.toISOString(),
        waitUntil: result.until?.toISOString() ?? null,
      });
      continue;
    }

    // Cancela y, en la misma transacción, libera la tarjeta de regalo apartada.
    const cancelled = await cancelPendingOrder(db, order.id);
    if (!cancelled) continue; // se pagó mientras tanto
    stats.cancelados++;

    const recent = Date.now() - order.createdAt.getTime() < NOTIFY_WITHIN_MS;
    if (recent && !(await paidLater(order))) {
      try {
        await notifyOrderFailed(order.id);
        stats.avisados++;
      } catch (err) {
        console.error('[expire] no se pudo enviar el aviso', order.number, err);
      }
    }
  }

  return stats;
}
