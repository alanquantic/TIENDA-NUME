/**
 * Pedidos cobrados que NO se entregan y quedan retenidos para revisión.
 *
 * Viven en `orders.metadata.paymentHold`, con el pedido en `cancelled`: así no
 * cuentan como venta ni los toca ningún proceso de entrega (Monday, avisos
 * externos, descargas, reportes) hasta que el equipo reembolse lo cobrado o
 * entregue a mano. No hace falta un estado nuevo (ni migración).
 *
 * Motivos:
 * - `gift-code-unavailable`: la tarjeta de regalo con que se pagó ya la usó un
 *   pedido pagado, se desactivó o venció.
 * - `late-payment`: el pago llegó más de 7 días después de cancelarse el pedido.
 */

import { eq } from 'drizzle-orm';
import { orders, type Order } from './db/schema';
import { maskGiftCode } from './gift-code';
import type { Tx } from './gift-hold';

/** Un pago que llega después de esto (desde que se canceló el pedido) ya no se entrega solo. */
export const LATE_PAYMENT_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PaymentHoldReason = 'gift-code-unavailable' | 'late-payment';
/** Por qué la tarjeta de regalo ya no estaba libre al confirmarse el pago. */
export type GiftCodeProblemAtPayment = 'used' | 'inactive' | 'expired';
export type OrderRef = { id: string; number: string };

export type PaymentHold = {
  reason: PaymentHoldReason;
  /** Tarjeta de regalo con que se pagó (si aplica). */
  code: string | null;
  codeProblem: GiftCodeProblemAtPayment | null;
  /** Pedido que usó (o tiene apartada) la tarjeta. */
  rivalOrder: OrderRef | null;
  /** Id del pago en la pasarela, para reembolsarlo. */
  paymentId: string | null;
  amount: string;
  at: string;
  /** El pago llegó cuando el pedido ya estaba cancelado. */
  late: boolean;
  /** Cuándo se había cancelado el pedido (pagos tardíos). */
  cancelledAt: string | null;
};

const REASONS: readonly PaymentHoldReason[] = ['gift-code-unavailable', 'late-payment'];
const PROBLEMS: readonly GiftCodeProblemAtPayment[] = ['used', 'inactive', 'expired'];

export function paymentHoldOf(metadata: unknown): PaymentHold | null {
  const hold = (metadata as { paymentHold?: unknown } | null)?.paymentHold as
    | (Partial<PaymentHold> & { rivalOrder?: Partial<OrderRef> | null })
    | undefined;
  if (!hold || !REASONS.includes(hold.reason as PaymentHoldReason) || typeof hold.at !== 'string') return null;
  const rival = hold.rivalOrder;
  return {
    reason: hold.reason as PaymentHoldReason,
    code: typeof hold.code === 'string' && hold.code ? hold.code : null,
    codeProblem: PROBLEMS.includes(hold.codeProblem as GiftCodeProblemAtPayment)
      ? (hold.codeProblem as GiftCodeProblemAtPayment)
      : null,
    rivalOrder:
      rival && typeof rival.id === 'string' && typeof rival.number === 'string'
        ? { id: rival.id, number: rival.number }
        : null,
    paymentId: typeof hold.paymentId === 'string' ? hold.paymentId : null,
    amount: typeof hold.amount === 'string' ? hold.amount : '0.00',
    at: hold.at,
    late: hold.late === true,
    cancelledAt: typeof hold.cancelledAt === 'string' ? hold.cancelledAt : null,
  };
}

/**
 * Si un aviso de pago debe procesar el pedido: los pendientes siempre; un
 * cancelado solo con un pago confirmado (llegó tarde) y si no quedó ya
 * retenido por un aviso anterior.
 */
export function acceptsPayment(
  order: { status: string; metadata: unknown },
  opts: { latePayment?: boolean } = {},
): boolean {
  if (order.status === 'pending') return true;
  return order.status === 'cancelled' && opts.latePayment === true && !paymentHoldOf(order.metadata);
}

/** Pago de un pedido cancelado que llegó después del margen: se retiene en lugar de entregarse. */
export function latePaymentPastGrace(
  order: { status: string; cancelledAt: Date | null; updatedAt: Date },
  now: Date,
): boolean {
  if (order.status !== 'cancelled') return false;
  const since = order.cancelledAt ?? order.updatedAt;
  return now.getTime() - since.getTime() > LATE_PAYMENT_GRACE_DAYS * DAY_MS;
}

/**
 * Deja retenido un pedido cobrado: queda `cancelled` con `metadata.paymentHold`
 * y el id del pago, sin entregar nada. El equipo decide si reembolsa o entrega
 * a mano. Quien llama debe haber devuelto antes el apartado de la tarjeta.
 */
export async function holdOrderForReview(
  tx: Tx,
  order: Order,
  input: {
    reason: PaymentHoldReason;
    paymentId?: string | null;
    now?: Date;
    code?: string | null;
    codeProblem?: GiftCodeProblemAtPayment | null;
    rivalOrder?: OrderRef | null;
  },
): Promise<Order> {
  const now = input.now ?? new Date();
  const paymentHold: PaymentHold = {
    reason: input.reason,
    code: input.code ?? null,
    codeProblem: input.codeProblem ?? null,
    rivalOrder: input.rivalOrder ?? null,
    paymentId: input.paymentId ?? order.externalPaymentIntentId ?? null,
    amount: order.totalAmount,
    at: now.toISOString(),
    late: order.status === 'cancelled',
    cancelledAt: order.status === 'cancelled' ? (order.cancelledAt ?? order.updatedAt).toISOString() : null,
  };
  const { giftCodeHold: _released, ...metadata } = (order.metadata ?? {}) as Record<string, unknown>;
  const [held] = await tx
    .update(orders)
    .set({
      status: 'cancelled',
      cancelledAt: order.cancelledAt ?? now,
      externalPaymentIntentId: paymentHold.paymentId,
      updatedAt: now,
      metadata: { ...metadata, paymentHold },
    })
    .where(eq(orders.id, order.id))
    .returning();
  return held ?? order;
}

/**
 * Por qué se retuvo, en una frase (panel y correo interno). El código va
 * enmascarado; el pedido rival, por número.
 */
export function paymentHoldReasonText(hold: PaymentHold): string {
  if (hold.reason === 'late-payment') {
    const days = hold.cancelledAt
      ? Math.floor((Date.parse(hold.at) - Date.parse(hold.cancelledAt)) / DAY_MS)
      : null;
    return `El pago llegó ${days != null ? `${days} días` : 'más de una semana'} después de que el pedido se canceló (el margen es de ${LATE_PAYMENT_GRACE_DAYS} días).`;
  }
  const card = hold.code ? `La tarjeta de regalo ${maskGiftCode(hold.code)}` : 'La tarjeta de regalo';
  const when = hold.late ? 'Cuando llegó el pago (el pedido ya estaba cancelado), ' : 'Cuando se confirmó el pago, ';
  const problem =
    hold.codeProblem === 'inactive'
      ? 'estaba desactivada (por ejemplo, porque se reembolsó su compra).'
      : hold.codeProblem === 'expired'
        ? 'ya había vencido.'
        : `ya la había usado ${hold.rivalOrder ? `el pedido pagado ${hold.rivalOrder.number}` : 'otro pedido pagado'}.`;
  return `${when}${card.charAt(0).toLowerCase()}${card.slice(1)} ${problem}`;
}
