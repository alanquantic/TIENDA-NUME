import { COUPON_EXCLUDED_PRODUCT_IDS } from './order-limits';
import { GIFT_AGENDA_SLUG } from './gift-code';
import { GIFT_BALANCE_SLUG } from './gift-balance';

type CouponLine = { productId: string; slug: string; totalMinor: number };

/**
 * Si una línea del carrito puede recibir descuento de cupón. Quedan fuera los
 * productos excluidos por ID (libro, paquetes de la agenda) y las tarjetas de
 * regalo (agenda y saldo), que se reconocen por slug porque se dan de alta en
 * el admin.
 */
export function acceptsCoupons(line: Pick<CouponLine, 'productId' | 'slug'>): boolean {
  return (
    !COUPON_EXCLUDED_PRODUCT_IDS.has(line.productId) &&
    line.slug !== GIFT_AGENDA_SLUG &&
    line.slug !== GIFT_BALANCE_SLUG
  );
}

/** Línea de una tarjeta de regalo (agenda o saldo). */
export function isGiftCardLine(line: Pick<CouponLine, 'slug'>): boolean {
  return line.slug === GIFT_AGENDA_SLUG || line.slug === GIFT_BALANCE_SLUG;
}

/**
 * Subtotal que cuenta para alcanzar un mínimo (el de un cupón o el del envío
 * gratis): sin las tarjetas de regalo, que son dinero y no compra.
 */
export function thresholdSubtotalMinor(lines: Pick<CouponLine, 'slug' | 'totalMinor'>[]): number {
  return lines.filter((line) => !isGiftCardLine(line)).reduce((sum, line) => sum + line.totalMinor, 0);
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
