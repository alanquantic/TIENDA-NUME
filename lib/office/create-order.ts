import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { orderItems, orders } from '../db/schema';
import { config } from '../config';
import { fulfillOrder } from '../fulfillment';
import { fromMinorToDecimalString } from '../money';
import { priceLines } from '../pricing';
import { buildReportMetas } from '../report-metas';
import type { OrderActor } from '../external-purchase';
import { MEMBERSHIP_SLUGS } from '../product-groups';
import { logAdminAction } from './audit';
import { OfficeOrderError, officeAmounts, type OfficeOrderInput } from './order-input';

function generateOrderNumber(): string {
  const stamp = Date.now().toString(36);
  const rand = randomBytes(2).toString('hex');
  return `NUME-${(stamp + rand).toUpperCase()}`;
}

/**
 * Registra una venta hecha en oficina. Crea el pedido como si fuera una compra
 * en línea y lo pasa por el MISMO fulfillment: activación en Arithmax /
 * Numerathum / membresías, reportes, Monday, correo de confirmación y métricas.
 *
 * Se distingue por `provider = 'manual'` y `metadata.origin = 'office'`, con el
 * admin que la registró en `metadata.createdBy`.
 */
export async function createOfficeOrder(
  input: OfficeOrderInput,
  actor: OrderActor,
): Promise<{ orderId: string; number: string; status: string }> {
  const requestHash = input.requestId
    ? createHash('sha256').update(JSON.stringify(input)).digest('hex')
    : null;
  const previousOrder = async (client: Pick<typeof db, 'select'>) => {
    if (!input.requestId) return undefined;
    const [existing] = await client.select().from(orders).where(eq(orders.id, input.requestId)).limit(1);
    if (!existing) return undefined;
    const metadata = existing.metadata as { origin?: string; createdBy?: OrderActor; officeRequestHash?: string };
    if (metadata.origin !== 'office' || metadata.createdBy?.id !== actor.id || metadata.officeRequestHash !== requestHash) {
      throw new OfficeOrderError('La solicitud corresponde a otra venta. Abre un formulario nuevo.');
    }
    return existing;
  };
  const previous = await previousOrder(db);
  if (previous) return completeOfficeOrder(previous, actor);

  // Precio y disponibilidad desde la BD (lanza PricingError si algo no cuadra).
  const priced = await priceLines(input.items);
  const physical = priced.lines.find((line) => line.type === 'physical');
  if (physical) {
    throw new OfficeOrderError(
      `"${physical.name}" es un producto físico: las ventas de oficina solo admiten productos digitales.`,
    );
  }
  const membershipQuantity = priced.lines
    .filter((line) => (MEMBERSHIP_SLUGS as readonly string[]).includes(line.slug))
    .reduce((quantity, line) => quantity + line.quantity, 0);
  if (membershipQuantity > 1) {
    throw new OfficeOrderError('Registra una sola membresía por venta.');
  }

  // Todos los reportes generados necesitan sus datos (en línea se capturan en el checkout).
  const built = priced.lines.map((line) => ({ line, ...buildReportMetas(line, input.reports) }));
  const missing = built.flatMap(({ line, missing }) => missing.map((m) => ({ ...m, product: line.name })));
  if (missing.length) {
    const first = missing[0];
    throw new OfficeOrderError(
      `Faltan los datos ${first.field === 'partner' ? 'de la pareja' : 'de la persona'} para "${first.label}" (${first.product}).`,
    );
  }

  const { totalMinor, discountMinor } = officeAmounts(
    priced.subtotalMinor,
    input.paymentMethod,
    input.chargedAmount,
  );

  const { order, created } = await db.transaction(async (tx) => {
    const [createdOrder] = await tx
      .insert(orders)
      .values({
        id: input.requestId,
        number: generateOrderNumber(),
        customerEmail: input.email.trim().toLowerCase(),
        customerFirstName: input.firstName,
        customerLastName: input.lastName,
        customerPhone: input.phone,
        customerBirthDate: input.birthDate ? input.birthDate : null,
        status: 'pending',
        provider: 'manual',
        currency: priced.currency ?? config.currency,
        subtotalAmount: fromMinorToDecimalString(priced.subtotalMinor),
        discountAmount: fromMinorToDecimalString(discountMinor),
        totalAmount: fromMinorToDecimalString(totalMinor),
        requiresShipping: false,
        note: input.note || null,
        metadata: {
          origin: 'office',
          createdBy: actor,
          ...(requestHash ? { officeRequestHash: requestHash } : {}),
          officePayment: {
            method: input.paymentMethod,
            reference: input.paymentReference || null,
          },
        },
      })
      .onConflictDoNothing({ target: orders.id })
      .returning();

    if (!createdOrder) {
      const existing = await previousOrder(tx);
      if (!existing) throw new Error('No se pudo recuperar la venta de oficina.');
      return { order: existing, created: false };
    }

    await tx.insert(orderItems).values(
      built.map(({ line, metas }) => ({
        orderId: createdOrder.id,
        productId: line.productId,
        variantId: line.variantId,
        name: line.name,
        variantName: line.variantName,
        sku: line.sku,
        type: line.type,
        unitAmount: fromMinorToDecimalString(line.unitAmountMinor),
        quantity: line.quantity,
        totalAmount: fromMinorToDecimalString(line.totalMinor),
        metadata: metas.length ? { reports: metas } : {},
      })),
    );
    return { order: createdOrder, created: true };
  });

  if (!created) return completeOfficeOrder(order, actor);

  const detail = {
    number: order.number,
    paymentMethod: input.paymentMethod,
    paymentReference: input.paymentReference || null,
    subtotalAmount: fromMinorToDecimalString(priced.subtotalMinor),
    totalAmount: fromMinorToDecimalString(totalMinor),
    items: priced.lines.map((line) => ({
      name: line.name,
      variantName: line.variantName,
      quantity: line.quantity,
    })),
  };

  await logAdminAction({
    actor,
    action: 'office_order.create',
    status: 'ok',
    customerEmail: order.customerEmail,
    orderId: order.id,
    detail,
  });

  return completeOfficeOrder(order, actor);
}

async function completeOfficeOrder(order: typeof orders.$inferSelect, actor: OrderActor) {
  const { number } = order;
  if (order.status !== 'pending') return { orderId: order.id, number, status: order.status };
  try {
    await fulfillOrder(order.id, { paymentIntentId: `OFICINA-${number}` });
  } catch (err) {
    await logAdminAction({
      actor,
      action: 'office_order.create',
      status: 'error',
      customerEmail: order.customerEmail,
      orderId: order.id,
      detail: { number, stage: 'fulfillment', error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }

  const [final] = await db
    .select({ status: orders.status })
    .from(orders)
    .where(eq(orders.id, order.id))
    .limit(1);
  return { orderId: order.id, number, status: final?.status ?? 'paid' };
}
