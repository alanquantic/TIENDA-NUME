/**
 * Desactivación de tarjetas de regalo cuando el pago que las compró se
 * reembolsa o se disputa (Mercado Pago: `refunded`, `charged_back`,
 * `in_mediation`).
 *
 * Se desactivan los códigos que emitió el pedido (saldo `giftBalances` y
 * agenda `giftCards`) que no se hayan gastado. Si un código de saldo ya se
 * gastó y dejó remanente, se sigue la cadena y se desactivan los remanentes
 * que sigan sin gastarse. Lo hecho queda en `metadata.giftRevocations` del
 * pedido y el equipo recibe un aviso interno (códigos enmascarados).
 *
 * Idempotente: cada aviso (pago + estado) se procesa una sola vez.
 */

import { and, eq } from 'drizzle-orm';
import { discountCodes, orders } from './db/schema';
import { giftBalanceRemainderOf, isGiftBalanceCode, issuedGiftBalances } from './gift-balance';
import { issuedGiftCards } from './gift-code';
import { paidOrderUsing, type Tx, type TxRunner } from './gift-hold';

export const REVOKING_PAYMENT_STATUSES = ['refunded', 'charged_back', 'in_mediation'] as const;
export type RevokingPaymentStatus = (typeof REVOKING_PAYMENT_STATUSES)[number];

export function isRevokingPaymentStatus(status: string): status is RevokingPaymentStatus {
  return (REVOKING_PAYMENT_STATUSES as readonly string[]).includes(status);
}

/** Tope de eslabones al seguir remanentes (nunca debería acercarse). */
const MAX_CHAIN = 50;

export type GiftRevocation = {
  /** `${paymentId}:${status}`: un aviso se aplica una sola vez. */
  key: string;
  status: string;
  paymentId: string;
  at: string;
  /** Códigos desactivados ahora (con su saldo; null en la tarjeta de la agenda). */
  deactivated: { code: string; amount: string | null }[];
  /** Códigos que ya estaban desactivados. */
  alreadyInactive: string[];
  /** Códigos ya gastados, con el pedido pagado que los usó y cuánto usó. */
  spent: { code: string; orderId: string; orderNumber: string; amount: string }[];
};

export function giftRevocationsOf(metadata: unknown): GiftRevocation[] {
  const list = (metadata as { giftRevocations?: unknown } | null)?.giftRevocations;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is GiftRevocation =>
      !!entry && typeof entry === 'object' && typeof (entry as GiftRevocation).key === 'string',
  );
}

export type RevokeResult =
  | {
      status: 'revoked';
      revocation: GiftRevocation;
      order: { id: string; number: string; customerFirstName: string | null; customerLastName: string | null; customerEmail: string; currency: string };
    }
  | { status: 'skipped'; reason: 'no-order' | 'other-payment' | 'other-mode' | 'no-gift-cards' | 'already-done' };

/**
 * Desactiva las tarjetas de regalo sin gastar de un pedido cuyo pago se
 * reembolsó o se disputó. Todo en una transacción, con el pedido bloqueado.
 * Solo actúa si el pago avisado es el que pagó el pedido (no, por ejemplo,
 * un segundo cobro duplicado que se reembolsó).
 */
export async function revokeGiftCardsForPayment(
  database: TxRunner,
  input: { orderId: string; paymentId: string; status: string; mode?: string; now?: Date },
): Promise<RevokeResult> {
  const now = input.now ?? new Date();
  return database.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).limit(1).for('update');
    if (!order) return { status: 'skipped', reason: 'no-order' } as const;
    if (order.externalPaymentIntentId !== input.paymentId) return { status: 'skipped', reason: 'other-payment' } as const;
    const orderMode =
      (order.metadata as { paymentMode?: string } | null)?.paymentMode === 'production' ? 'production' : 'sandbox';
    if (input.mode && input.mode !== orderMode) return { status: 'skipped', reason: 'other-mode' } as const;

    const key = `${input.paymentId}:${input.status}`;
    const previous = giftRevocationsOf(order.metadata);
    if (previous.some((entry) => entry.key === key)) return { status: 'skipped', reason: 'already-done' } as const;

    const codes = [
      ...issuedGiftBalances(order.metadata).map((entry) => entry.code),
      ...issuedGiftCards(order.metadata).map((entry) => entry.code),
    ];
    if (codes.length === 0) return { status: 'skipped', reason: 'no-gift-cards' } as const;

    const revocation: GiftRevocation = {
      key,
      status: input.status,
      paymentId: input.paymentId,
      at: now.toISOString(),
      deactivated: [],
      alreadyInactive: [],
      spent: [],
    };
    for (const code of codes) await revokeChain(tx, code, revocation);

    await tx
      .update(orders)
      .set({
        metadata: { ...((order.metadata ?? {}) as Record<string, unknown>), giftRevocations: [...previous, revocation] },
        updatedAt: now,
      })
      .where(eq(orders.id, order.id));

    return {
      status: 'revoked',
      revocation,
      order: {
        id: order.id,
        number: order.number,
        customerFirstName: order.customerFirstName,
        customerLastName: order.customerLastName,
        customerEmail: order.customerEmail,
        currency: order.currency,
      },
    } as const;
  });
}

/**
 * Un código: si ya lo gastó un pedido pagado, se anota y (saldo) se sigue con
 * su remanente; si no, se desactiva (aunque esté apartado por un pedido sin
 * pagar: ese pedido quedará retenido si se paga).
 */
async function revokeChain(tx: Tx, firstCode: string, revocation: GiftRevocation): Promise<void> {
  let code: string | null = firstCode;
  for (let step = 0; code && step < MAX_CHAIN; step++) {
    const spentBy = await paidOrderUsing(tx, code);
    if (!spentBy) {
      const [row] = await tx
        .update(discountCodes)
        .set({ isActive: false })
        .where(and(eq(discountCodes.code, code), eq(discountCodes.isActive, true)))
        .returning({ code: discountCodes.code, value: discountCodes.value });
      if (row) revocation.deactivated.push({ code, amount: isGiftBalanceCode(code) ? row.value : null });
      else revocation.alreadyInactive.push(code);
      return;
    }
    revocation.spent.push({ code, orderId: spentBy.id, orderNumber: spentBy.number, amount: spentBy.discountAmount });
    code = isGiftBalanceCode(code) ? (giftBalanceRemainderOf(spentBy.metadata)?.code ?? null) : null;
  }
}
