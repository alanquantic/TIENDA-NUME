import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { config } from './config';
import { adminHref } from './admin-path';
import { initialMondayJobs, syncMondayOrder } from './monday/sync';
import { cartForOrder, cartRecoveryUrl, markCartNotified, markCartPurchased } from './abandoned-carts';
import { sendOrderConfirmation, sendOrderFailed, sendOrderHeldNotification, sendOrderNotification } from './email';
import type { EmailAddress, OrderEmailData } from './email-templates';
import { isTestPayment } from './payments/test-payment';
import { isProtectedUrl, pdfPasswordFor } from './protected-files';
import { buildPurchaseEvent, storedMetaContext } from './meta-capi';
import { sendMetaEvents } from './meta-capi-send';
import { isReportGeneratorConfigured, submitReport } from './report-generator';
import { reportEngineForKey, type ReportEngine, type ReportKey } from './report-catalog';
import {
  GROUP_EMAIL_NOTE,
  groupForProduct,
  hasExternalHook,
  type ProductGroup,
} from './product-groups';
import {
  notifyExternalPurchase,
  type ExternalHookKind,
  type ItemLike,
} from './external-hooks';
import { orderOriginOf, type OrderActor } from './external-purchase';
import { logAdminAction } from './office/audit';
import { officeSystemFor } from './office/systems';
import { giftCardLinks, isGiftRedemption, issuedGiftCards } from './gift-code';
import { issueGiftCodes } from './gift-issue';
import {
  giftBalanceBonusAt,
  giftBalanceCard,
  isGiftBalanceCode,
  isGiftBalanceRedemption,
  issuedGiftBalances,
  type IssuedGiftBalance,
} from './gift-balance';
import { issueGiftBalanceRemainder, issueGiftBalances } from './gift-balance-issue';
import {
  giftCodeHoldOf,
  settleGiftCodeOnPayment,
  withGiftHoldTransfer,
  withoutGiftCodeHold,
} from './gift-hold';
import { acceptsPayment, paymentHoldOf, paymentHoldReasonText } from './payment-hold';
import {
  adminAuditLog,
  categories,
  digitalAssets,
  discountCodes,
  downloadGrants,
  generatedReports,
  orderItems,
  orders,
  productVariants,
  products,
  type Order,
  type OrderItem,
} from './db/schema';

type ReportMeta = {
  key: ReportKey;
  kind?: 'generated' | 'static';
  engine?: ReportEngine;
  label?: string;
  person?: { name: string; birthDate: string } | null;
  partner?: { name: string; birthDate: string } | null;
  variant?: string | null;
};

type StoredReportInput = {
  kind: 'generated' | 'static';
  engine: ReportEngine;
  person: ReportMeta['person'];
  partner: ReportMeta['partner'];
  variant: string | null;
  instance: string;
  jobId?: string | null;
  previewUrl?: string | null;
  jsonUrl?: string | null;
};

function reportMetasOf(metadata: unknown): ReportMeta[] {
  const meta = metadata as { report?: ReportMeta; reports?: ReportMeta[] } | null;
  if (meta?.reports?.length) return meta.reports;
  if (meta?.report) return [meta.report];
  return [];
}

async function generateReportsForOrder(
  orderId: string,
  items: { id: string; name: string; metadata: unknown }[],
): Promise<{ reportLinks: { name: string; url: string }[]; pendingAiReports: { name: string }[] }> {
  const reportLinks: { name: string; url: string }[] = [];
  const pendingAiReports: { name: string }[] = [];

  for (const item of items) {
    for (const meta of reportMetasOf(item.metadata)) {
      const displayName = meta.label ?? item.name;
      const instance = item.id.replace(/-/g, '').slice(0, 12);
      const engine = meta.engine ?? reportEngineForKey(meta.key);
      const storedInput: StoredReportInput = {
        kind: meta.kind ?? 'generated',
        engine,
        person: meta.person ?? null,
        partner: meta.partner ?? null,
        variant: meta.variant ?? null,
        instance,
      };

      await db
        .insert(generatedReports)
        .values({
          orderId,
          orderItemId: item.id,
          reportKey: meta.key,
          productName: displayName,
          status: 'pending',
          input: storedInput,
        })
        .onConflictDoNothing({
          target: [
            generatedReports.orderId,
            generatedReports.orderItemId,
            generatedReports.reportKey,
          ],
        });

      const whereReport = and(
        eq(generatedReports.orderId, orderId),
        eq(generatedReports.orderItemId, item.id),
        eq(generatedReports.reportKey, meta.key),
      );
      const [existingRow] = await db
        .select({ id: generatedReports.id })
        .from(generatedReports)
        .where(whereReport)
        .limit(1);

      if (!isReportGeneratorConfigured()) {
        await db
          .update(generatedReports)
          .set({ status: 'skipped', error: 'Generador no configurado', updatedAt: new Date() })
          .where(whereReport);
        continue;
      }

      try {
        const result = await submitReport({
          orderId,
          report: meta.key,
          variant: meta.variant ?? undefined,
          person: meta.person ?? undefined,
          partner: meta.partner ?? undefined,
          instance,
          notify: existingRow ? { reportRowId: existingRow.id } : undefined,
        });

        if (result.mode === 'legacy') {
          await db
            .update(generatedReports)
            .set({ status: 'ready', url: result.url, error: null, updatedAt: new Date() })
            .where(whereReport);
          reportLinks.push({ name: displayName, url: result.url });
          continue;
        }

        pendingAiReports.push({ name: displayName });
        await db
          .update(generatedReports)
          .set({
            status: result.status,
            error: null,
            input: { ...storedInput, jobId: result.jobId },
            updatedAt: new Date(),
          })
          .where(whereReport);
      } catch (error) {
        console.error(`[reportes] fallo ${meta.key} del pedido ${orderId}:`, error);
        await db
          .update(generatedReports)
          .set({ status: 'error', error: String(error), updatedAt: new Date() })
          .where(whereReport);
      }
    }
  }

  return { reportLinks, pendingAiReports };
}

type ProductInfo = { slug: string; categorySlug: string | null };

async function productInfoFor(
  items: { productId: string | null }[],
): Promise<Map<string, ProductInfo>> {
  const ids = [...new Set(items.map((item) => item.productId).filter((value): value is string => !!value))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: products.id, slug: products.slug, categorySlug: categories.slug })
    .from(products)
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .where(inArray(products.id, ids));
  return new Map(rows.map((row) => [row.id, { slug: row.slug, categorySlug: row.categorySlug }]));
}

type FulfillMeta = {
  paymentIntentId?: string | null;
  customerId?: string | null;
  /**
   * El aviso viene de un pago confirmado con la pasarela: si el pedido ya se
   * había cancelado (el pago llegó tarde), también se procesa.
   */
  latePayment?: boolean;
};

export async function fulfillOrder(orderId: string, meta: FulfillMeta = {}): Promise<void> {
  const result = await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)
      .for('update');

    if (!order) throw new Error(`Pedido ${orderId} no encontrado`);
    // Pendiente, o cancelado con un pago confirmado que llegó tarde (y que no
    // quedó ya retenido por un aviso anterior).
    if (!acceptsPayment(order, { latePayment: meta.latePayment })) {
      return null;
    }
    const now = new Date();

    // Decide si se entrega o queda retenido: pago tardío fuera de margen, o
    // tarjeta de regalo (agenda o saldo) que ya no está libre. Casi siempre la
    // tarjeta quedó apartada al crear el pedido y ya está consumida; un pedido
    // sin apartado la consume ahora (y un pago gana contra un apartado sin
    // pagar). Ver `settleGiftCodeOnPayment`.
    const gift = await settleGiftCodeOnPayment(tx, order, { paymentId: meta.paymentIntentId, now });
    if (gift.kind === 'held') {
      const hold = paymentHoldOf(gift.order.metadata);
      console.error(
        `[retenido] el pedido ${order.number} se cobró y no se entregó: ${hold ? paymentHoldReasonText(hold) : 'sin motivo'}`,
      );
      const heldItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
      return { kind: 'held' as const, held: gift.order, items: heldItems };
    }

    // Se usa la fila YA actualizada (status 'paid', paidAt) para el correo y los
    // avisos externos: la leída arriba todavía dice 'pending'.
    const [paidOrder] = await tx
      .update(orders)
      .set({
        status: 'paid',
        paidAt: now,
        // Un pago tardío revive el pedido cancelado.
        cancelledAt: null,
        externalPaymentIntentId: meta.paymentIntentId ?? order.externalPaymentIntentId,
        externalCustomerId: meta.customerId ?? order.externalCustomerId,
        updatedAt: now,
      })
      .where(eq(orders.id, orderId))
      .returning();

    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));

    // Tarjetas de regalo: un código de canje por unidad, emitido en la misma
    // transacción que marca el pago. Un aviso repetido de la pasarela ya no
    // encuentra el pedido en 'pending' y no vuelve a pasar por aquí.
    const giftCards = await issueGiftCodes(tx, items, issuedGiftCards(paidOrder.metadata));
    // Tarjetas de saldo: igual, un código por unidad con su saldo (y bonificación).
    const paidAt = paidOrder.paidAt ?? new Date();
    // La bonificación se compara con la fecha del pedido, salvo en un pago
    // tardío de un pedido cancelado (`order` aún trae el estado anterior).
    const giftBalances = await issueGiftBalances(
      tx,
      items,
      issuedGiftBalances(paidOrder.metadata),
      paidAt,
      giftBalanceBonusAt(order, paidAt),
    );

    // Saldo: lo que no se usó sale en un código nuevo con el mismo vencimiento.
    const giftBalanceRemainder: IssuedGiftBalance | null =
      gift.code && gift.row && isGiftBalanceCode(gift.code)
        ? await issueGiftBalanceRemainder(tx, {
            code: gift.code,
            row: gift.row,
            usedAmount: order.discountAmount,
            now: paidAt,
            metadata: paidOrder.metadata,
          })
        : null;

    // Cupón normal: cuenta un uso al pagarse (no se aparta).
    if (order.discountCode && !gift.code) {
      await tx
        .update(discountCodes)
        .set({ timesRedeemed: sql`${discountCodes.timesRedeemed} + 1` })
        .where(eq(discountCodes.code, order.discountCode));
    }

    // Durable outbox: written atomically with the payment, before any external calls.
    const mondayJobs = initialMondayJobs(paidOrder, items);
    const metadataPatch = {
      ...mondayJobs,
      ...(giftCards.length ? { giftCards } : {}),
      ...(giftBalances.length ? { giftBalances } : {}),
      ...(giftBalanceRemainder ? { giftBalanceRemainder } : {}),
    };
    // El apartado ya es definitivo: la marca se borra (así ninguna cancelación
    // posterior lo devolvería).
    // Si se le quitó el apartado a un pedido sin pagar, queda anotado aquí también.
    const hadHold = !!giftCodeHoldOf(paidOrder.metadata);
    if (Object.keys(metadataPatch).length || hadHold || gift.transfer) {
      const base = withoutGiftCodeHold(paidOrder.metadata);
      await tx.update(orders).set({
        metadata: { ...(gift.transfer ? withGiftHoldTransfer(base, gift.transfer) : base), ...metadataPatch },
      }).where(eq(orders.id, orderId));
    }

    for (const item of items) {
      if (item.type === 'physical' && item.variantId) {
        await tx
          .update(productVariants)
          .set({ stock: sql`GREATEST(${productVariants.stock} - ${item.quantity}, 0)` })
          .where(
            and(
              eq(productVariants.id, item.variantId),
              eq(productVariants.trackInventory, true),
            ),
          );
      }
    }

    const links: OrderEmailData['downloads'] = [];
    for (const item of items) {
      if (item.type !== 'digital' || !item.productId) continue;
      const assets = await tx
        .select()
        .from(digitalAssets)
        .where(eq(digitalAssets.productId, item.productId));

      for (const asset of assets) {
        const token = randomBytes(24).toString('hex');
        await tx.insert(downloadGrants).values({
          orderId,
          orderItemId: item.id,
          digitalAssetId: asset.id,
          token,
          downloadLimit: asset.downloadLimit,
        });
        links.push({
          name: asset.fileName,
          url: `${config.appUrl}/api/descargas/${token}`,
          ...(isProtectedUrl(asset.fileUrl)
            ? { password: pdfPasswordFor(order.customerEmail), limit: asset.downloadLimit }
            : {}),
        });
      }
    }

    return { kind: 'paid' as const, order: paidOrder, items, links, giftCards, giftBalances, giftBalanceRemainder };
  });

  // Runs on duplicate payment notifications too; stock/downloads remain untouched.
  await syncMondayOrder(orderId);
  if (!result) return;
  if (result.kind === 'held') {
    // Cobrado pero retenido: sin entrega, sin correo al cliente; aviso al equipo.
    await notifyOrderHeld(result.held, result.items);
    return;
  }

  const { order, items, links, giftCards, giftBalances, giftBalanceRemainder } = result;
  // Métricas de carrito abandonado; nunca debe frenar la entrega.
  await markCartPurchased(order).catch((err) =>
    console.error('[fulfillment] no se pudo cerrar el carrito', order.number, err),
  );
  // Compra a la API de Conversiones de Meta (mismo event_id que el Pixel). Solo
  // con consentimiento de publicidad y nunca para pagos de prueba. El canje de
  // una tarjeta de regalo (o un pedido pagado completo con saldo) tampoco: esa
  // venta se contó al comprarse la tarjeta.
  if (
    storedMetaContext(order.metadata)?.adConsent &&
    !isTestPayment(order) &&
    !isGiftRedemption(order) &&
    !isGiftBalanceRedemption(order)
  ) {
    await sendMetaEvents([buildPurchaseEvent(order, items, { appUrl: config.appUrl })]).catch((err) =>
      console.error('[fulfillment] no se pudo mandar la compra a Meta', order.number, err),
    );
  }
  const { reportLinks, pendingAiReports } = await generateReportsForOrder(order.id, items);

  const info = await productInfoFor(items);
  const groupOf = (productId: string | null): ProductGroup | null => {
    const productInfo = productId ? info.get(productId) : undefined;
    return productInfo ? groupForProduct(productInfo.slug, productInfo.categorySlug) : null;
  };

  const notes: string[] = [];
  const seen = new Set<ProductGroup>();
  for (const item of items) {
    const group = groupOf(item.productId);
    if (!group || seen.has(group)) continue;
    seen.add(group);
    const note = GROUP_EMAIL_NOTE[group];
    if (note) notes.push(note);
  }

  const emailData: OrderEmailData = {
    number: order.number,
    customerName: `${order.customerFirstName ?? ''} ${order.customerLastName ?? ''}`.trim(),
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    currency: order.currency,
    items: items.map((item) => ({
      name: item.name,
      variantName: item.variantName,
      quantity: item.quantity,
      totalAmount: item.totalAmount,
      type: item.type,
    })),
    subtotalAmount: order.subtotalAmount,
    discountAmount: order.discountAmount,
    discountCode: order.discountCode,
    shippingAmount: order.shippingAmount,
    taxAmount: order.taxAmount,
    totalAmount: order.totalAmount,
    requiresShipping: order.requiresShipping,
    shippingMethod: order.shippingMethod,
    shippingAddress: (order.shippingAddress as EmailAddress | null) ?? null,
    downloads: links,
    reports: reportLinks,
    pendingReports: pendingAiReports,
    notes,
    giftCards: giftCards.map((card) => giftCardLinks(card.code, config.appUrl)),
    giftBalances: giftBalances.map(giftBalanceCard),
    giftBalanceRemainder: giftBalanceRemainder ? giftBalanceCard(giftBalanceRemainder) : null,
  };
  await sendOrderConfirmation(emailData, order.id);
  await sendOrderNotification({
    ...emailData,
    adminUrl: `${config.appUrl}${adminHref(`/pedidos/${order.id}`)}`,
    provider: order.provider,
    isTest: isTestPayment(order),
    requiresInvoice: order.requiresInvoice,
  }, order.id);

  await notifyOrderPurchases(order, items, info);
}

function officePurchaseError(result: Awaited<ReturnType<typeof notifyExternalPurchase>>): string | null {
  if (!result.delivery?.ok) return result.delivery?.error ?? result.skipped ?? 'Aviso sin respuesta.';
  if (result.route === 'online') return null;
  const body = result.delivery.body as { ok?: unknown; results?: unknown } | null;
  const accepted = new Set<string>();
  if (body?.ok !== false && Array.isArray(body?.results)) {
    for (const entry of body.results) {
      if (entry && typeof entry.itemId === 'string' &&
          ['created', 'renewed', 'already_applied'].includes(entry.action)) {
        accepted.add(entry.itemId);
      }
    }
  }
  return result.payload.triggeredBy.every((item) => accepted.has(item.id))
    ? null : 'El sistema no confirmó la activación de todos los productos.';
}

async function notifyOrderPurchases(
  order: Order,
  items: OrderItem[],
  info: Map<string, ProductInfo>,
  retry?: { actor: OrderActor; completed: ReadonlySet<string> },
) {
  const toItemLike = (item: OrderItem): ItemLike => ({
    id: item.id,
    slug: item.productId ? (info.get(item.productId)?.slug ?? null) : null,
    name: item.name,
    variantName: item.variantName,
    sku: item.sku,
    type: item.type,
    quantity: item.quantity,
    unitAmount: item.unitAmount,
    totalAmount: item.totalAmount,
  });
  const allItems = items.map(toItemLike);

  const byGroup = new Map<ExternalHookKind, ItemLike[]>();
  for (const item of items) {
    const product = item.productId ? info.get(item.productId) : undefined;
    const group = product ? groupForProduct(product.slug, product.categorySlug) : null;
    if (!group || !hasExternalHook(group)) continue;
    const list = byGroup.get(group) ?? [];
    list.push(toItemLike(item));
    byGroup.set(group, list);
  }

  const { origin, createdBy } = orderOriginOf(order.metadata);
  const actor = retry?.actor ?? createdBy;
  const outcomes: { kind: ExternalHookKind; status: 'ok' | 'error' | 'not_configured' }[] = [];
  for (const [kind, triggerItems] of byGroup) {
    if (retry?.completed.has(kind)) continue;
    const result = await notifyExternalPurchase({
      kind,
      order,
      items: allItems,
      triggerItems,
    });
    // Ventas de oficina: lo que respondió cada sistema queda en la bitácora.
    if (origin === 'office' && actor) {
      const deliveryError = officePurchaseError(result);
      const status = result.skipped === 'not_configured' ? 'not_configured' : deliveryError ? 'error' : 'ok';
      outcomes.push({ kind, status });
      await logAdminAction({
        actor,
        action: 'office_order.hook',
        status,
        system: officeSystemFor(kind),
        customerEmail: order.customerEmail,
        orderId: order.id,
        detail: {
          kind,
          route: result.route,
          url: result.delivery?.url ?? null,
          httpStatus: result.delivery?.httpStatus ?? null,
          response: result.delivery?.body ?? null,
          error: deliveryError,
          items: result.payload.triggeredBy.map((i) => ({ id: i.id, name: i.name, access: i.access })),
        },
      });
    }
  }
  return outcomes;
}

/** Reintenta los avisos que el receptor todavía no confirmó para este pedido. */
export async function retryOfficeOrder(orderId: string, actor: OrderActor) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order || orderOriginOf(order.metadata).origin !== 'office') return null;
  if (order.status === 'pending') {
    await fulfillOrder(order.id, { paymentIntentId: `OFICINA-${order.number}` });
    return { processed: true, outcomes: [] };
  }
  if (order.status !== 'paid' && order.status !== 'fulfilled') return null;

  const [items, audit] = await Promise.all([
    db.select().from(orderItems).where(eq(orderItems.orderId, order.id)),
    db.select({ detail: adminAuditLog.detail, status: adminAuditLog.status })
      .from(adminAuditLog)
      .where(and(eq(adminAuditLog.orderId, order.id), eq(adminAuditLog.action, 'office_order.hook')))
      .orderBy(desc(adminAuditLog.createdAt), desc(adminAuditLog.id)),
  ]);
  const latest = new Map<string, string>();
  for (const entry of audit) {
    const kind = (entry.detail as { kind?: unknown } | null)?.kind;
    if (typeof kind === 'string' && !latest.has(kind)) latest.set(kind, entry.status);
  }
  const completed = new Set([...latest].filter(([, status]) => status === 'ok').map(([kind]) => kind));
  const outcomes = await notifyOrderPurchases(order, items, await productInfoFor(items), { actor, completed });
  return { processed: false, outcomes };
}

export async function notifyOrderFailed(orderId: string): Promise<void> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return;
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  // Si el pedido salió de un carrito guardado, el correo lleva el enlace para
  // rearmarlo y cuenta como aviso de carrito abandonado.
  const cart = await cartForOrder(orderId);
  if (cart) await markCartNotified(cart.id);
  await sendOrderFailed({
    recoveryUrl: cart ? cartRecoveryUrl(cart.token) : null,
    number: order.number,
    customerName: `${order.customerFirstName ?? ''} ${order.customerLastName ?? ''}`.trim(),
    customerEmail: order.customerEmail,
    currency: order.currency,
    items: items.map((item) => ({
      name: item.name,
      variantName: item.variantName,
      quantity: item.quantity,
      totalAmount: item.totalAmount,
      type: item.type,
    })),
    totalAmount: order.totalAmount,
  }, order.id);
}

/**
 * Aviso al equipo de un pedido cobrado que quedó retenido (su tarjeta de regalo
 * ya no estaba libre al confirmarse el pago). No se le escribe al cliente: el
 * equipo decide si reembolsa o entrega a mano.
 */
async function notifyOrderHeld(order: Order, items: OrderItem[]): Promise<void> {
  const hold = paymentHoldOf(order.metadata);
  await sendOrderHeldNotification({
    number: order.number,
    customerName: `${order.customerFirstName ?? ''} ${order.customerLastName ?? ''}`.trim(),
    customerEmail: order.customerEmail,
    customerPhone: order.customerPhone,
    currency: order.currency,
    items: items.map((item) => ({
      name: item.name,
      variantName: item.variantName,
      quantity: item.quantity,
      totalAmount: item.totalAmount,
      type: item.type,
    })),
    subtotalAmount: order.subtotalAmount,
    discountAmount: order.discountAmount,
    discountCode: order.discountCode,
    shippingAmount: order.shippingAmount,
    taxAmount: order.taxAmount,
    totalAmount: order.totalAmount,
    requiresShipping: order.requiresShipping,
    shippingMethod: order.shippingMethod,
    shippingAddress: (order.shippingAddress as EmailAddress | null) ?? null,
    downloads: [],
    adminUrl: `${config.appUrl}${adminHref(`/pedidos/${order.id}`)}`,
    provider: order.provider,
    isTest: isTestPayment(order),
    requiresInvoice: order.requiresInvoice,
    paymentId: hold?.paymentId ?? order.externalPaymentIntentId,
    reasonText: hold ? paymentHoldReasonText(hold) : 'Sin motivo registrado.',
    latePaymentReason: hold?.reason === 'late-payment',
  }, order.id);
}
