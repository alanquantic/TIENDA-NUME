import 'server-only';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { orderItems, orders } from '../db/schema';
import { config } from '../config';
import { fulfillOrder } from '../fulfillment';
import { fromMinorToDecimalString } from '../money';
import { priceLines } from '../pricing';
import { buildReportMetas } from '../report-metas';
import type { OrderActor } from '../external-purchase';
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
  // Precio y disponibilidad desde la BD (lanza PricingError si algo no cuadra).
  const priced = await priceLines(input.items);
  const physical = priced.lines.find((line) => line.type === 'physical');
  if (physical) {
    throw new OfficeOrderError(
      `"${physical.name}" es un producto físico: las ventas de oficina solo admiten productos digitales.`,
    );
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

  const number = generateOrderNumber();
  const [order] = await db
    .insert(orders)
    .values({
      number,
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
        officePayment: {
          method: input.paymentMethod,
          reference: input.paymentReference || null,
        },
      },
    })
    .returning();

  await db.insert(orderItems).values(
    built.map(({ line, metas }) => ({
      orderId: order.id,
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

  const detail = {
    number,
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

  try {
    await fulfillOrder(order.id, { paymentIntentId: `OFICINA-${number}` });
  } catch (err) {
    // El pedido queda en 'pending' y se puede revisar en /admin/pedidos.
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
