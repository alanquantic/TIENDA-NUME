import { randomInt } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { discountCodes, products } from './db/schema';
import { fromMinorToDecimalString, toMinor } from './money';
import {
  GIFT_BALANCE_SLUG,
  buildGiftBalanceCode,
  giftBalanceCodeRow,
  giftBalanceExpiresAt,
  giftBalanceForPaidMinor,
  giftBalanceOfRow,
  giftBalanceRemainderMinor,
  type IssuedGiftBalance,
} from './gift-balance';

/** Transacción de Drizzle (solo el tipo: este módulo no abre la conexión). */
type Tx = Parameters<Parameters<(typeof import('./db'))['db']['transaction']>[0]>[0];

const MAX_COLLISIONS = 5;

/** Código de saldo con azar criptográfico (72 bits). */
export function generateGiftBalanceCode(): string {
  return buildGiftBalanceCode((max) => randomInt(max));
}

/** Inserta un código de saldo; reintenta si (casi imposible) el código ya existiera. */
async function insertGiftBalanceCode(tx: Tx, balanceMinor: number, expiresAt: Date): Promise<string> {
  for (let attempt = 0; attempt <= MAX_COLLISIONS; attempt++) {
    const [row] = await tx
      .insert(discountCodes)
      .values(giftBalanceCodeRow(generateGiftBalanceCode(), balanceMinor, expiresAt))
      .onConflictDoNothing({ target: discountCodes.code })
      .returning({ code: discountCodes.code });
    if (row) return row.code;
  }
  throw new Error('No se pudo generar el código de la tarjeta de regalo.');
}

type BalanceItem = { id: string; productId: string | null; quantity: number; unitAmount: string };

/**
 * Emite un código de saldo por cada tarjeta de saldo del pedido. Se llama dentro
 * de la transacción que marca el pedido como pagado, que solo corre una vez por
 * pedido. Además solo emite los que falten por línea respecto a `alreadyIssued`.
 *
 * El saldo sale del precio cobrado por la línea (el de su variante, que no
 * admite cupones) más la bonificación vigente cuando se hizo el pedido
 * (`bonusAt`: un pago en OXXO que se acredita después conserva lo prometido).
 * La vigencia corre desde el pago (`now`).
 */
export async function issueGiftBalances(
  tx: Tx,
  items: BalanceItem[],
  alreadyIssued: IssuedGiftBalance[] = [],
  now: Date = new Date(),
  bonusAt: Date = now,
): Promise<IssuedGiftBalance[]> {
  const productIds = [...new Set(items.map((item) => item.productId).filter((id): id is string => !!id))];
  if (productIds.length === 0) return alreadyIssued;

  const balanceProducts = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(inArray(products.id, productIds), eq(products.slug, GIFT_BALANCE_SLUG)));
  const balanceIds = new Set(balanceProducts.map((product) => product.id));
  if (balanceIds.size === 0) return alreadyIssued;

  const issued = [...alreadyIssued];
  const expiresAt = giftBalanceExpiresAt(now);
  for (const item of items) {
    if (!item.productId || !balanceIds.has(item.productId)) continue;
    const paidMinor = toMinor(item.unitAmount);
    const balanceMinor = giftBalanceForPaidMinor(paidMinor, bonusAt);
    if (balanceMinor <= 0) {
      // Una variante en $0 no genera saldo (sería un regalo de la tienda): se avisa y se sigue.
      console.error(`[saldo] la línea ${item.id} trae una tarjeta de saldo sin precio; no se emitió código`);
      continue;
    }
    const missing = item.quantity - issued.filter((entry) => entry.orderItemId === item.id).length;
    for (let unit = 0; unit < missing; unit++) {
      const code = await insertGiftBalanceCode(tx, balanceMinor, expiresAt);
      issued.push({
        code,
        amount: fromMinorToDecimalString(balanceMinor),
        paid: fromMinorToDecimalString(paidMinor),
        expiresAt: expiresAt.toISOString(),
        issuedAt: now.toISOString(),
        orderItemId: item.id,
      });
    }
  }
  return issued;
}

export type GiftBalanceRedemption =
  /** El código quedó usado por este pedido; `remainder` es el código nuevo con lo que sobró. */
  | { status: 'redeemed'; remainder: IssuedGiftBalance | null }
  /** Otro pedido lo usó primero, o se desactivó antes de confirmarse el pago. */
  | { status: 'conflict' };

/**
 * Marca el código de saldo como usado por este pedido (solo si sigue libre y
 * activo: es atómico, dos pedidos a la vez no lo usan los dos) y emite el
 * remanente con el mismo vencimiento que el original.
 */
export async function redeemGiftBalance(
  tx: Tx,
  order: { discountCode: string; discountAmount: string },
  now: Date = new Date(),
): Promise<GiftBalanceRedemption> {
  const [row] = await tx
    .update(discountCodes)
    .set({ timesRedeemed: sql`${discountCodes.timesRedeemed} + 1` })
    .where(
      and(
        eq(discountCodes.code, order.discountCode),
        eq(discountCodes.isActive, true),
        sql`${discountCodes.timesRedeemed} < coalesce(${discountCodes.maxRedemptions}, 1)`,
      ),
    )
    .returning({ value: discountCodes.value, expiresAt: discountCodes.expiresAt });
  if (!row) return { status: 'conflict' };

  const remainderMinor = giftBalanceRemainderMinor(giftBalanceOfRow(row), toMinor(order.discountAmount));
  if (remainderMinor <= 0) return { status: 'redeemed', remainder: null };

  // El remanente vence cuando vencía el original (sin fecha, a 12 meses de hoy).
  const expiresAt = row.expiresAt ?? giftBalanceExpiresAt(now);
  const code = await insertGiftBalanceCode(tx, remainderMinor, expiresAt);
  return {
    status: 'redeemed',
    remainder: {
      code,
      amount: fromMinorToDecimalString(remainderMinor),
      paid: null,
      expiresAt: expiresAt.toISOString(),
      issuedAt: now.toISOString(),
      from: order.discountCode,
    },
  };
}
