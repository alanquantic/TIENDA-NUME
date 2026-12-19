import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from './db';
import { discountCodes, productVariants, products } from './db/schema';
import { effectivePrice } from './sale-price';
import { effectiveMaxPerOrder } from './order-limits';
import { variantImage } from './variant-image';
import {
  GIFT_REDEEM_PRODUCT_ID,
  giftCodeProblem,
  isGiftCode,
  normalizeGiftCode,
  type GiftCodeProblem,
} from './gift-code';
import type { CartItem } from './cart-store';

/** Una opción de la agenda (color) lista para ponerse en el carrito. */
export type GiftAgendaOption = Omit<CartItem, 'quantity'> & { inStock: boolean };

export type GiftRedemption =
  | { status: 'ready'; code: string; options: GiftAgendaOption[] }
  /** `unavailable`: el código sirve, pero la agenda no se puede entregar ahora. */
  | { status: GiftCodeProblem | 'unavailable' };

/** Revisa un código de regalo y, si se puede canjear, trae los colores de la agenda. */
export async function loadGiftRedemption(rawCode: string): Promise<GiftRedemption> {
  // Lo que no tiene el formato de un código ni siquiera llega a la base.
  if (!isGiftCode(rawCode)) return { status: 'invalid' };
  const code = normalizeGiftCode(rawCode);

  const [row] = await db.select().from(discountCodes).where(eq(discountCodes.code, code)).limit(1);
  const problem = giftCodeProblem(row);
  if (problem) return { status: problem };

  const [product] = await db
    .select()
    .from(products)
    .where(and(eq(products.id, GIFT_REDEEM_PRODUCT_ID), eq(products.status, 'active')))
    .limit(1);
  if (!product) return { status: 'unavailable' };

  const variants = await db
    .select()
    .from(productVariants)
    .where(eq(productVariants.productId, product.id))
    .orderBy(desc(productVariants.isDefault), asc(productVariants.name));

  const images = (product.images as string[]) ?? [];
  const options: GiftAgendaOption[] = variants.map((variant) => ({
    variantId: variant.id,
    productId: product.id,
    slug: product.slug,
    name: product.name,
    variantName: variant.name && variant.name !== 'Default' ? variant.name : null,
    // Solo para mostrar en el carrito: el cobro siempre se recalcula en el servidor.
    priceAmount: effectivePrice(variant).priceAmount,
    currency: product.currency,
    image:
      variantImage(product.slug, images, (variant.attributes as Record<string, string>) ?? {}) ??
      images[0] ??
      null,
    type: product.type,
    maxStock: product.type === 'physical' && variant.trackInventory ? variant.stock : null,
    maxPerOrder: effectiveMaxPerOrder(product.type, product.maxPerOrder, product.id),
    inStock: product.type === 'digital' || !variant.trackInventory || variant.stock > 0,
  }));

  if (!options.some((option) => option.inStock)) return { status: 'unavailable' };
  return { status: 'ready', code, options };
}
