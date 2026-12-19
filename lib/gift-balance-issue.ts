import { randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { discountCodes, products } from './db/schema';
import { fromMinorToDecimalString, toMinor } from './money';
import {
  GIFT_BALANCE_SLUG,
  buildGiftBalanceCode,
  giftBalanceCodeRow,
  giftBalanceExpiresAt,
  giftBalanceForPaidMinor,
  giftBalanceOfRow,
  giftBalanceRemainderExpiresAt,
  giftBalanceRemainderMinor,
  giftBalanceRemainderOf,
  type IssuedGiftBalance,
} from './gift-balance';
import type { Tx } from './gift-hold';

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
 * admite cupones) más la bonificación vigente en `bonusAt` (ver
 * `giftBalanceBonusAt`: la fecha del pedido, salvo en el pago tardío de un
 * pedido cancelado). La vigencia corre desde el pago (`now`).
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

/**
 * Emite el remanente de un código de saldo ya consumido por este pedido (al
 * apartarse al crear el pedido, o al pagarse si era un pedido viejo): un código
 * nuevo con lo que no se usó.
 *
 * - Una sola vez por pedido: si su metadata ya trae `giftBalanceRemainder`, se
 *   devuelve ese y no se emite otro.
 * - Vence cuando vencía el original (sin fecha, a 12 meses), pero nunca antes
 *   de 30 días desde que se emite.
 */
export async function issueGiftBalanceRemainder(
  tx: Tx,
  input: {
    code: string;
    row: { value: string; expiresAt: Date | null };
    usedAmount: string;
    now?: Date;
    /** Metadata del pedido, para no emitir dos veces. */
    metadata?: unknown;
  },
): Promise<IssuedGiftBalance | null> {
  const existing = giftBalanceRemainderOf(input.metadata);
  if (existing) return existing;

  const now = input.now ?? new Date();
  const remainderMinor = giftBalanceRemainderMinor(giftBalanceOfRow(input.row), toMinor(input.usedAmount));
  if (remainderMinor <= 0) return null;

  const expiresAt = giftBalanceRemainderExpiresAt(input.row.expiresAt, now);
  const code = await insertGiftBalanceCode(tx, remainderMinor, expiresAt);
  return {
    code,
    amount: fromMinorToDecimalString(remainderMinor),
    paid: null,
    expiresAt: expiresAt.toISOString(),
    issuedAt: now.toISOString(),
    from: input.code,
  };
}
