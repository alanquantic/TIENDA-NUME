/**
 * Apartado de los códigos de tarjeta de regalo (agenda `TARJETA-` y saldo `SALDO-`).
 *
 * Un código de regalo vale una sola vez. Para que dos pedidos no lo usen a la
 * vez, el código se consume (`times_redeemed + 1`) en la misma transacción que
 * crea el pedido, y el pedido guarda la marca `metadata.giftCodeHold`:
 *
 * - Si el pedido se paga, el apartado se vuelve definitivo (no se consume de
 *   nuevo; el saldo emite aquí su remanente).
 * - Si el pedido se cancela (cron de abandonados, falla al iniciar el pago,
 *   canje en $0 que no se completó), el apartado se devuelve una sola vez y la
 *   marca se borra en la misma transacción.
 * - Si un pago llega tarde, cuando el apartado ya se devolvió, se intenta
 *   apartar de nuevo. Si el código ya no está libre, el pedido NO se entrega:
 *   queda retenido (`metadata.paymentHold`, estado `cancelled`) para que el
 *   equipo reembolse lo cobrado o lo entregue a mano.
 *
 * Mismo cliente, segundo intento: si el código lo tiene apartado otro pedido
 * pendiente del MISMO correo (volvió del pago y lo intentó de nuevo), el
 * apartado pasa al pedido nuevo en lugar de rechazarlo. Si el pedido anterior
 * se pagara después, entraría como pago tardío y quedaría retenido.
 */

import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { discountCodes, orders, type Order } from './db/schema';
import {
  GIFT_CODE_MESSAGES,
  GiftCodeAlreadyRedeemedError,
  giftCodeProblem,
  isGiftCode,
  normalizeGiftCode,
  type GiftCodeProblem,
} from './gift-code';
import { GIFT_BALANCE_MESSAGES, isGiftBalanceCode, normalizeGiftBalanceCode } from './gift-balance';

/** Transacción de Drizzle (solo el tipo: este módulo no abre la conexión). */
export type Tx = Parameters<Parameters<(typeof import('./db'))['db']['transaction']>[0]>[0];
/** Algo que abre transacciones: la base, o un doble en las pruebas. */
export type TxRunner = { transaction: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T> };

// ───────────────────────────────────────────────────────────────
// Lo que se guarda en el pedido (puro)
// ───────────────────────────────────────────────────────────────

/** Códigos que se apartan al crear el pedido: los de las dos tarjetas de regalo. */
export function isHoldableCode(code: string | null | undefined): code is string {
  return isGiftCode(code) || isGiftBalanceCode(code);
}

export function normalizeHoldableCode(code: string): string {
  return isGiftBalanceCode(code) ? normalizeGiftBalanceCode(code) : normalizeGiftCode(code);
}

/** Marca de apartado en `orders.metadata.giftCodeHold`. */
export type GiftCodeHold = { code: string; heldAt: string };

export function giftCodeHoldOf(metadata: unknown): GiftCodeHold | null {
  const hold = (metadata as { giftCodeHold?: unknown } | null)?.giftCodeHold as Partial<GiftCodeHold> | undefined;
  return hold && typeof hold.code === 'string' && typeof hold.heldAt === 'string'
    ? { code: hold.code, heldAt: hold.heldAt }
    : null;
}

/** Copia de la metadata sin la marca de apartado. */
export function withoutGiftCodeHold(metadata: unknown): Record<string, unknown> {
  const { giftCodeHold: _removed, ...rest } = (metadata ?? {}) as Record<string, unknown>;
  return rest;
}

/**
 * Pedido cobrado que NO se entregó: el código de regalo con que se pagó ya no
 * estaba libre al confirmarse el pago. Vive en `orders.metadata.paymentHold`
 * con el pedido en `cancelled` (así no cuenta como venta ni lo toca ningún
 * proceso de entrega) hasta que el equipo reembolse o entregue a mano.
 */
export type PaymentHold = {
  reason: 'gift-code-unavailable';
  code: string;
  /** Id del pago en la pasarela, para reembolsarlo. */
  paymentId: string | null;
  amount: string;
  at: string;
  /** El pago llegó cuando el pedido ya estaba cancelado. */
  late: boolean;
};

export function paymentHoldOf(metadata: unknown): PaymentHold | null {
  const hold = (metadata as { paymentHold?: unknown } | null)?.paymentHold as Partial<PaymentHold> | undefined;
  return hold && hold.reason === 'gift-code-unavailable' && typeof hold.code === 'string' && typeof hold.at === 'string'
    ? {
        reason: hold.reason,
        code: hold.code,
        paymentId: typeof hold.paymentId === 'string' ? hold.paymentId : null,
        amount: typeof hold.amount === 'string' ? hold.amount : '0.00',
        at: hold.at,
        late: hold.late === true,
      }
    : null;
}

export const GIFT_HOLD_MESSAGES = {
  held:
    'Esta tarjeta de regalo está apartada en otro pedido que todavía no se paga. Si ese pedido es tuyo, escribe el mismo correo y vuelve a aplicarla. Si no se paga, se libera sola en una hora (o al vencer la ficha, si se eligió pagar en efectivo o por transferencia).',
} as const;

/** Por qué no se pudo usar un código al crear el pedido. */
export function giftHoldUnavailableMessage(code: string, heldElsewhere: boolean): string {
  if (heldElsewhere) return GIFT_HOLD_MESSAGES.held;
  return isGiftBalanceCode(code) ? GIFT_BALANCE_MESSAGES.used : GIFT_CODE_MESSAGES.used;
}

/**
 * Validez de un código de regalo contando los apartados, para la vista previa
 * del cupón y el cobro. Si sus usos se agotaron porque lo tiene apartado un
 * pedido pendiente: de otro correo → 'held'; del mismo correo (vuelve a
 * intentar) → se evalúa como libre, porque el checkout le pasa el apartado.
 */
export function giftCodeAvailability(
  row: Parameters<typeof giftCodeProblem>[0],
  holderEmail: string | null,
  email?: string | null,
  now: Date = new Date(),
): GiftCodeProblem | 'held' | null {
  const problem = giftCodeProblem(row, now);
  if (problem !== 'used' || !row || holderEmail == null) return problem;
  if (email?.trim() && sameEmail(holderEmail, email)) {
    return giftCodeProblem({ ...row, timesRedeemed: Math.max(0, row.timesRedeemed - 1) }, now);
  }
  return 'held';
}

/**
 * Qué hacer con el código de regalo al confirmarse el pago:
 * - `reserved`: ya se consumió al crear el pedido; no se toca.
 * - `consume`: pedido viejo sin apartado, o pago tardío de un pedido cuyo
 *   apartado se devolvió al cancelarse; se intenta consumir ahora.
 * - `none`: el pedido no se pagó con una tarjeta de regalo.
 */
export function giftCodeSettlement(order: {
  discountCode: string | null;
  metadata: unknown;
}): 'reserved' | 'consume' | 'none' {
  if (!isHoldableCode(order.discountCode)) return 'none';
  const hold = giftCodeHoldOf(order.metadata);
  return hold && hold.code === normalizeHoldableCode(order.discountCode) ? 'reserved' : 'consume';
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

// ───────────────────────────────────────────────────────────────
// Base de datos (dentro de una transacción)
// ───────────────────────────────────────────────────────────────

/**
 * Consume el código si sigue libre: activo, sin vencer y con usos disponibles.
 * Es un solo UPDATE condicionado, así que dos transacciones a la vez no lo
 * consumen las dos. Devuelve su saldo y vencimiento, o null.
 */
export async function consumeGiftCode(
  tx: Tx,
  code: string,
  now: Date = new Date(),
): Promise<{ value: string; expiresAt: Date | null } | null> {
  const [row] = await tx
    .update(discountCodes)
    .set({ timesRedeemed: sql`${discountCodes.timesRedeemed} + 1` })
    .where(
      and(
        eq(discountCodes.code, code),
        eq(discountCodes.isActive, true),
        or(isNull(discountCodes.expiresAt), gt(discountCodes.expiresAt, now)),
        sql`${discountCodes.timesRedeemed} < coalesce(${discountCodes.maxRedemptions}, 1)`,
      ),
    )
    .returning({ value: discountCodes.value, expiresAt: discountCodes.expiresAt });
  return row ?? null;
}

/** Saldo y vencimiento de un código (ya consumido), para emitir su remanente. */
export async function giftCodeRow(
  tx: Tx,
  code: string,
): Promise<{ value: string; expiresAt: Date | null } | null> {
  const [row] = await tx
    .select({ value: discountCodes.value, expiresAt: discountCodes.expiresAt })
    .from(discountCodes)
    .where(eq(discountCodes.code, code))
    .limit(1);
  return row ?? null;
}

/** Pedido pendiente que tiene apartado el código (y su correo). */
export async function pendingHolderOf(
  tx: Pick<Tx, 'select'>,
  code: string,
  opts: { lock?: boolean } = {},
): Promise<{ id: string; customerEmail: string; metadata: unknown } | null> {
  const query = tx
    .select({ id: orders.id, customerEmail: orders.customerEmail, metadata: orders.metadata })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'pending'),
        sql`${orders.metadata}->'giftCodeHold'->>'code' = ${code}`,
      ),
    )
    .limit(1);
  const [row] = opts.lock ? await query.for('update') : await query;
  return row ?? null;
}

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export type CheckoutHold =
  | { status: 'held'; hold: GiftCodeHold; transferredFrom: string | null }
  | { status: 'unavailable'; heldElsewhere: boolean };

/**
 * Aparta el código para un pedido que se está creando (llamar en la misma
 * transacción que inserta el pedido y guardar `hold` en su metadata).
 */
export async function holdGiftCodeForCheckout(
  tx: Tx,
  input: { code: string; email: string; now?: Date },
): Promise<CheckoutHold> {
  const now = input.now ?? new Date();
  const code = normalizeHoldableCode(input.code);
  const hold = { code, heldAt: now.toISOString() };
  if (await consumeGiftCode(tx, code, now)) return { status: 'held', hold, transferredFrom: null };

  const holder = await pendingHolderOf(tx, code, { lock: true });
  if (!holder) return { status: 'unavailable', heldElsewhere: false };
  if (!sameEmail(holder.customerEmail, input.email)) return { status: 'unavailable', heldElsewhere: true };

  // El mismo cliente lo intenta de nuevo: el apartado pasa al pedido nuevo
  // (sin consumir otra vez), siempre que el código siga activo y vigente.
  const [row] = await tx
    .select({ isActive: discountCodes.isActive, expiresAt: discountCodes.expiresAt })
    .from(discountCodes)
    .where(eq(discountCodes.code, code))
    .limit(1);
  if (!row?.isActive || (row.expiresAt && row.expiresAt.getTime() <= now.getTime())) {
    return { status: 'unavailable', heldElsewhere: false };
  }
  await tx
    .update(orders)
    .set({ metadata: withoutGiftCodeHold(holder.metadata), updatedAt: now })
    .where(eq(orders.id, holder.id));
  return { status: 'held', hold, transferredFrom: holder.id };
}

/**
 * Devuelve el apartado de un pedido: `times_redeemed - 1` (sin bajar de 0) y
 * borra la marca, en la misma transacción. Idempotente: con el pedido
 * bloqueado, una segunda llamada ya no encuentra la marca.
 */
export async function releaseGiftHold(tx: Tx, orderId: string): Promise<boolean> {
  const [order] = await tx
    .select({ metadata: orders.metadata })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1)
    .for('update');
  const hold = giftCodeHoldOf(order?.metadata);
  if (!order || !hold) return false;
  await tx
    .update(orders)
    .set({ metadata: withoutGiftCodeHold(order.metadata) })
    .where(eq(orders.id, orderId));
  await tx
    .update(discountCodes)
    .set({ timesRedeemed: sql`${discountCodes.timesRedeemed} - 1` })
    .where(and(eq(discountCodes.code, hold.code), gt(discountCodes.timesRedeemed, 0)));
  return true;
}

/**
 * Cancela un pedido que sigue pendiente y devuelve su apartado, todo en una
 * transacción. false si el pedido ya no estaba pendiente (se pagó mientras).
 */
export async function cancelPendingOrder(database: TxRunner, orderId: string, now: Date = new Date()): Promise<boolean> {
  return database.transaction(async (tx) => {
    const [order] = await tx
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)
      .for('update');
    if (!order || order.status !== 'pending') return false;
    await tx
      .update(orders)
      .set({ status: 'cancelled', cancelledAt: now, updatedAt: now })
      .where(eq(orders.id, orderId));
    await releaseGiftHold(tx, orderId);
    return true;
  });
}

/**
 * Deja retenido un pedido cobrado cuyo código de regalo ya no estaba libre:
 * queda `cancelled` con `metadata.paymentHold` y el id del pago, sin entregar
 * nada. El equipo decide si reembolsa o entrega a mano.
 */
export async function holdOrderForReview(
  tx: Tx,
  order: Order,
  input: { paymentId?: string | null; now?: Date },
): Promise<Order> {
  const now = input.now ?? new Date();
  const paymentHold: PaymentHold = {
    reason: 'gift-code-unavailable',
    code: order.discountCode ?? '',
    paymentId: input.paymentId ?? order.externalPaymentIntentId ?? null,
    amount: order.totalAmount,
    at: now.toISOString(),
    late: order.status === 'cancelled',
  };
  const [held] = await tx
    .update(orders)
    .set({
      status: 'cancelled',
      cancelledAt: order.cancelledAt ?? now,
      externalPaymentIntentId: paymentHold.paymentId,
      updatedAt: now,
      metadata: { ...withoutGiftCodeHold(order.metadata), paymentHold },
    })
    .where(eq(orders.id, order.id))
    .returning();
  return held ?? order;
}

export type GiftPaymentOutcome =
  /** Se entrega. `code`/`row`: la tarjeta de regalo usada (para el remanente del saldo). */
  | { kind: 'deliver'; code: string | null; row: { value: string; expiresAt: Date | null } | null }
  /** Cobrado y retenido: la tarjeta ya no estaba libre. */
  | { kind: 'held'; order: Order };

/**
 * Resuelve la tarjeta de regalo de un pedido al confirmarse su pago (dentro de
 * la transacción de `fulfillOrder`, con el pedido bloqueado):
 * - apartada al crear el pedido → se entrega sin volver a consumirla;
 * - pedido viejo sin apartado, o pago tardío de un pedido cancelado → se
 *   consume ahora si sigue libre;
 * - si ya no está libre: un canje en $0 lanza `GiftCodeAlreadyRedeemedError`
 *   (el checkout cancela y responde 409); con cobro, el pedido queda retenido.
 */
export async function settleGiftCodeOnPayment(
  tx: Tx,
  order: Order,
  input: { paymentId?: string | null; now?: Date } = {},
): Promise<GiftPaymentOutcome> {
  const now = input.now ?? new Date();
  const settlement = giftCodeSettlement(order);
  if (settlement === 'none') return { kind: 'deliver', code: null, row: null };
  const code = normalizeHoldableCode(order.discountCode!);
  if (settlement === 'reserved') return { kind: 'deliver', code, row: await giftCodeRow(tx, code) };

  const row = await consumeGiftCode(tx, code, now);
  if (row) return { kind: 'deliver', code, row };
  if (order.status === 'pending' && Number(order.totalAmount) === 0) {
    throw new GiftCodeAlreadyRedeemedError(giftHoldUnavailableMessage(code, false));
  }
  return { kind: 'held', order: await holdOrderForReview(tx, order, { paymentId: input.paymentId, now }) };
}
