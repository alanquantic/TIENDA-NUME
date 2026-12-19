/**
 * Tarjeta de regalo · Agenda Numerológica 2027 (Navidad 2026).
 *
 * Quien regala compra el producto `tarjeta-de-regalo-agenda-2027` (agenda +
 * un envío estándar a México). Al pagarse, la tienda genera un código de canje
 * por unidad. Quien recibe el regalo lo canjea en /regalo/<código>: elige el
 * color, escribe su domicilio y no paga nada.
 *
 * El código vive en `discount_codes` (sin tablas nuevas) y se reconoce por su
 * formato. En el cobro NO se comporta como un cupón de porcentaje: cubre
 * exactamente UNA agenda a su precio vigente y deja el envío en $0.
 *
 * Sin dependencias de servidor: lo usan el cobro, los correos, la página de
 * canje y el formulario del checkout (cliente).
 */

import { AGENDA_2027_PRODUCT_ID } from './order-limits';

/** El producto se identifica por slug: se da de alta en el admin. No cambiarlo allá. */
export const GIFT_AGENDA_SLUG = 'tarjeta-de-regalo-agenda-2027';

/** Producto que se entrega al canjear. */
export const GIFT_REDEEM_PRODUCT_ID = AGENDA_2027_PRODUCT_ID;

/** Tope de tarjetas por pedido, aunque el admin lo deje vacío o más alto. */
export const GIFT_AGENDA_MAX_PER_ORDER = 5;

/** Los códigos se pueden canjear hasta el 31 de diciembre de 2027 (hora de CDMX). */
export const GIFT_CODE_EXPIRES_AT = new Date('2028-01-01T00:00:00-06:00');
export const GIFT_CODE_EXPIRES_LABEL = '31 de diciembre de 2027';

export const GIFT_CODE_PREFIX = 'TARJETA-';

/**
 * Sin vocales (ni Y): el código nunca forma palabras como "test" o "prueba",
 * que marcarían el canje de $0 como pedido de prueba. Sin 0, 1, O ni I para
 * que no se confundan al dictarlo.
 */
export const GIFT_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';
export const GIFT_CODE_GROUPS = 3;
export const GIFT_CODE_GROUP_LENGTH = 5;

const GROUP = `[${GIFT_CODE_ALPHABET}]{${GIFT_CODE_GROUP_LENGTH}}`;
const GIFT_CODE_RE = new RegExp(`^${GIFT_CODE_PREFIX}${GROUP}(?:-${GROUP}){${GIFT_CODE_GROUPS - 1}}$`);

/** Etiqueta que ve la analítica en lugar del código (es un secreto al portador). */
export const GIFT_CODE_ANALYTICS_LABEL = 'TARJETA-REGALO';

export function normalizeGiftCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Código de regalo (agenda o saldo) enmascarado para avisos internos y el
 * panel: conserva el prefijo y los últimos 4 caracteres. El código completo es
 * un secreto al portador.
 */
export function maskGiftCode(code: string): string {
  const upper = code.trim().toUpperCase();
  const dash = upper.indexOf('-');
  const prefix = dash >= 0 ? upper.slice(0, dash + 1) : '';
  let keep = 4;
  const body = [...upper.slice(prefix.length)]
    .reverse()
    .map((ch) => {
      if (ch === '-') return ch;
      if (keep > 0) {
        keep--;
        return ch;
      }
      return '•';
    })
    .reverse()
    .join('');
  return prefix + body;
}

export function isGiftCode(code: string | null | undefined): boolean {
  return !!code && GIFT_CODE_RE.test(normalizeGiftCode(code));
}

/** Arma un código a partir de una fuente de enteros uniformes en [0, max). */
export function buildGiftCode(randomInt: (max: number) => number): string {
  const groups: string[] = [];
  for (let g = 0; g < GIFT_CODE_GROUPS; g++) {
    let group = '';
    for (let i = 0; i < GIFT_CODE_GROUP_LENGTH; i++) {
      group += GIFT_CODE_ALPHABET[randomInt(GIFT_CODE_ALPHABET.length)];
    }
    groups.push(group);
  }
  return `${GIFT_CODE_PREFIX}${groups.join('-')}`;
}

/** Bits de azar de cada código (72 con el formato actual). */
export const GIFT_CODE_ENTROPY_BITS =
  GIFT_CODE_GROUPS * GIFT_CODE_GROUP_LENGTH * Math.log2(GIFT_CODE_ALPHABET.length);

/** Fila de `discount_codes` de un código recién emitido. */
export function giftCodeRow(code: string) {
  return {
    code,
    // Respaldo: si algo llegara a tratarlo como cupón normal, solo descuenta la agenda.
    type: 'percent' as const,
    value: '100.00',
    scope: 'product' as const,
    productId: GIFT_REDEEM_PRODUCT_ID,
    maxRedemptions: 1,
    isActive: true,
    expiresAt: GIFT_CODE_EXPIRES_AT,
  };
}

/** Unidades de tarjeta de regalo en un pedido. */
export function giftUnits(
  items: { productId: string | null; quantity: number }[],
  giftProductIds: ReadonlySet<string>,
): number {
  return items.reduce(
    (sum, item) => (item.productId && giftProductIds.has(item.productId) ? sum + item.quantity : sum),
    0,
  );
}

/** Tope por pedido de un producto, acotado si es la tarjeta de regalo. */
export function giftMaxPerOrder(slug: string, configured: number | null): number | null {
  if (slug !== GIFT_AGENDA_SLUG) return configured;
  return Math.min(configured ?? GIFT_AGENDA_MAX_PER_ORDER, GIFT_AGENDA_MAX_PER_ORDER);
}

export type GiftCodeProblem = 'invalid' | 'used' | 'expired';

export const GIFT_CODE_MESSAGES = {
  invalid: 'Este código de regalo no es válido. Revisa que esté completo.',
  used: 'Esta tarjeta de regalo ya se canjeó.',
  expired: 'Esta tarjeta de regalo venció.',
  needsAgenda: 'Tu tarjeta de regalo se canjea por una Agenda Numerológica 2027: agrégala a tu carrito.',
} as const;

/** Por qué un código no se puede canjear; null si está disponible. */
export function giftCodeProblem(
  row:
    | {
        isActive: boolean;
        expiresAt: Date | null;
        maxRedemptions: number | null;
        timesRedeemed: number;
      }
    | null
    | undefined,
  now: Date = new Date(),
): GiftCodeProblem | null {
  if (!row || !row.isActive) return 'invalid';
  if (row.timesRedeemed >= (row.maxRedemptions ?? 1)) return 'used';
  if (row.expiresAt && row.expiresAt.getTime() < now.getTime()) return 'expired';
  return null;
}

/**
 * Lo que cubre el código en un carrito: UNA agenda a su precio vigente (aunque
 * el carrito traiga dos, o haya vuelto a su precio regular). null si el carrito
 * no trae la agenda.
 */
export function giftCoverageMinor(
  lines: { productId: string; unitAmountMinor: number }[],
): number | null {
  const agendas = lines.filter((line) => line.productId === GIFT_REDEEM_PRODUCT_ID);
  if (agendas.length === 0) return null;
  return Math.max(...agendas.map((line) => line.unitAmountMinor));
}

/**
 * Envío de un canje: la tarjeta ya pagó el envío estándar (la tarifa más barata
 * disponible). Con una tarifa más cara solo se cobra la diferencia.
 */
export function giftShippingMinor(selectedMinor: number, optionsMinor: number[]): number {
  const standard = optionsMinor.length ? Math.min(...optionsMinor) : selectedMinor;
  return Math.max(0, selectedMinor - standard);
}

/** Canje sin cobro: el pedido se pagó completo con la tarjeta de regalo. */
export function isGiftRedemption(order: {
  discountCode: string | null;
  totalAmount: string | number;
}): boolean {
  return isGiftCode(order.discountCode) && Number(order.totalAmount) === 0;
}

/** Códigos guardados en `orders.metadata.giftCards` al pagarse la tarjeta. */
export type IssuedGiftCard = { code: string; issuedAt: string };

export function issuedGiftCards(metadata: unknown): IssuedGiftCard[] {
  const list = (metadata as { giftCards?: unknown } | null)?.giftCards;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is IssuedGiftCard =>
      !!entry && typeof entry === 'object' && isGiftCode((entry as { code?: unknown }).code as string),
  );
}

/** Página de la postal en el sitio principal; el código viaja en el fragmento (no llega al servidor). */
export const GIFT_POSTCARD_URL = 'https://www.numerologia-cotidiana.com/postal-de-navidad/';

export type GiftCardLinks = { code: string; redeemUrl: string; postcardUrl: string };

export function giftCardLinks(code: string, appUrl: string): GiftCardLinks {
  const normalized = normalizeGiftCode(code);
  return {
    code: normalized,
    redeemUrl: `${appUrl.replace(/\/+$/, '')}/regalo/${normalized}`,
    postcardUrl: `${GIFT_POSTCARD_URL}#regalo=${normalized}`,
  };
}

/** Dos canjes simultáneos del mismo código: el segundo no se entrega. */
export class GiftCodeAlreadyRedeemedError extends Error {
  constructor(message: string = GIFT_CODE_MESSAGES.used) {
    super(message);
    this.name = 'GiftCodeAlreadyRedeemedError';
  }
}
