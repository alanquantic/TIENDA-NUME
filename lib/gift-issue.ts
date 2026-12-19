import { randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { discountCodes, products } from './db/schema';
import {
  GIFT_AGENDA_SLUG,
  buildGiftCode,
  giftCodeRow,
  giftUnits,
  type IssuedGiftCard,
} from './gift-code';

/** Transacción de Drizzle (solo el tipo: este módulo no abre la conexión). */
type Tx = Parameters<Parameters<(typeof import('./db'))['db']['transaction']>[0]>[0];

const MAX_COLLISIONS = 5;

/** Código de canje con azar criptográfico (72 bits). */
export function generateGiftCode(): string {
  return buildGiftCode((max) => randomInt(max));
}

/**
 * Emite un código de canje por cada tarjeta de regalo del pedido. Se llama
 * dentro de la transacción que marca el pedido como pagado, que solo corre una
 * vez por pedido: los avisos repetidos de la pasarela no generan más códigos.
 * Además solo emite los que falten respecto a `alreadyIssued` (los que el
 * pedido ya trae guardados), así que repetir la llamada tampoco duplica.
 */
export async function issueGiftCodes(
  tx: Tx,
  items: { productId: string | null; quantity: number }[],
  alreadyIssued: IssuedGiftCard[] = [],
): Promise<IssuedGiftCard[]> {
  const productIds = [...new Set(items.map((item) => item.productId).filter((id): id is string => !!id))];
  if (productIds.length === 0) return alreadyIssued;

  const giftProducts = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(inArray(products.id, productIds), eq(products.slug, GIFT_AGENDA_SLUG)));
  const units = giftUnits(items, new Set(giftProducts.map((product) => product.id)));

  const issued = [...alreadyIssued];
  // Una colisión es prácticamente imposible; si ocurre, se genera otro código.
  for (let attempt = 0; issued.length < units && attempt < units + MAX_COLLISIONS; attempt++) {
    const [row] = await tx
      .insert(discountCodes)
      .values(giftCodeRow(generateGiftCode()))
      .onConflictDoNothing({ target: discountCodes.code })
      .returning({ code: discountCodes.code });
    if (row) issued.push({ code: row.code, issuedAt: new Date().toISOString() });
  }
  if (issued.length < units) {
    throw new Error('No se pudieron generar los códigos de la tarjeta de regalo.');
  }
  return issued;
}
