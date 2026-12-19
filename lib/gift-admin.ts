import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from './db';
import { discountCodes, orders } from './db/schema';
import { isGiftCode, issuedGiftCards } from './gift-code';
import {
  giftBalanceRemainderOf,
  isGiftBalanceCode,
  issuedGiftBalances,
} from './gift-balance';

/** Pedidos pendientes que tienen apartado alguno de estos códigos. */
async function pendingHoldsFor(codes: string[]): Promise<Map<string, { id: string; number: string }>> {
  if (codes.length === 0) return new Map();
  const rows = await db
    .select({ id: orders.id, number: orders.number, code: sql<string>`${orders.metadata}->'giftCodeHold'->>'code'` })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'pending'),
        inArray(sql<string>`${orders.metadata}->'giftCodeHold'->>'code'`, codes),
      ),
    );
  return new Map(rows.map((row) => [row.code, { id: row.id, number: row.number }]));
}

export type AdminGiftCard = {
  code: string;
  /** Apartada por un pedido que aún no se paga (se libera si se cancela). */
  heldBy: { id: string; number: string } | null;
  /** El código sigue activo en /admin/cupones (desactivarlo ahí cancela la tarjeta). */
  active: boolean;
  /** Pedido que la canjeó, si ya se usó. */
  redeemedBy: { id: string; number: string } | null;
};

/**
 * Lo que el panel muestra de las tarjetas de regalo de un pedido: las que se
 * compraron en él (con su estado) y, si el pedido es un canje, de qué compra
 * salió la tarjeta.
 */
export async function giftCardsForAdmin(order: {
  metadata: unknown;
  discountCode: string | null;
}): Promise<{ issued: AdminGiftCard[]; purchasedIn: { id: string; number: string } | null }> {
  const codes = issuedGiftCards(order.metadata).map((card) => card.code);

  const holds = await pendingHoldsFor(codes);
  const [rows, redemptions] = codes.length
    ? await Promise.all([
        db
          .select({ code: discountCodes.code, isActive: discountCodes.isActive })
          .from(discountCodes)
          .where(inArray(discountCodes.code, codes)),
        db
          .select({ id: orders.id, number: orders.number, code: orders.discountCode })
          .from(orders)
          .where(
            and(
              inArray(orders.discountCode, codes),
              inArray(orders.status, ['paid', 'fulfilled', 'partially_refunded', 'refunded']),
            ),
          ),
      ])
    : [[], []];

  const issued = codes.map((code) => {
    const redemption = redemptions.find((row) => row.code === code);
    return {
      code,
      heldBy: holds.get(code) ?? null,
      active: rows.find((row) => row.code === code)?.isActive ?? false,
      redeemedBy: redemption ? { id: redemption.id, number: redemption.number } : null,
    };
  });

  const [purchasedIn] = isGiftCode(order.discountCode)
    ? await db
        .select({ id: orders.id, number: orders.number })
        .from(orders)
        .where(sql`${orders.metadata}->'giftCards' @> ${JSON.stringify([{ code: order.discountCode }])}::jsonb`)
        .limit(1)
    : [];

  return { issued, purchasedIn: purchasedIn ?? null };
}

const PAID_STATUSES = ['paid', 'fulfilled', 'partially_refunded', 'refunded'] as const;

export type AdminGiftBalance = {
  code: string;
  /** Apartada por un pedido que aún no se paga (se libera si se cancela). */
  heldBy: { id: string; number: string } | null;
  /** Saldo del código ("1150.00"). */
  amount: string;
  /** Lo que se pagó por la tarjeta ("1000.00"). */
  paid: string | null;
  expiresAt: string;
  /** El código sigue activo en /admin/cupones (desactivarlo ahí cancela el saldo). */
  active: boolean;
  /** Pedido que usó el saldo, cuánto usó y el código nuevo con lo que sobró. */
  redeemedBy: {
    id: string;
    number: string;
    used: string;
    remainder: { code: string; amount: string } | null;
  } | null;
};

export type AdminGiftBalanceUse = {
  code: string;
  /** Lo que pagó el saldo en este pedido. */
  used: string;
  /** Pedido donde se compró la tarjeta, o del que sobró este saldo. */
  origin: { id: string; number: string; kind: 'purchase' | 'remainder' } | null;
  /** Código nuevo con lo que sobró en este pedido. */
  remainder: { code: string; amount: string; expiresAt: string } | null;
};

/**
 * Lo que el panel muestra de las tarjetas de saldo de un pedido: los códigos
 * que se compraron en él (saldo, si se usaron, dónde y qué sobró) y, si el
 * pedido se pagó con saldo, de dónde salió el código y qué remanente se emitió.
 */
export async function giftBalancesForAdmin(order: {
  metadata: unknown;
  discountCode: string | null;
  discountAmount: string;
}): Promise<{ issued: AdminGiftBalance[]; usedHere: AdminGiftBalanceUse | null }> {
  const entries = issuedGiftBalances(order.metadata);
  const codes = entries.map((entry) => entry.code);
  const holds = await pendingHoldsFor(codes);

  const [rows, redemptions] = codes.length
    ? await Promise.all([
        db
          .select({ code: discountCodes.code, isActive: discountCodes.isActive })
          .from(discountCodes)
          .where(inArray(discountCodes.code, codes)),
        db
          .select({
            id: orders.id,
            number: orders.number,
            code: orders.discountCode,
            discountAmount: orders.discountAmount,
            metadata: orders.metadata,
          })
          .from(orders)
          .where(and(inArray(orders.discountCode, codes), inArray(orders.status, [...PAID_STATUSES]))),
      ])
    : [[], []];

  const issued = entries.map((entry): AdminGiftBalance => {
    const redemption = redemptions.find((row) => row.code === entry.code);
    const remainder = redemption ? giftBalanceRemainderOf(redemption.metadata) : null;
    return {
      code: entry.code,
      heldBy: holds.get(entry.code) ?? null,
      amount: entry.amount,
      paid: entry.paid,
      expiresAt: entry.expiresAt,
      active: rows.find((row) => row.code === entry.code)?.isActive ?? false,
      redeemedBy: redemption
        ? {
            id: redemption.id,
            number: redemption.number,
            used: redemption.discountAmount,
            remainder: remainder ? { code: remainder.code, amount: remainder.amount } : null,
          }
        : null,
    };
  });

  let usedHere: AdminGiftBalanceUse | null = null;
  if (order.discountCode && isGiftBalanceCode(order.discountCode)) {
    const code = order.discountCode;
    const [origin] = await db
      .select({ id: orders.id, number: orders.number, metadata: orders.metadata })
      .from(orders)
      .where(
        or(
          sql`${orders.metadata}->'giftBalances' @> ${JSON.stringify([{ code }])}::jsonb`,
          sql`${orders.metadata}->'giftBalanceRemainder'->>'code' = ${code}`,
        ),
      )
      .limit(1);
    const remainder = giftBalanceRemainderOf(order.metadata);
    usedHere = {
      code,
      used: order.discountAmount,
      origin: origin
        ? {
            id: origin.id,
            number: origin.number,
            kind: issuedGiftBalances(origin.metadata).some((entry) => entry.code === code)
              ? 'purchase'
              : 'remainder',
          }
        : null,
      remainder: remainder
        ? { code: remainder.code, amount: remainder.amount, expiresAt: remainder.expiresAt }
        : null,
    };
  }

  return { issued, usedHere };
}
