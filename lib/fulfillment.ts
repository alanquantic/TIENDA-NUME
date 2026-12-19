import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { config } from './config';
import { adminHref } from './admin-path';
import { initialMondayJobs, syncMondayOrder } from './monday/sync';
import { cartForOrder, cartRecoveryUrl, markCartNotified, markCartPurchased } from './abandoned-carts';
import { sendOrderConfirmation, sendOrderFailed, sendOrderNotification } from './email';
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
import {
  GiftCodeAlreadyRedeemedError,
  giftCardLinks,
  isGiftCode,
  isGiftRedemption,
  issuedGiftCards,
} from './gift-code';
import { issueGiftCodes } from './gift-issue';
import {
  GIFT_BALANCE_MESSAGES,
  giftBalanceCard,
  isGiftBalanceCode,
  isGiftBalanceRedemption,
  issuedGiftBalances,
  type IssuedGiftBalance,
} from './gift-balance';
import { issueGiftBalances, redeemGiftBalance } from './gift-balance-issue';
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
    if (order.status !== 'pending') {
      return null;
    }

    // Se usa la fila YA actualizada (status 'paid', paidAt) para el correo y los
    // avisos externos: la leída arriba todavía dice 'pending'.
    const [paidOrder] = await tx
      .update(orders)
      .set({
        status: 'paid',
        paidAt: new Date(),
        externalPaymentIntentId: meta.paymentIntentId ?? order.externalPaymentIntentId,
        externalCustomerId: meta.customerId ?? order.externalCustomerId,
        updatedAt: new Date(),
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
    const giftBalances = await issueGiftBalances(
      tx,
      items,
      issuedGiftBalances(paidOrder.metadata),
      paidAt,
      order.createdAt,
    );

    // Cupón o código de regalo con el que se pagó (parte de) el pedido.
    let giftBalanceRemainder: IssuedGiftBalance | null = null;
    let giftBalanceConflict = false;
    if (order.discountCode && isGiftBalanceCode(order.discountCode)) {
      // Saldo: se usa una sola vez; lo que sobre sale en un código nuevo.
      const redemption = await redeemGiftBalance(
        tx,
        { discountCode: order.discountCode, discountAmount: order.discountAmount },
        paidAt,
      );
      if (redemption.status === 'redeemed') {
        giftBalanceRemainder = redemption.remainder;
      } else {
        // Dos pedidos a la vez con el mismo código (o se desactivó): el que no
        // pagó nada se cancela entero. Si hubo cobro por lo demás, el pedido se
        // entrega, no se emite remanente y queda marcado para revisarlo.
        if (Number(order.totalAmount) === 0) throw new GiftCodeAlreadyRedeemedError(GIFT_BALANCE_MESSAGES.used);
        giftBalanceConflict = true;
        console.error(
          `[saldo] el pedido ${order.number} se pagó con un saldo que ya estaba usado o desactivado`,
        );
      }
    } else if (order.discountCode) {
      const giftCode = isGiftCode(order.discountCode);
      // Una tarjeta de regalo se canjea una sola vez: solo cuenta si sigue libre.
      const redeemed = await tx
        .update(discountCodes)
        .set({ timesRedeemed: sql`${discountCodes.timesRedeemed} + 1` })
        .where(
          giftCode
            ? and(
                eq(discountCodes.code, order.discountCode),
                sql`${discountCodes.timesRedeemed} < coalesce(${discountCodes.maxRedemptions}, 1)`,
              )
            : eq(discountCodes.code, order.discountCode),
        )
        .returning({ code: discountCodes.code });
      if (giftCode && redeemed.length === 0) {
        // Dos canjes al mismo tiempo: el que no pagó nada se cancela entero
        // (la transacción se revierte). Si hubo cobro por otros productos, el
        // pedido se entrega y queda el aviso para revisarlo.
        if (Number(order.totalAmount) === 0) throw new GiftCodeAlreadyRedeemedError();
        console.error(
          `[regalo] el pedido ${order.number} se pagó con una tarjeta de regalo que ya estaba canjeada`,
        );
      }
    }

    // Durable outbox: written atomically with the payment, before any external calls.
    const mondayJobs = initialMondayJobs(paidOrder, items);
    const metadataPatch = {
      ...mondayJobs,
      ...(giftCards.length ? { giftCards } : {}),
      ...(giftBalances.length ? { giftBalances } : {}),
      ...(giftBalanceRemainder ? { giftBalanceRemainder } : {}),
      ...(giftBalanceConflict ? { giftBalanceConflict: true } : {}),
    };
    if (Object.keys(metadataPatch).length) {
      await tx.update(orders).set({
        metadata: { ...(paidOrder.metadata as Record<string, unknown>), ...metadataPatch },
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

    return { order: paidOrder, items, links, giftCards, giftBalances, giftBalanceRemainder };
  });

  // Runs on duplicate payment notifications too; stock/downloads remain untouched.
  await syncMondayOrder(orderId);
  if (!result) return;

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
