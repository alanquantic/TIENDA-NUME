/**
 * Navidad 2026 en la tienda:
 *  - Tras el pago se invita a crear la postal de Navidad del sitio principal.
 *  - La ficha de la Agenda 2027 pregunta "¿Otra para regalar?" y lleva al
 *    paquete de 2 agendas, con el precio que tenga en ese momento.
 *
 * Los precios nunca se escriben aquí: salen del catálogo.
 */
import { AGENDAS_2_BUNDLE_ID } from './agenda-bundles';
import { toMinor } from './money';
import { AGENDA_2027_PRODUCT_ID } from './order-limits';

/** Postal de Navidad (sitio principal), con el origen marcado para la medición. */
export const POSTAL_NAVIDAD_URL =
  'https://www.numerologia-cotidiana.com/postal-de-navidad/?utm_source=tienda&utm_medium=referral&utm_campaign=navidad-2026';

/** Se ofrece hasta el Día de Reyes: 00:00 del 7 de enero de 2027, hora de la Ciudad de México. */
export const POSTAL_NAVIDAD_END_AT = '2027-01-07T00:00:00-06:00';

export function isPostalNavidadActive(now: Date = new Date()): boolean {
  return now.getTime() < Date.parse(POSTAL_NAVIDAD_END_AT);
}

/** Lo que la sugerencia necesita saber del paquete: lo da el catálogo (`listProducts`). */
export type GiftPairSource = {
  id: string;
  slug: string;
  currency: string;
  priceAmount: string;
  inStock: boolean;
};

export type GiftPairOffer = {
  href: string;
  currency: string;
  /** Precio vigente del paquete de 2 agendas. */
  priceAmount: string;
  /** Lo que sale cada agenda dentro del paquete, en centavos. */
  eachMinor: number;
};

/**
 * "¿Otra para regalar?": solo en la ficha de la Agenda 2027 y mientras el
 * paquete de 2 esté a la venta. El catálogo solo trae productos activos, así
 * que cuando el paquete se retira la sugerencia desaparece sola.
 */
export function giftPairOffer(
  productId: string,
  catalog: readonly GiftPairSource[],
): GiftPairOffer | null {
  if (productId !== AGENDA_2027_PRODUCT_ID) return null;
  const pack = catalog.find((item) => item.id === AGENDAS_2_BUNDLE_ID);
  if (!pack || !pack.inStock) return null;
  const priceMinor = toMinor(pack.priceAmount);
  if (!(priceMinor > 0)) return null;
  return {
    href: `/productos/${pack.slug}`,
    currency: pack.currency,
    priceAmount: pack.priceAmount,
    eachMinor: Math.round(priceMinor / 2),
  };
}
