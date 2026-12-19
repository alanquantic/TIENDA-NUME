import { COUPON_EXCLUDED_PRODUCT_IDS } from './order-limits';
import { GIFT_AGENDA_SLUG } from './gift-code';

type CouponLine = { productId: string; slug: string; totalMinor: number };

/**
 * Si una línea del carrito puede recibir descuento de cupón. Quedan fuera los
 * productos excluidos por ID (libro, paquetes de la agenda) y la tarjeta de
 * regalo, que se reconoce por slug porque se da de alta en el admin.
 */
export function acceptsCoupons(line: Pick<CouponLine, 'productId' | 'slug'>): boolean {
  return !COUPON_EXCLUDED_PRODUCT_IDS.has(line.productId) && line.slug !== GIFT_AGENDA_SLUG;
}

/** Monto sobre el que aplica un cupón: todo el carrito o solo las líneas de su producto. */
export function couponBaseMinor(
  lines: CouponLine[],
  coupon: { scope: 'cart' | 'product'; productId: string | null },
): number {
  return lines
    .filter(acceptsCoupons)
    .filter((line) => coupon.scope !== 'product' || line.productId === coupon.productId)
    .reduce((sum, line) => sum + line.totalMinor, 0);
}
