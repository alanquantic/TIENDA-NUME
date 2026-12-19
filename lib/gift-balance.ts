/**
 * Tarjeta de regalo Numerológica (saldo) · Navidad 2026.
 *
 * Quien regala compra el producto `tarjeta-de-regalo-numerologica` en uno de
 * sus montos ($250, $500, $1,000, $5,000 o $10,000). Al pagarse, la tienda
 * genera un código de saldo por unidad con una bonificación (15 % hasta la
 * fecha de fin): por $1,000 se reciben $1,150 de saldo.
 *
 * El código se escribe en el campo de cupón del checkout y paga cualquier
 * producto salvo la Agenda 2027 (física o digital), los paquetes, el libro y
 * las propias tarjetas de regalo. El envío no se paga con saldo.
 *
 * Cada código se usa UNA vez (el mismo candado atómico de las tarjetas de la
 * agenda). Si el pedido usa menos que el saldo, al pagarse se emite un código
 * nuevo por lo que sobró, con el mismo vencimiento. Así no hay saldos parciales
 * ni reservas que llevar.
 *
 * Sin dependencias de servidor: lo usan el cobro, los correos, el panel y el
 * formulario del checkout (cliente).
 */

import { AGENDA_BUNDLE_IDS } from './agenda-bundles';
import { AGENDA_2027_PRODUCT_ID, LIBRO_PRODUCT_ID } from './order-limits';
import {
  GIFT_AGENDA_SLUG,
  GIFT_CODE_ALPHABET,
  GIFT_CODE_GROUPS,
  GIFT_CODE_GROUP_LENGTH,
  giftMaxPerOrder,
} from './gift-code';
import { fromMinorToDecimalString, toMinor } from './money';

/** El producto se identifica por slug: se da de alta en el admin. No cambiarlo allá. */
export const GIFT_BALANCE_SLUG = 'tarjeta-de-regalo-numerologica';

/** Montos a la venta (variantes del producto), en centavos. Solo informativo: se cobra el precio de la variante. */
export const GIFT_BALANCE_AMOUNTS_MINOR: readonly number[] = [25_000, 50_000, 100_000, 500_000, 1_000_000];

/** Bonificación sobre lo pagado: 15 = por $1,000 se reciben $1,150 de saldo. */
export const GIFT_BALANCE_BONUS_PCT = 15;

/**
 * Hasta cuándo se bonifica. Se compara con la fecha en que se hizo el pedido
 * (un pago en OXXO que se acredita después conserva lo prometido), salvo en el
 * pago tardío de un pedido cancelado, que se compara con la fecha del pago.
 * Después, el saldo es igual a lo pagado. null = sin fecha de fin.
 */
export const GIFT_BALANCE_BONUS_UNTIL: string | null = '2027-01-07T00:00:00-06:00';
export const GIFT_BALANCE_BONUS_UNTIL_LABEL = '6 de enero de 2027';

/** Tope de tarjetas de saldo por pedido, aunque el admin lo deje vacío o más alto. */
export const GIFT_BALANCE_MAX_PER_ORDER = 3;

/** Vigencia de cada código, contada desde que se paga la tarjeta. */
export const GIFT_BALANCE_VALID_MONTHS = 12;

/** Vigencia mínima de un remanente, contada desde que se emite. */
export const GIFT_BALANCE_REMAINDER_MIN_DAYS = 30;

export const GIFT_BALANCE_CODE_PREFIX = 'SALDO-';

/** Etiqueta que ve la analítica (y los sistemas externos) en lugar del código: es un secreto al portador. */
export const GIFT_BALANCE_ANALYTICS_LABEL = 'TARJETA-SALDO';

// ───────────────────────────────────────────────────────────────
// Qué se puede pagar con saldo
// ───────────────────────────────────────────────────────────────

/** Por ID: la Agenda 2027 física, el libro y los paquetes de la agenda. */
export const GIFT_BALANCE_EXCLUDED_PRODUCT_IDS: ReadonlySet<string> = new Set([
  AGENDA_2027_PRODUCT_ID,
  LIBRO_PRODUCT_ID,
  ...AGENDA_BUNDLE_IDS,
]);

/** Por slug (por si el producto se vuelve a dar de alta con otro ID). */
export const GIFT_BALANCE_EXCLUDED_SLUGS: ReadonlySet<string> = new Set([
  'agenda-numerologica-2027',
  'agenda-numerologica-2027-digital-pdf',
  'libro-numerologia-cotidiana',
  GIFT_AGENDA_SLUG,
  GIFT_BALANCE_SLUG,
]);

/** Cualquier paquete y cualquier tarjeta de regalo, aunque se den de alta después. */
export const GIFT_BALANCE_EXCLUDED_SLUG_PREFIXES: readonly string[] = ['paquete-', 'tarjeta-de-regalo'];

/** Si el saldo puede pagar esta línea del carrito. */
export function acceptsGiftBalance(line: { productId: string; slug: string }): boolean {
  if (GIFT_BALANCE_EXCLUDED_PRODUCT_IDS.has(line.productId)) return false;
  if (GIFT_BALANCE_EXCLUDED_SLUGS.has(line.slug)) return false;
  return !GIFT_BALANCE_EXCLUDED_SLUG_PREFIXES.some((prefix) => line.slug.startsWith(prefix));
}

/** Monto del carrito que el saldo puede pagar (sin envío). */
export function giftBalanceBaseMinor(
  lines: { productId: string; slug: string; totalMinor: number }[],
): number {
  return lines.filter(acceptsGiftBalance).reduce((sum, line) => sum + line.totalMinor, 0);
}

/**
 * Lo que paga un código en un carrito: el saldo, hasta lo que sumen los
 * productos que acepta. null si el carrito no trae ninguno.
 */
export function giftBalanceCoverageMinor(
  lines: { productId: string; slug: string; totalMinor: number }[],
  balanceMinor: number,
): number | null {
  const base = giftBalanceBaseMinor(lines);
  if (base <= 0) return null;
  return Math.max(0, Math.min(balanceMinor, base));
}

/** Lo que sobra del saldo después de un pedido (se emite en un código nuevo). */
export function giftBalanceRemainderMinor(balanceMinor: number, usedMinor: number): number {
  return Math.max(0, balanceMinor - usedMinor);
}

// ───────────────────────────────────────────────────────────────
// Saldo, bonificación y vigencia
// ───────────────────────────────────────────────────────────────

/** Si la bonificación sigue vigente en ese momento. */
export function giftBalanceBonusActive(at: Date = new Date()): boolean {
  return GIFT_BALANCE_BONUS_UNTIL == null || at.getTime() < Date.parse(GIFT_BALANCE_BONUS_UNTIL);
}

/**
 * Fecha contra la que se compara la bonificación: la del pedido (un OXXO que
 * se acredita días después conserva lo prometido), salvo en el pago tardío de
 * un pedido ya cancelado, donde cuenta la fecha del pago.
 */
export function giftBalanceBonusAt(order: { status: string; createdAt: Date }, paidAt: Date): Date {
  return order.status === 'cancelled' ? paidAt : order.createdAt;
}

/** Saldo que recibe quien pagó `paidMinor` por una tarjeta (con bonificación si sigue vigente). */
export function giftBalanceForPaidMinor(paidMinor: number, at: Date = new Date()): number {
  if (paidMinor <= 0) return 0;
  if (!giftBalanceBonusActive(at)) return paidMinor;
  // En centavos enteros: $250 → $287.50, sin errores de coma flotante.
  return Math.round((paidMinor * (100 + GIFT_BALANCE_BONUS_PCT)) / 100);
}

/** Vencimiento de un código emitido en `issuedAt`. */
export function giftBalanceExpiresAt(issuedAt: Date): Date {
  const expires = new Date(issuedAt.getTime());
  expires.setUTCMonth(expires.getUTCMonth() + GIFT_BALANCE_VALID_MONTHS);
  return expires;
}

/**
 * Vencimiento del remanente: el del código original (sin fecha, a 12 meses),
 * pero nunca antes de 30 días desde que se emite.
 */
export function giftBalanceRemainderExpiresAt(originalExpiresAt: Date | null, issuedAt: Date): Date {
  const minimum = new Date(issuedAt.getTime() + GIFT_BALANCE_REMAINDER_MIN_DAYS * 24 * 60 * 60 * 1000);
  const expires = originalExpiresAt ?? giftBalanceExpiresAt(issuedAt);
  return expires.getTime() < minimum.getTime() ? minimum : expires;
}

const fmtExpiry = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'America/Mexico_City',
});

/** "19 de diciembre de 2027" (hora de CDMX). */
export function giftBalanceExpiryLabel(expiresAt: Date | string): string {
  return fmtExpiry.format(typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt);
}

// ───────────────────────────────────────────────────────────────
// Código
// ───────────────────────────────────────────────────────────────

const GROUP = `[${GIFT_CODE_ALPHABET}]{${GIFT_CODE_GROUP_LENGTH}}`;
const GIFT_BALANCE_CODE_RE = new RegExp(
  `^${GIFT_BALANCE_CODE_PREFIX}${GROUP}(?:-${GROUP}){${GIFT_CODE_GROUPS - 1}}$`,
);

export function normalizeGiftBalanceCode(code: string): string {
  return code.trim().toUpperCase();
}

export function isGiftBalanceCode(code: string | null | undefined): boolean {
  return !!code && GIFT_BALANCE_CODE_RE.test(normalizeGiftBalanceCode(code));
}

/**
 * Arma un código a partir de una fuente de enteros uniformes en [0, max). Mismo
 * alfabeto que las tarjetas de la agenda (sin vocales: nunca dice "test" ni
 * "prueba") y los mismos 72 bits de azar.
 */
export function buildGiftBalanceCode(randomInt: (max: number) => number): string {
  const groups: string[] = [];
  for (let g = 0; g < GIFT_CODE_GROUPS; g++) {
    let group = '';
    for (let i = 0; i < GIFT_CODE_GROUP_LENGTH; i++) {
      group += GIFT_CODE_ALPHABET[randomInt(GIFT_CODE_ALPHABET.length)];
    }
    groups.push(group);
  }
  return `${GIFT_BALANCE_CODE_PREFIX}${groups.join('-')}`;
}

/** Fila de `discount_codes` de un código de saldo recién emitido. */
export function giftBalanceCodeRow(code: string, balanceMinor: number, expiresAt: Date) {
  return {
    code,
    // El saldo es el monto fijo del código; el cobro lo reconoce por su formato
    // y solo lo aplica a los productos que acepta.
    type: 'fixed' as const,
    value: fromMinorToDecimalString(balanceMinor),
    scope: 'cart' as const,
    productId: null,
    maxRedemptions: 1,
    maxRedemptionsPerEmail: null,
    isActive: true,
    expiresAt,
  };
}

/** Saldo de un código, en centavos, a partir de su fila. */
export function giftBalanceOfRow(row: { value: string | number }): number {
  return toMinor(row.value);
}

export const GIFT_BALANCE_MESSAGES = {
  invalid: 'Este código de tarjeta de regalo no es válido. Revisa que esté completo.',
  used: 'Esta tarjeta de regalo ya se usó. Si te sobró saldo, búscalo en el correo de ese pedido: viene en un código nuevo.',
  expired: 'Esta tarjeta de regalo venció.',
  notInCart:
    'Tu tarjeta de regalo no aplica a los productos de tu carrito: no paga la Agenda 2027, los paquetes, el libro ni otras tarjetas de regalo.',
} as const;

/** Tope por pedido de un producto, acotado si es la tarjeta de saldo. */
export function giftBalanceMaxPerOrder(slug: string, configured: number | null): number | null {
  if (slug !== GIFT_BALANCE_SLUG) return configured;
  return Math.min(configured ?? GIFT_BALANCE_MAX_PER_ORDER, GIFT_BALANCE_MAX_PER_ORDER);
}

/** Tope por pedido de cualquier producto, acotado si es una de las dos tarjetas de regalo. */
export function giftCardsMaxPerOrder(slug: string, configured: number | null): number | null {
  return giftBalanceMaxPerOrder(slug, giftMaxPerOrder(slug, configured));
}

/** El pedido se pagó completo con saldo (no hubo cobro). */
export function isGiftBalanceRedemption(order: {
  discountCode: string | null;
  totalAmount: string | number;
}): boolean {
  return isGiftBalanceCode(order.discountCode) && Number(order.totalAmount) === 0;
}

// ───────────────────────────────────────────────────────────────
// Lo que queda guardado en el pedido
// ───────────────────────────────────────────────────────────────

/** Código de saldo emitido (compra de tarjeta o remanente), en `orders.metadata`. */
export type IssuedGiftBalance = {
  code: string;
  /** Saldo del código, decimal ("1150.00"). */
  amount: string;
  /** Lo que se pagó por la tarjeta ("1000.00"); en un remanente, null. */
  paid: string | null;
  expiresAt: string;
  issuedAt: string;
  /** Línea del pedido que lo originó (compra) o código del que sobró (remanente). */
  orderItemId?: string | null;
  from?: string | null;
};

function isIssuedGiftBalance(entry: unknown): entry is IssuedGiftBalance {
  if (!entry || typeof entry !== 'object') return false;
  const value = entry as Partial<IssuedGiftBalance>;
  return (
    isGiftBalanceCode(value.code) &&
    typeof value.amount === 'string' &&
    typeof value.expiresAt === 'string' &&
    typeof value.issuedAt === 'string'
  );
}

/** Códigos de saldo comprados en un pedido (`orders.metadata.giftBalances`). */
export function issuedGiftBalances(metadata: unknown): IssuedGiftBalance[] {
  const list = (metadata as { giftBalances?: unknown } | null)?.giftBalances;
  return Array.isArray(list) ? list.filter(isIssuedGiftBalance) : [];
}

/** Código nuevo con lo que sobró del saldo usado en un pedido (`orders.metadata.giftBalanceRemainder`). */
export function giftBalanceRemainderOf(metadata: unknown): IssuedGiftBalance | null {
  const entry = (metadata as { giftBalanceRemainder?: unknown } | null)?.giftBalanceRemainder;
  return isIssuedGiftBalance(entry) ? entry : null;
}

/** Lo que muestran el correo y la página de éxito de un código de saldo. */
export type GiftBalanceCard = { code: string; amount: string; expiresLabel: string };

export function giftBalanceCard(entry: IssuedGiftBalance): GiftBalanceCard {
  return {
    code: normalizeGiftBalanceCode(entry.code),
    amount: entry.amount,
    expiresLabel: giftBalanceExpiryLabel(entry.expiresAt),
  };
}
