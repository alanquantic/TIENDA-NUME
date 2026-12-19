import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { config } from './config';
import { discountCodes, orders, products, productVariants } from './db/schema';
import { toMinor } from './money';
import { getShippingOptions, resolveShippingRate } from './shipping';
import { effectivePrice } from './sale-price';
import { effectiveMaxPerOrder } from './order-limits';
import { visibleVariantName } from './variant-name';
import { couponBaseMinor, thresholdSubtotalMinor } from './coupon-base';
import type { CheckoutInput } from './validation';
import { askNumerathumTrialDiscount } from './numerathum-trial-discount';
import {
  TRIAL_DISCOUNT_MESSAGES,
  isTrialDiscountCode,
  trialDiscountMinor,
  trialDiscountRejection,
} from './trial-discount';
import {
  GIFT_CODE_MESSAGES,
  giftCodeProblem,
  giftCoverageMinor,
  giftShippingMinor,
  isGiftCode,
} from './gift-code';
import { GIFT_HOLD_MESSAGES, giftCodeAvailability, pendingHolderOf } from './gift-hold';
import {
  GIFT_BALANCE_MESSAGES,
  giftBalanceCoverageMinor,
  giftBalanceOfRow,
  giftCardsMaxPerOrder,
  isGiftBalanceCode,
} from './gift-balance';

export type PricedLine = {
  productId: string;
  variantId: string;
  slug: string;
  name: string;
  variantName: string | null;
  /** Atributos de la variante (p. ej. { color: 'morado' }) — snapshot de catálogo. */
  variantAttributes: Record<string, unknown>;
  sku: string | null;
  type: 'digital' | 'physical';
  image: string | null;
  unitAmountMinor: number;
  quantity: number;
  totalMinor: number;
};

export type Quote = {
  lines: PricedLine[];
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  discountCode: string | null;
  shippingMinor: number;
  shippingMethod: string | null;
  taxMinor: number;
  totalMinor: number;
  requiresShipping: boolean;
};

export class PricingError extends Error {}

type CartItemInput = CheckoutInput['items'][number];

/**
 * Precio de las líneas del carrito desde la BD: valida existencia, estado,
 * stock y límite por pedido. Base de `priceCart` y de la vista previa de cupón.
 */
export async function priceLines(items: CartItemInput[]): Promise<{
  lines: PricedLine[];
  subtotalMinor: number;
  requiresShipping: boolean;
  currency: string | null;
}> {
  const variantIds = items.map((i) => i.variantId);

  const rows = await db
    .select({
      variantId: productVariants.id,
      variantName: productVariants.name,
      variantAttributes: productVariants.attributes,
      sku: productVariants.sku,
      priceAmount: productVariants.priceAmount,
      salePriceAmount: productVariants.salePriceAmount,
      saleStartsAt: productVariants.saleStartsAt,
      saleEndsAt: productVariants.saleEndsAt,
      stock: productVariants.stock,
      trackInventory: productVariants.trackInventory,
      productId: products.id,
      slug: products.slug,
      name: products.name,
      type: products.type,
      status: products.status,
      currency: products.currency,
      images: products.images,
      maxPerOrder: products.maxPerOrder,
    })
    .from(productVariants)
    .innerJoin(products, eq(productVariants.productId, products.id))
    .where(inArray(productVariants.id, variantIds));

  const byVariant = new Map(rows.map((r) => [r.variantId, r]));

  const lines: PricedLine[] = [];
  let subtotalMinor = 0;
  let requiresShipping = false;
  let currency: string | null = null;

  for (const item of items) {
    const row = byVariant.get(item.variantId);
    if (!row) throw new PricingError(`La variante ${item.variantId} no existe.`);
    if (row.status !== 'active') {
      throw new PricingError(`"${row.name}" ya no está disponible.`);
    }

    currency ??= row.currency;
    if (currency !== row.currency) {
      throw new PricingError('El carrito mezcla monedas distintas.');
    }

    if (row.type === 'physical' && row.trackInventory && row.stock < item.quantity) {
      throw new PricingError(
        `Stock insuficiente de "${row.name}" (disponible: ${row.stock}).`,
      );
    }

    // Precio vigente al momento de pagar (oferta si está dentro de sus fechas).
    const unit = toMinor(effectivePrice(row).priceAmount);
    const total = unit * item.quantity;
    subtotalMinor += total;
    if (row.type === 'physical') requiresShipping = true;

    const images = (row.images as string[]) ?? [];
    lines.push({
      productId: row.productId,
      variantId: row.variantId,
      slug: row.slug,
      name: row.name,
      variantName: visibleVariantName(row.variantName),
      variantAttributes: (row.variantAttributes as Record<string, unknown>) ?? {},
      sku: row.sku,
      type: row.type,
      image: images[0] ?? null,
      unitAmountMinor: unit,
      quantity: item.quantity,
      totalMinor: total,
    });
  }

  // Límite de unidades por pedido (agregado por PRODUCTO, no por variante:
  // así no se burla el tope comprando 1 de cada variante).
  const qtyByProduct = new Map<string, number>();
  for (const line of lines) {
    qtyByProduct.set(line.productId, (qtyByProduct.get(line.productId) ?? 0) + line.quantity);
  }
  for (const [productId, qty] of qtyByProduct) {
    const row = rows.find((r) => r.productId === productId);
    // Físicos: tope fijo por pedido (1, o el propio del producto) aunque la BD diga otra cosa.
    // Las tarjetas de regalo traen su propio tope, aunque el admin lo deje vacío.
    const max = row
      ? giftCardsMaxPerOrder(row.slug, effectiveMaxPerOrder(row.type, row.maxPerOrder, productId))
      : null;
    if (max != null && qty > max) {
      throw new PricingError(
        `Solo puedes comprar ${max} ${max === 1 ? 'unidad' : 'unidades'} de "${row?.name}" por pedido.`,
      );
    }
  }

  return { lines, subtotalMinor, requiresShipping, currency };
}

/**
 * Fuente de verdad de precios. NUNCA se confía en montos del cliente: se
 * recalcula todo desde la BD. Valida existencia, estado y stock.
 */
export async function priceCart(input: CheckoutInput): Promise<Quote> {
  const { lines, subtotalMinor, requiresShipping, currency } = await priceLines(input.items);

  // Descuento
  let discountMinor = 0;
  let discountCode: string | null = null;
  let coversStandardShipping = false;
  if (input.discountCode) {
    const applied = await applyDiscount(input.discountCode, lines, input.email);
    discountMinor = applied.amountMinor;
    discountCode = applied.code;
    coversStandardShipping = applied.freeShipping;
  }

  const taxableBase = Math.max(0, subtotalMinor - discountMinor);

  // Envío (solo si hay físicos y se eligió tarifa). El envío gratis por monto
  // no cuenta las tarjetas de regalo del carrito.
  const freeShippingBaseMinor = thresholdSubtotalMinor(lines);
  let shippingMinor = 0;
  let shippingMethod: string | null = null;
  const shippingCountry = input.shippingAddress?.country ?? null;
  if (requiresShipping && shippingCountry?.toUpperCase() !== 'MX') {
    throw new PricingError('Por el momento, los productos físicos solo se envían dentro de México.');
  }
  if (requiresShipping && input.shippingRateId) {
    const rate = await resolveShippingRate(input.shippingRateId, shippingCountry, freeShippingBaseMinor);
    if (!rate) throw new PricingError('El método de envío seleccionado no es válido.');
    shippingMinor = rate.amountMinor;
    shippingMethod = rate.name;
    // Tarjeta de regalo: el envío estándar ya está pagado. Si hubiera una
    // tarifa más cara y se elige, solo se cobra la diferencia.
    if (coversStandardShipping && shippingMinor > 0) {
      const options = await getShippingOptions(shippingCountry, freeShippingBaseMinor);
      shippingMinor = giftShippingMinor(shippingMinor, options.map((option) => option.amountMinor));
    }
  } else if (requiresShipping && !input.shippingRateId) {
    throw new PricingError('Falta seleccionar un método de envío.');
  }

  // Sin impuestos.
  const taxMinor = 0;

  const totalMinor = taxableBase + shippingMinor;

  return {
    lines,
    currency: currency ?? config.currency,
    subtotalMinor,
    discountMinor,
    discountCode,
    shippingMinor,
    shippingMethod,
    taxMinor,
    totalMinor,
    requiresShipping,
  };
}

/**
 * Vista previa de un cupón para el botón "Aplicar" del checkout. Usa la misma
 * validación que el cobro; lanza PricingError con el motivo si no aplica.
 */
export async function previewDiscount(
  items: CartItemInput[],
  code: string,
  email?: string | null,
): Promise<AppliedDiscount> {
  const { lines } = await priceLines(items);
  return applyDiscount(code, lines, email);
}

export type AppliedDiscount = {
  code: string;
  amountMinor: number;
  /** El código también cubre el envío estándar (tarjeta de regalo). */
  freeShipping: boolean;
  /** Tarjeta de saldo: el saldo completo del código (lo que sobre se emite en un código nuevo). */
  balanceMinor?: number;
};

/** Veces que un correo ya usó el cupón en pedidos pagados. */
async function redemptionsByEmail(code: string, email: string): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(orders)
    .where(
      and(
        eq(orders.discountCode, code),
        sql`lower(${orders.customerEmail}) = ${email.trim().toLowerCase()}`,
        inArray(orders.status, ['paid', 'fulfilled', 'partially_refunded']),
      ),
    );
  return n;
}

async function applyDiscount(
  code: string,
  lines: PricedLine[],
  email?: string | null,
): Promise<AppliedDiscount> {
  const normalized = code.trim().toUpperCase();
  if (isGiftCode(normalized)) return applyGiftCode(normalized, lines, email);
  if (isGiftBalanceCode(normalized)) return applyGiftBalance(normalized, lines, email);
  const [row] = await db
    .select()
    .from(discountCodes)
    .where(and(eq(discountCodes.code, normalized), eq(discountCodes.isActive, true)))
    .limit(1);

  if (!row && isTrialDiscountCode(normalized)) return applyTrialDiscount(normalized, lines, email);
  if (!row) throw new PricingError('El cupón no es válido.');
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
    throw new PricingError('El cupón expiró.');
  }
  if (row.maxRedemptions != null && row.timesRedeemed >= row.maxRedemptions) {
    throw new PricingError('El cupón alcanzó su límite de usos.');
  }
  // Sin correo (vista previa antes de escribirlo) no se puede revisar; el cobro
  // siempre lo trae y ahí se vuelve a validar.
  if (row.maxRedemptionsPerEmail != null && email?.trim()) {
    const used = await redemptionsByEmail(normalized, email);
    if (used >= row.maxRedemptionsPerEmail) {
      throw new PricingError(
        row.maxRedemptionsPerEmail === 1
          ? 'Ya usaste este cupón con este correo.'
          : `Este cupón se puede usar ${row.maxRedemptionsPerEmail} veces por correo y ya llegaste al límite.`,
      );
    }
  }
  // El mínimo se evalúa contra el subtotal del carrito sin las tarjetas de
  // regalo (que no se pueden usar para alcanzarlo).
  if (row.minSubtotal && thresholdSubtotalMinor(lines) < toMinor(row.minSubtotal)) {
    throw new PricingError('El subtotal no alcanza el mínimo del cupón.');
  }

  // Base sobre la que aplica: todo el carrito, o solo las líneas del producto.
  // Los productos excluidos de cupones (p. ej. el libro o la tarjeta de regalo)
  // nunca entran en la base.
  if (row.scope === 'product' && !row.productId) {
    throw new PricingError('El cupón no está configurado correctamente.');
  }
  const baseMinor = couponBaseMinor(lines, row);
  if (baseMinor === 0) {
    throw new PricingError('El cupón no aplica a los productos de tu carrito.');
  }

  let amountMinor = 0;
  if (row.type === 'percent') {
    amountMinor = Math.round((baseMinor * parseFloat(row.value)) / 100);
  } else {
    amountMinor = toMinor(row.value);
  }
  // Nunca descuenta más que su base (ni deja el total negativo).
  amountMinor = Math.min(amountMinor, baseMinor);
  return { code: normalized, amountMinor, freeShipping: false };
}

/**
 * Código de una tarjeta de regalo: cubre UNA Agenda 2027 a su precio vigente y
 * el envío estándar. Lo demás del carrito (otra agenda, otros productos, la
 * propia tarjeta de regalo) se paga normal.
 */
/**
 * Una tarjeta de regalo con sus usos agotados puede estar solo apartada por un
 * pedido pendiente: se avisa distinto, y si el pedido es del mismo correo vale
 * (el checkout le pasa el apartado al pedido nuevo).
 */
async function giftCodeRowStatus(code: string, email?: string | null) {
  const [row] = await db.select().from(discountCodes).where(eq(discountCodes.code, code)).limit(1);
  const holder = row && giftCodeProblem(row) === 'used' ? await pendingHolderOf(db, code) : null;
  return { row, problem: giftCodeAvailability(row, holder?.customerEmail ?? null, email) };
}

async function applyGiftCode(code: string, lines: PricedLine[], email?: string | null): Promise<AppliedDiscount> {
  const { problem } = await giftCodeRowStatus(code, email);
  if (problem === 'held') throw new PricingError(GIFT_HOLD_MESSAGES.held);
  if (problem) throw new PricingError(GIFT_CODE_MESSAGES[problem]);
  const amountMinor = giftCoverageMinor(lines);
  if (amountMinor == null) throw new PricingError(GIFT_CODE_MESSAGES.needsAgenda);
  return { code, amountMinor, freeShipping: true };
}

/**
 * Código de una tarjeta de saldo: paga, hasta su saldo, los productos que lo
 * aceptan (no la Agenda 2027, los paquetes, el libro ni las tarjetas de regalo).
 * El envío y lo demás del carrito se pagan normal.
 */
async function applyGiftBalance(code: string, lines: PricedLine[], email?: string | null): Promise<AppliedDiscount> {
  const { row, problem } = await giftCodeRowStatus(code, email);
  if (problem === 'held') throw new PricingError(GIFT_HOLD_MESSAGES.held);
  if (problem || !row) throw new PricingError(GIFT_BALANCE_MESSAGES[problem ?? 'invalid']);
  const balanceMinor = giftBalanceOfRow(row);
  const amountMinor = giftBalanceCoverageMinor(lines, balanceMinor);
  if (amountMinor == null) throw new PricingError(GIFT_BALANCE_MESSAGES.notInCart);
  return { code, amountMinor, freeShipping: false, balanceMinor };
}

/**
 * Código personal de la prueba de Numerathum: Numerathum dice si vale para este
 * correo y la tienda descuenta el porcentaje solo al Oráculo 365.
 */
async function applyTrialDiscount(
  code: string,
  lines: PricedLine[],
  email?: string | null,
): Promise<AppliedDiscount> {
  if (!email?.trim()) throw new PricingError(TRIAL_DISCOUNT_MESSAGES.needsEmail);
  const answer = await askNumerathumTrialDiscount(code, email);
  if (!answer) throw new PricingError(TRIAL_DISCOUNT_MESSAGES.unavailable);
  if (!answer.valid) throw new PricingError(trialDiscountRejection(answer.reason));
  const amountMinor = trialDiscountMinor(lines, answer.percent);
  if (amountMinor === 0) throw new PricingError(TRIAL_DISCOUNT_MESSAGES.notInCart);
  return { code, amountMinor, freeShipping: false };
}
