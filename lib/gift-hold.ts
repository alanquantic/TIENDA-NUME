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
 * - Si se paga un pedido que ya no tiene el apartado (pago tardío, o el cliente
 *   reintentó con otro pedido), se intenta consumir de nuevo. Un pago gana
 *   contra un apartado sin pagar. Si la tarjeta la usó un pedido pagado, o se
 *   desactivó o venció, el pedido NO se entrega: queda retenido
 *   (ver `lib/payment-hold.ts`).
 *
 * Mismo cliente, segundo intento: si el código lo tiene apartado otro pedido
 * pendiente del MISMO correo, el apartado pasa al pedido nuevo en lugar de
 * rechazarlo. Cada traspaso queda anotado en los dos pedidos
 * (`metadata.giftHoldTransfers`).
 */

import { and, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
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
import {
  holdOrderForReview,
  latePaymentPastGrace,
  type GiftCodeProblemAtPayment,
  type OrderRef,
} from './payment-hold';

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

export const GIFT_HOLD_MESSAGES = {
  held:
    'Esta tarjeta de regalo está apartada en otro pedido que todavía no se paga. Si ese pedido es tuyo, escribe el mismo correo y vuelve a aplicarla. Si no se paga, se libera sola en una o dos horas; si se eligió pagar en OXXO o por transferencia, hasta dos días después de que venza la ficha.',
} as const;

/**
 * Traspaso de un apartado entre dos pedidos, guardado en los dos
 * (`metadata.giftHoldTransfers`):
 * - `retry`: el mismo cliente volvió a intentar la compra con otro pedido.
 * - `paid-first`: se pagó un pedido que había perdido el apartado, y se lo
 *   quitó al pedido que lo tenía y seguía sin pagar.
 */
export type GiftHoldTransfer = {
  code: string;
  at: string;
  reason: 'retry' | 'paid-first';
  from: OrderRef;
  to: OrderRef;
};

export function giftHoldTransfersOf(metadata: unknown): GiftHoldTransfer[] {
  const list = (metadata as { giftHoldTransfers?: unknown } | null)?.giftHoldTransfers;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is GiftHoldTransfer =>
      !!entry &&
      typeof entry === 'object' &&
      typeof (entry as GiftHoldTransfer).code === 'string' &&
      typeof (entry as GiftHoldTransfer).from?.id === 'string' &&
      typeof (entry as GiftHoldTransfer).to?.id === 'string',
  );
}

/** Metadata con el traspaso agregado a su lista. */
export function withGiftHoldTransfer(metadata: unknown, transfer: GiftHoldTransfer): Record<string, unknown> {
  const base = (metadata ?? {}) as Record<string, unknown>;
  return { ...base, giftHoldTransfers: [...giftHoldTransfersOf(base), transfer] };
}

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

/** Fila de un código: saldo, vencimiento y si sigue activo. */
export type GiftCodeInfo = { value: string; expiresAt: Date | null; isActive: boolean };

export async function giftCodeRow(tx: Tx, code: string): Promise<GiftCodeInfo | null> {
  const [row] = await tx
    .select({ value: discountCodes.value, expiresAt: discountCodes.expiresAt, isActive: discountCodes.isActive })
    .from(discountCodes)
    .where(eq(discountCodes.code, code))
    .limit(1);
  return row ?? null;
}

function expired(row: { expiresAt: Date | null }, now: Date): boolean {
  return !!row.expiresAt && row.expiresAt.getTime() <= now.getTime();
}

export type PendingHolder = { id: string; number: string; customerEmail: string; metadata: unknown };

/** Pedido pendiente (sin pagar) que tiene apartado el código. */
export async function pendingHolderOf(
  tx: Pick<Tx, 'select'>,
  code: string,
  opts: { lock?: boolean; excludeOrderId?: string } = {},
): Promise<PendingHolder | null> {
  const query = tx
    .select({
      id: orders.id,
      number: orders.number,
      customerEmail: orders.customerEmail,
      metadata: orders.metadata,
    })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'pending'),
        sql`${orders.metadata}->'giftCodeHold'->>'code' = ${code}`,
        opts.excludeOrderId ? ne(orders.id, opts.excludeOrderId) : undefined,
      ),
    )
    .limit(1);
  const [row] = opts.lock ? await query.for('update') : await query;
  return row ?? null;
}

/** Estados de un pedido que sí gastó su código (se pagó; después pudo reembolsarse). */
export const SPENT_ORDER_STATUSES = ['paid', 'fulfilled', 'partially_refunded', 'refunded'] as const;

/** Pedido pagado que usó el código (para enlazarlo como rival o seguir la cadena del saldo). */
export async function paidOrderUsing(
  tx: Pick<Tx, 'select'>,
  code: string,
  excludeOrderId?: string,
): Promise<{ id: string; number: string; discountAmount: string; metadata: unknown } | null> {
  const [row] = await tx
    .select({
      id: orders.id,
      number: orders.number,
      discountAmount: orders.discountAmount,
      metadata: orders.metadata,
    })
    .from(orders)
    .where(
      and(
        eq(orders.discountCode, code),
        inArray(orders.status, [...SPENT_ORDER_STATUSES]),
        excludeOrderId ? ne(orders.id, excludeOrderId) : undefined,
      ),
    )
    .limit(1);
  return row ?? null;
}

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Le quita el apartado a un pedido pendiente y deja anotado a dónde pasó. */
async function moveHoldAway(tx: Tx, holder: PendingHolder, transfer: GiftHoldTransfer, now: Date): Promise<void> {
  await tx
    .update(orders)
    .set({ metadata: withGiftHoldTransfer(withoutGiftCodeHold(holder.metadata), transfer), updatedAt: now })
    .where(eq(orders.id, holder.id));
}

export type CheckoutHold =
  | { status: 'held'; hold: GiftCodeHold; transfer: GiftHoldTransfer | null }
  | { status: 'unavailable'; heldElsewhere: boolean };

/**
 * Aparta el código para un pedido que se está creando. Llamar en la misma
 * transacción que inserta el pedido y guardar `hold` (y `transfer`, si lo hay)
 * en su metadata.
 */
export async function holdGiftCodeForCheckout(
  tx: Tx,
  input: { code: string; email: string; order: OrderRef; now?: Date },
): Promise<CheckoutHold> {
  const now = input.now ?? new Date();
  const code = normalizeHoldableCode(input.code);
  const hold = { code, heldAt: now.toISOString() };
  if (await consumeGiftCode(tx, code, now)) return { status: 'held', hold, transfer: null };

  const holder = await pendingHolderOf(tx, code, { lock: true });
  if (!holder) return { status: 'unavailable', heldElsewhere: false };
  if (!sameEmail(holder.customerEmail, input.email)) return { status: 'unavailable', heldElsewhere: true };

  // El mismo cliente lo intenta de nuevo: el apartado pasa al pedido nuevo
  // (sin consumir otra vez), siempre que el código siga activo y vigente.
  const row = await giftCodeRow(tx, code);
  if (!row?.isActive || expired(row, now)) return { status: 'unavailable', heldElsewhere: false };
  const transfer: GiftHoldTransfer = {
    code,
    at: now.toISOString(),
    reason: 'retry',
    from: { id: holder.id, number: holder.number },
    to: input.order,
  };
  await moveHoldAway(tx, holder, transfer, now);
  return { status: 'held', hold, transfer };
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

export type GiftPaymentOutcome =
  /**
   * Se entrega. `code`/`row`: la tarjeta de regalo usada (para el remanente
   * del saldo). `transfer`: el apartado que se le quitó a un pedido sin pagar.
   */
  | {
      kind: 'deliver';
      code: string | null;
      row: { value: string; expiresAt: Date | null } | null;
      transfer: GiftHoldTransfer | null;
    }
  /** Cobrado y retenido para revisión. */
  | { kind: 'held'; order: Order };

/**
 * Decide, al confirmarse el pago de un pedido (dentro de la transacción de
 * `fulfillOrder`, con el pedido bloqueado), si se entrega o queda retenido:
 *
 * - Pago tardío de un pedido cancelado hace más de 7 días → retenido.
 * - Tarjeta apartada al crear el pedido → se entrega sin volver a consumirla,
 *   salvo que la hayan desactivado (por ejemplo, se reembolsó su compra).
 * - Pedido viejo sin apartado, o pago tardío cuyo apartado se devolvió → se
 *   consume ahora si sigue libre. Si no:
 *   - la tiene apartada un pedido que sigue sin pagar → el pago gana: se le
 *     quita el apartado y este pedido se entrega (el uso ya estaba contado);
 *   - la usó un pedido pagado, o se desactivó o venció → retenido;
 *   - un canje en $0 lanza `GiftCodeAlreadyRedeemedError` (el checkout
 *     cancela y responde 409).
 */
export async function settleGiftCodeOnPayment(
  tx: Tx,
  order: Order,
  input: { paymentId?: string | null; now?: Date } = {},
): Promise<GiftPaymentOutcome> {
  const now = input.now ?? new Date();
  const hold = async (
    extra: { code?: string | null; codeProblem?: GiftCodeProblemAtPayment; rivalOrder?: OrderRef | null } & {
      reason?: 'gift-code-unavailable' | 'late-payment';
    },
  ): Promise<GiftPaymentOutcome> => {
    // El apartado que tuviera el pedido se devuelve antes de retenerlo.
    await releaseGiftHold(tx, order.id);
    const [fresh] = await tx.select().from(orders).where(eq(orders.id, order.id)).limit(1);
    return {
      kind: 'held',
      order: await holdOrderForReview(tx, fresh ?? order, {
        reason: extra.reason ?? 'gift-code-unavailable',
        paymentId: input.paymentId,
        now,
        code: extra.code ?? null,
        codeProblem: extra.codeProblem ?? null,
        rivalOrder: extra.rivalOrder ?? null,
      }),
    };
  };

  if (latePaymentPastGrace(order, now)) {
    return hold({ reason: 'late-payment', code: isHoldableCode(order.discountCode) ? normalizeHoldableCode(order.discountCode) : null });
  }

  const settlement = giftCodeSettlement(order);
  if (settlement === 'none') return { kind: 'deliver', code: null, row: null, transfer: null };
  const code = normalizeHoldableCode(order.discountCode!);

  if (settlement === 'reserved') {
    const row = await giftCodeRow(tx, code);
    if (!row?.isActive) return hold({ code, codeProblem: 'inactive' });
    return { kind: 'deliver', code, row, transfer: null };
  }

  const consumed = await consumeGiftCode(tx, code, now);
  if (consumed) return { kind: 'deliver', code, row: consumed, transfer: null };

  if (order.status === 'pending' && Number(order.totalAmount) === 0) {
    throw new GiftCodeAlreadyRedeemedError(giftHoldUnavailableMessage(code, false));
  }

  const row = await giftCodeRow(tx, code);
  if (!row?.isActive) return hold({ code, codeProblem: 'inactive' });
  if (expired(row, now)) return hold({ code, codeProblem: 'expired' });

  // Un pago gana contra un apartado sin pagar: el uso ya está contado, solo
  // cambia de pedido.
  const holder = await pendingHolderOf(tx, code, { lock: true, excludeOrderId: order.id });
  if (holder) {
    const transfer: GiftHoldTransfer = {
      code,
      at: now.toISOString(),
      reason: 'paid-first',
      from: { id: holder.id, number: holder.number },
      to: { id: order.id, number: order.number },
    };
    await moveHoldAway(tx, holder, transfer, now);
    return { kind: 'deliver', code, row, transfer };
  }

  const rival = await paidOrderUsing(tx, code, order.id);
  return hold({ code, codeProblem: 'used', rivalOrder: rival ? { id: rival.id, number: rival.number } : null });
}
