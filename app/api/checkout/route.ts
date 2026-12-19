import { randomBytes, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { rejectCrossSite } from '@/lib/request-guard';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orderItems, orders } from '@/lib/db/schema';
import { priceCart, PricingError } from '@/lib/pricing';
import { linkCartToOrder } from '@/lib/abandoned-carts';
import { config } from '@/lib/config';
import { fromMinorToDecimalString } from '@/lib/money';
import { checkoutSchema } from '@/lib/validation';
import { fulfillOrder } from '@/lib/fulfillment';
import { GiftCodeAlreadyRedeemedError } from '@/lib/gift-code';
import {
  cancelPendingOrder,
  giftHoldUnavailableMessage,
  holdGiftCodeForCheckout,
  isHoldableCode,
  type GiftCodeHold,
  type GiftHoldTransfer,
} from '@/lib/gift-hold';
import { getAvailablePaymentMethods, PAYMENT_METHOD_LABEL } from '@/lib/payments/settings';
import { createMpPreference } from '@/lib/payments/mercadopago';
import { createPpOrder } from '@/lib/payments/paypal';
import { orderAccessCookie } from '@/lib/order-access';
import { requestContext } from '@/lib/meta-capi';
import { identityCookies } from '@/lib/meta-identity';
import { buildReportMetas } from '@/lib/report-metas';

export const runtime = 'nodejs';

/** La tarjeta de regalo no se pudo apartar al crear el pedido (deshace la transacción). */
class GiftCodeUnavailableError extends Error {}

const MAX_PENDING_PER_EMAIL = 5;
const PENDING_WINDOW_MS = 60 * 60 * 1000;

function generateOrderNumber(): string {
  const stamp = Date.now().toString(36);
  const rand = randomBytes(2).toString('hex');
  return `NUME-${(stamp + rand).toUpperCase()}`;
}

/**
 * URL base para las redirecciones post-compra (success/cancel).
 * Prioridad:
 *   1) NEXT_PUBLIC_APP_URL si apunta a un dominio real (no localhost) — canónico.
 *   2) El origen de la propia petición (así nunca manda al buyer a localhost en
 *      producción aunque la env esté mal/ausente).
 * Nunca fija localhost cuando la tienda se sirve desde otro dominio.
 */
function resolveBaseUrl(req: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '');
  if (configured && !/localhost|127\.0\.0\.1/.test(configured)) return configured;

  const origin = req.headers.get('origin');
  if (origin && /^https?:\/\//.test(origin)) return origin.replace(/\/$/, '');

  const host = req.headers.get('host');
  if (host) {
    const proto = req.headers.get('x-forwarded-proto') ?? 'https';
    return `${proto}://${host}`;
  }
  return configured ?? config.appUrl;
}

export async function POST(req: Request) {
  const blocked = rejectCrossSite(req, { requireJson: true });
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Datos inválidos.', details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const input = parsed.data;
  const baseUrl = resolveBaseUrl(req);

  // Freno anti-abuso: cada pedido abandonado le escribe al correo capturado, así
  // que se limita cuántos pedidos pendientes puede acumular un mismo correo.
  const [{ pendingCount }] = await db
    .select({ pendingCount: sql<number>`count(*)::int` })
    .from(orders)
    .where(
      and(
        sql`lower(${orders.customerEmail}) = ${input.email.trim().toLowerCase()}`,
        eq(orders.status, 'pending'),
        gt(orders.createdAt, new Date(Date.now() - PENDING_WINDOW_MS)),
      ),
    );
  if (pendingCount >= MAX_PENDING_PER_EMAIL) {
    return NextResponse.json(
      { error: 'Tienes varios pedidos sin pagar. Termina uno o espera unos minutos.' },
      { status: 429 },
    );
  }

  // 1) Precio autoritativo (recalculado desde la BD).
  let quote;
  try {
    quote = await priceCart(input);
  } catch (err) {
    if (err instanceof PricingError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error('priceCart falló', err);
    return NextResponse.json({ error: 'No se pudo calcular el carrito.' }, { status: 500 });
  }

  if (quote.requiresShipping && !input.shippingAddress) {
    return NextResponse.json(
      { error: 'Falta la dirección de envío para productos físicos.' },
      { status: 400 },
    );
  }

  // Pedido sin costo (p. ej. cupón del 100%): no pasa por pasarela, que
  // rechazan cobros de $0. Se completa directo, igual que el pago simulado.
  const skipGateway = config.simulatePayments || quote.totalMinor === 0;

  // Método de pago: debe estar activo y con llaves en /admin/pagos.
  const method = skipGateway
    ? null
    : (await getAvailablePaymentMethods()).find((m) => m.method === input.paymentMethod) ?? null;
  if (!skipGateway && !method) {
    return NextResponse.json(
      { error: 'Elige un método de pago disponible.' },
      { status: 400 },
    );
  }

  // Contexto para la API de Conversiones de Meta (cookies _fbp/_fbc, IP y
  // navegador). Solo se guarda si el visitante aceptó cookies de publicidad.
  const metaCtx = requestContext(req);
  const metaMetadata = metaCtx.adConsent
    ? {
        meta: {
          fbp: metaCtx.fbp,
          fbc: metaCtx.fbc,
          clientIp: metaCtx.clientIp,
          userAgent: metaCtx.userAgent,
          adConsent: true,
          sourceUrl: `${baseUrl}/checkout`,
          externalId: metaCtx.visitorId,
          country: metaCtx.country,
        },
      }
    : {};

  // Solo con consentimiento: recuerda al comprador (en SHA-256) para sus siguientes visitas.
  const buyerCookies = identityCookies(req, {
    email: input.email,
    phone: input.phone,
    firstName: input.firstName,
    lastName: input.lastName,
    city: input.shippingAddress?.city,
    state: input.shippingAddress?.state,
    postalCode: input.shippingAddress?.postalCode,
    country: input.shippingAddress?.country ?? metaCtx.country ?? 'mx',
  });

  // 2) Crear pedido pending + ítems (snapshot inmutable). Una tarjeta de regalo
  // (TARJETA- o SALDO-) se aparta en la misma transacción: así dos pedidos no
  // pueden usar el mismo código, aunque uno se pague días después (OXXO).
  const number = generateOrderNumber();
  // El id se fija aquí para anotar un traspaso de apartado en los dos pedidos.
  const orderId = randomUUID();
  // Datos de reporte por (variantId, reportKey). Dos productos que compartan el
  // mismo reportKey capturan datos por separado (regalo para otra persona).
  const reportInputs = input.reports ?? [];
  const giftCodeToHold = isHoldableCode(quote.discountCode) ? quote.discountCode : null;

  let order: typeof orders.$inferSelect;
  try {
    order = await db.transaction(async (tx) => {
      let giftCodeHold: GiftCodeHold | null = null;
      let giftHoldTransfer: GiftHoldTransfer | null = null;
      if (giftCodeToHold) {
        const held = await holdGiftCodeForCheckout(tx, {
          code: giftCodeToHold,
          email: input.email,
          order: { id: orderId, number },
        });
        if (held.status === 'unavailable') {
          throw new GiftCodeUnavailableError(giftHoldUnavailableMessage(giftCodeToHold, held.heldElsewhere));
        }
        giftCodeHold = held.hold;
        giftHoldTransfer = held.transfer;
      }
      const [created] = await tx
        .insert(orders)
        .values({
          id: orderId,
          number,
          customerEmail: input.email,
          customerFirstName: input.firstName,
          customerLastName: input.lastName,
          customerPhone: input.phone,
          customerBirthDate: input.birthDate ? input.birthDate : null,
          status: 'pending',
          provider: method?.method ?? 'manual',
          currency: quote.currency,
          subtotalAmount: fromMinorToDecimalString(quote.subtotalMinor),
          shippingAmount: fromMinorToDecimalString(quote.shippingMinor),
          taxAmount: fromMinorToDecimalString(quote.taxMinor),
          discountAmount: fromMinorToDecimalString(quote.discountMinor),
          totalAmount: fromMinorToDecimalString(quote.totalMinor),
          discountCode: quote.discountCode,
          requiresShipping: quote.requiresShipping,
          shippingMethod: quote.shippingMethod,
          shippingAddress: input.shippingAddress ?? null,
          requiresInvoice: input.requiresInvoice ?? false,
          billingInfo: input.requiresInvoice ? (input.billingInfo ?? null) : null,
          metadata: {
            ...(method ? { paymentMode: method.mode } : {}),
            ...metaMetadata,
            ...(giftCodeHold ? { giftCodeHold } : {}),
            ...(giftHoldTransfer ? { giftHoldTransfers: [giftHoldTransfer] } : {}),
          },
        })
        .returning();

      await tx.insert(orderItems).values(
        quote.lines.map((line) => {
          // Un producto puede entregar varios reportes (membresías, kits, bundles).
          const { metas: reportMetas } = buildReportMetas(line, reportInputs);
          const metadata: Record<string, unknown> = reportMetas.length ? { reports: reportMetas } : {};
          return {
            orderId: created.id,
            productId: line.productId,
            variantId: line.variantId,
            name: line.name,
            variantName: line.variantName,
            sku: line.sku,
            type: line.type,
            unitAmount: fromMinorToDecimalString(line.unitAmountMinor),
            quantity: line.quantity,
            totalAmount: fromMinorToDecimalString(line.totalMinor),
            metadata,
          };
        }),
      );
      return created;
    });
  } catch (err) {
    if (err instanceof GiftCodeUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }

  await linkCartToOrder(input.cartToken, order.id).catch((err) =>
    console.error('[checkout] no se pudo ligar el carrito', err),
  );

  // ── Sin pasarela: pago simulado (pruebas) o pedido de $0 ─────────
  // Marca el pedido como pagado y corre el fulfillment real (stock +
  // descargas, reportes y correo de confirmación).
  if (skipGateway) {
    try {
      await fulfillOrder(order.id, {
        paymentIntentId: config.simulatePayments ? `SIMULADO-${number}` : `GRATIS-${number}`,
      });
    } catch (err) {
      if (err instanceof GiftCodeAlreadyRedeemedError) {
        // Otro canje del mismo código terminó primero: este pedido no se entrega.
        await cancelPendingOrder(db, order.id);
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      console.error('Fulfillment sin pasarela falló', err);
      // Solo en modo simulado (pruebas) se devuelve el detalle real para
      // diagnosticar desde la pestaña Red. Los pedidos de $0 sí ocurren en
      // producción: ahí el error interno no se expone al navegador.
      if (config.simulatePayments) {
        const detail = err instanceof Error ? err.message : String(err);
        return NextResponse.json(
          { error: 'No se pudo completar la compra simulada.', detail },
          { status: 500 },
        );
      }
      return NextResponse.json(
        { error: 'No se pudo completar el pedido. Intenta de nuevo.' },
        { status: 500 },
      );
    }
    const res = NextResponse.json({ url: `${baseUrl}/checkout/success` });
    res.cookies.set(orderAccessCookie(order.id));
    for (const cookie of buyerCookies) res.cookies.set(cookie);
    return res;
  }

  // 3) Cobro en la pasarela elegida por el total exacto del pedido.
  // (TS: sin skipGateway, `method` ya se validó arriba.)
  const payment = method!;
  const itemCount = quote.lines.reduce((n, line) => n + line.quantity, 0);
  const description = `Pedido ${number} · ${itemCount} ${itemCount === 1 ? 'artículo' : 'artículos'}`;
  // El id del pedido no va en estas URLs: el comprador se identifica con la
  // cookie firmada (ver lib/order-access.ts).
  const successUrl = `${baseUrl}/checkout/success`;
  const cancelUrl = `${baseUrl}/checkout/cancel`;
  const isLocal = /localhost|127\.0\.0\.1/.test(baseUrl);

  let checkoutUrl: string;
  let externalId: string;
  try {
    if (payment.method === 'mercadopago') {
      const pref = await createMpPreference(payment.mode, {
        orderId: order.id,
        orderNumber: number,
        title: description,
        totalAmount: quote.totalMinor / 100,
        currency: quote.currency,
        payer: { email: input.email, firstName: input.firstName, lastName: input.lastName },
        successUrl,
        failureUrl: cancelUrl,
        pendingUrl: successUrl,
        notificationUrl: isLocal
          ? null
          : `${baseUrl}/api/webhooks/mercadopago?mode=${payment.mode}`,
      });
      checkoutUrl = pref.url;
      externalId = pref.preferenceId;
    } else {
      const ppOrder = await createPpOrder(payment.mode, {
        orderId: order.id,
        orderNumber: number,
        description,
        totalAmount: fromMinorToDecimalString(quote.totalMinor),
        currency: quote.currency,
        returnUrl: `${baseUrl}/api/payments/paypal/return?order=${order.id}`,
        cancelUrl,
      });
      checkoutUrl = ppOrder.url;
      externalId = ppOrder.paypalOrderId;
    }
  } catch (err) {
    console.error(`Inicio de pago con ${PAYMENT_METHOD_LABEL[payment.method]} falló`, err);
    // Cancela y devuelve la tarjeta de regalo apartada, si la había.
    await cancelPendingOrder(db, order.id);
    return NextResponse.json(
      { error: 'No se pudo iniciar el pago. Intenta de nuevo.' },
      { status: 502 },
    );
  }

  await db
    .update(orders)
    .set({ externalCheckoutId: externalId, updatedAt: new Date() })
    .where(eq(orders.id, order.id));

  const res = NextResponse.json({ url: checkoutUrl });
  res.cookies.set(orderAccessCookie(order.id));
  for (const cookie of buyerCookies) res.cookies.set(cookie);
  return res;
}
