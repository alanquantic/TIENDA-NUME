import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { discountCodes, orders } from './db/schema';
import { isGiftCode, issuedGiftCards } from './gift-code';

export type AdminGiftCard = {
  code: string;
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
