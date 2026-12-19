import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { isProtectedUrl, pdfPasswordFor } from '@/lib/protected-files';
import {
  digitalAssets,
  downloadGrants,
  generatedReports,
  orderItems,
  orders,
} from '@/lib/db/schema';
import { formatDecimal } from '@/lib/money';
import type { EcommerceItem } from '@/lib/analytics';
import { PurchaseTracker } from '@/components/analytics/purchase-tracker';
import { buildUserData, pixelHashedUserData, storedMetaContext } from '@/lib/meta-capi';
import { ClearCart } from '@/components/clear-cart';
import { PendingPaymentRefresh } from '@/components/pending-payment-refresh';
import { ORDER_ACCESS_COOKIE, readOrderAccess } from '@/lib/order-access';
import { analyticsCouponLabel } from '@/lib/trial-discount';
import { config } from '@/lib/config';
import { GiftCardCodes } from '@/components/gift-card-codes';
import { GiftBalanceCodes } from '@/components/gift-balance-codes';
import { paymentHoldOf } from '@/lib/payment-hold';
import {
  GIFT_BALANCE_BONUS_PCT,
  giftBalanceCard,
  giftBalanceRemainderOf,
  isGiftBalanceRedemption,
  issuedGiftBalances,
} from '@/lib/gift-balance';
import {
  GIFT_CODE_EXPIRES_LABEL,
  giftCardLinks,
  isGiftRedemption,
  issuedGiftCards,
} from '@/lib/gift-code';
import { POSTAL_NAVIDAD_URL, isPostalNavidadActive } from '@/lib/navidad';
import { visibleVariantName } from '@/lib/variant-name';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Tu pedido', robots: { index: false } };

type StoredReportInput = {
  previewUrl?: string | null;
};

const reportStatusLabels: Record<string, string> = {
  pending: 'Pendiente',
  queued: 'En espera',
  running: 'Generando',
};

/**
 * El pedido se identifica SOLO con la cookie firmada que fija /api/checkout
 * (nunca con un parámetro de la URL). Sin cookie válida —otro dispositivo o
 * más de 24 h— se muestra el mensaje genérico de "revisa tu correo".
 */
export default async function SuccessPage() {
  const orderId = readOrderAccess(cookies().get(ORDER_ACCESS_COOKIE)?.value);
  const order = orderId
    ? (await db.select().from(orders).where(eq(orders.id, orderId)).limit(1))[0]
    : null;

  const items = order
    ? await db.select().from(orderItems).where(eq(orderItems.orderId, order.id))
    : [];

  const downloads = order
    ? await db
        .select({
          token: downloadGrants.token,
          fileName: digitalAssets.fileName,
          fileUrl: digitalAssets.fileUrl,
        })
        .from(downloadGrants)
        .innerJoin(digitalAssets, eq(downloadGrants.digitalAssetId, digitalAssets.id))
        .where(eq(downloadGrants.orderId, order.id))
    : [];

  const reportRows = order
    ? await db
        .select({
          name: generatedReports.productName,
          url: generatedReports.url,
          status: generatedReports.status,
          input: generatedReports.input,
        })
        .from(generatedReports)
        .where(eq(generatedReports.orderId, order.id))
    : [];

  const readyReports = reportRows
    .filter((report) => report.status === 'ready' && report.url)
    .map((report) => ({
      name: report.name ?? 'Reporte',
      pdfUrl: report.url as string,
      previewUrl: ((report.input ?? {}) as StoredReportInput).previewUrl ?? null,
    }));

  const pendingReports = reportRows.filter(
    (report) =>
      report.status !== 'ready' &&
      report.status !== 'error' &&
      report.status !== 'skipped' &&
      report.status !== 'failed',
  );
  const failedReports = reportRows.filter(
    (report) => report.status === 'error' || report.status === 'failed',
  );

  const isPaid =
    order?.status === 'paid' ||
    order?.status === 'fulfilled' ||
    order?.status === 'partially_refunded';
  // Mercado Pago también regresa aquí con pagos en espera (OXXO, transferencia,
  // tarjeta en revisión): no se dice "pago aprobado" hasta que lo confirme el aviso.
  const isPending = order?.status === 'pending';
  // Cobrado pero retenido: la tarjeta de regalo ya no estaba libre al confirmarse el pago.
  // Cobrado pero retenido para revisión (tarjeta de regalo no disponible, o pago muy tardío).
  const heldReason = order ? (paymentHoldOf(order.metadata)?.reason ?? null) : null;
  const isHeld = heldReason != null;
  const isClosed = !isHeld && (order?.status === 'cancelled' || order?.status === 'refunded');

  // Tarjetas de regalo compradas en este pedido: sus códigos y enlaces.
  const giftCards =
    order && isPaid
      ? issuedGiftCards(order.metadata).map((card) => giftCardLinks(card.code, config.appUrl))
      : [];
  // Canje de una tarjeta: no hubo cobro; esa venta se contó al comprarse la tarjeta.
  const giftRedemption = !!order && isPaid && isGiftRedemption(order);
  // Tarjetas de saldo compradas en este pedido y, si se pagó con saldo, lo que sobró.
  const issuedBalances = order && isPaid ? issuedGiftBalances(order.metadata) : [];
  const giftBalances = issuedBalances.map(giftBalanceCard);
  const balanceHasBonus = issuedBalances.some(
    (entry) => entry.paid != null && Number(entry.amount) > Number(entry.paid),
  );
  const giftBalanceRemainder =
    order && isPaid ? giftBalanceRemainderOf(order.metadata) : null;
  // Pagado completo con saldo: tampoco hubo cobro (la venta se contó con la tarjeta).
  const balanceRedemption = !!order && isPaid && isGiftBalanceRedemption(order);

  // Prepara payload de purchase (dedup por order.number en el tracker).
  const purchaseItems: EcommerceItem[] =
    order && isPaid
      ? items.map((it) => ({
          item_id: it.variantId ?? it.id,
          item_name: it.name,
          item_variant: visibleVariantName(it.variantName) ?? undefined,
          price: Number.parseFloat(it.unitAmount ?? it.totalAmount ?? '0') || 0,
          quantity: Number(it.quantity ?? 1),
          currency: order.currency,
        }))
      : [];

  // Coincidencia avanzada para el Purchase del Pixel: datos del pedido ya cifrados.
  const shipping = (order?.shippingAddress ?? {}) as {
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  };
  const metaContext = storedMetaContext(order?.metadata);
  const metaUser =
    order && isPaid
      ? pixelHashedUserData(
          buildUserData({
            email: order.customerEmail,
            phone: order.customerPhone,
            firstName: order.customerFirstName,
            lastName: order.customerLastName,
            birthDate: order.customerBirthDate,
            city: shipping.city,
            state: shipping.state,
            postalCode: shipping.postalCode,
            country: shipping.country ?? metaContext?.country ?? 'mx',
            // El mismo external_id que llevan sus eventos anteriores y la compra del servidor.
            externalId: metaContext?.externalId ?? order.userId ?? order.customerEmail,
          }),
        )
      : undefined;

  return (
    <div data-clarity-mask="true" className="mx-auto max-w-2xl px-4 py-16">
      {order && isPaid && !giftRedemption && !balanceRedemption && purchaseItems.length > 0 ? (
        <PurchaseTracker
          transactionId={order.number ?? order.id}
          currency={order.currency}
          value={Number.parseFloat(order.totalAmount ?? '0') || 0}
          items={purchaseItems}
          shipping={
            order.shippingAmount
              ? Number.parseFloat(order.shippingAmount) || undefined
              : undefined
          }
          tax={order.taxAmount ? Number.parseFloat(order.taxAmount) || undefined : undefined}
          coupon={analyticsCouponLabel(order.discountCode)}
          metaUser={metaUser}
        />
      ) : null}
      {/* El carrito solo se vacía si el pedido sigue vivo (pagado o por confirmar). */}
      {!isClosed && <ClearCart />}
      {isPending && <PendingPaymentRefresh />}
      <div className="text-center">
        <div
          className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full text-3xl font-bold shadow-lg ${
            isPending || isHeld
              ? 'bg-amber-500 text-white shadow-amber-500/25'
              : isClosed
                ? 'bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]'
                : 'bg-[hsl(var(--primary))] text-white shadow-[hsl(var(--primary))]/25'
          }`}
        >
          {isPending ? '⏳' : isHeld ? '!' : isClosed ? '✕' : '✓'}
        </div>
        <h1 className="mt-5 text-3xl font-bold tracking-tight sm:text-4xl">
          {isPending
            ? 'Tu pago está por confirmarse'
            : isHeld
              ? 'Recibimos tu pago y tu pedido está en revisión'
              : isClosed
              ? 'Este pedido no se completó'
              : giftRedemption
                ? '¡Tu regalo va en camino!'
                : '¡Gracias por tu compra!'}
        </h1>
        {order ? (
          <p className="mt-2 text-[hsl(var(--muted-foreground))]">
            Pedido <span className="font-medium">{order.number}</span>
            {isPaid && <> · confirmación enviada a {order.customerEmail}</>}
          </p>
        ) : (
          <p className="mt-2 text-[hsl(var(--muted-foreground))]">
            Revisa tu correo en unos minutos o consulta tus pedidos en{' '}
            <Link href="/cuenta" className="underline underline-offset-4">
              tu cuenta
            </Link>
            .
          </p>
        )}
      </div>

      {isHeld && order && (
        <div className="mt-8 rounded-xl border-2 border-amber-500/40 bg-amber-500/10 p-5 text-center">
          <p className="text-base leading-relaxed">
            {heldReason === 'late-payment'
              ? 'Tu pago llegó varios días después de que el pedido se canceló por falta de pago, así que no pudimos completarlo automáticamente.'
              : 'La tarjeta de regalo que usaste en este pedido ya no estaba disponible (se usó en otro pedido, se desactivó o venció), así que no pudimos completarlo automáticamente.'}{' '}
            Nuestro equipo ya recibió el aviso y te escribirá a <strong>{order.customerEmail}</strong>{' '}
            para entregarte tu pedido o reembolsarte lo que pagaste.
          </p>
        </div>
      )}

      {isPending && order && (
        <div className="mt-8 rounded-xl border-2 border-amber-500/40 bg-amber-500/10 p-5 text-center">
          <p className="text-lg font-semibold text-amber-700 dark:text-amber-300">
            Aún no recibimos la confirmación de tu pago
          </p>
          <p className="mt-2 text-base leading-relaxed">
            Si pagaste con tarjeta, esta página se actualizará sola en unos segundos. Si
            elegiste pagar en efectivo (OXXO) o por transferencia, tu pedido quedará
            confirmado cuando se acredite el pago; en ese momento te enviaremos la
            confirmación a <strong>{order.customerEmail}</strong>.
          </p>
          <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
            Si el pago no se completó, no se hizo ningún cargo y puedes intentarlo de nuevo
            desde{' '}
            <Link href="/carrito" className="underline underline-offset-4">
              tu carrito
            </Link>
            . Puedes revisar el estado del pago en tu cuenta de Mercado Pago o PayPal.
          </p>
        </div>
      )}

      {isClosed && (
        <div className="mt-8 rounded-xl border border-[hsl(var(--border))] p-5 text-center">
          <p className="text-base leading-relaxed">
            No recibimos el pago de este pedido, así que{' '}
            <strong>no se realizó ningún cargo</strong>. Puedes volver a intentarlo cuando
            quieras.
          </p>
          <Link
            href="/carrito"
            className="mt-4 inline-block rounded-lg bg-[hsl(var(--primary))] px-5 py-2.5 font-medium text-[hsl(var(--primary-foreground))]"
          >
            Volver al carrito
          </Link>
        </div>
      )}

      {(isPaid || !order) && (
        <div className="mt-8 rounded-xl border-2 border-[hsl(var(--primary))] bg-[hsl(var(--primary-soft))] p-5 text-center">
          <p className="text-lg font-semibold text-[hsl(var(--primary))]">
            📩 Muy importante: revisa tu correo electrónico
          </p>
          <p className="mt-2 text-base leading-relaxed">
            {order ? (
              <>
                Te enviamos a <strong>{order.customerEmail}</strong> la confirmación de tu
                compra y tus reportes para descargar.
              </>
            ) : (
              <>
                En tu correo recibirás la confirmación de tu compra y tus reportes para
                descargar.
              </>
            )}{' '}
            Si no lo encuentras en unos minutos, busca en la carpeta de{' '}
            <strong>spam o &ldquo;Promociones&rdquo;</strong>.
          </p>
        </div>
      )}

      {order && giftCards.length > 0 && (
        <section className="mt-8 rounded-2xl border-2 border-[hsl(var(--primary))] bg-[hsl(var(--card))] p-5 shadow-xl shadow-[hsl(var(--primary))]/10 sm:p-6">
          <h2 className="text-2xl font-bold tracking-tight">
            🎁 {giftCards.length > 1 ? 'Tus tarjetas de regalo' : 'Tu tarjeta de regalo'}
          </h2>
          <p className="mt-2 leading-relaxed">
            {giftCards.length > 1 ? 'Cada código vale' : 'Tu código vale'} por{' '}
            <strong>una Agenda Numerológica 2027 con envío estándar a México incluido</strong>.
            Quien reciba el regalo abre el enlace, elige el color, escribe su domicilio y no paga
            nada.
          </p>
          <GiftCardCodes cards={giftCards} />
          <p className="mt-4 text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
            También te enviamos estos enlaces a <strong>{order.customerEmail}</strong>. Nosotros no
            le escribimos a quien recibe el regalo: tú le compartes la postal o el enlace. Cada
            código se usa una sola vez y se puede canjear hasta el {GIFT_CODE_EXPIRES_LABEL}.
            Cuídalo como si fuera efectivo.
          </p>
        </section>
      )}

      {order && giftBalances.length > 0 && (
        <section className="mt-8 rounded-2xl border-2 border-[hsl(var(--primary))] bg-[hsl(var(--card))] p-5 shadow-xl shadow-[hsl(var(--primary))]/10 sm:p-6">
          <h2 className="text-2xl font-bold tracking-tight">
            🎁 {giftBalances.length > 1 ? 'Tus tarjetas de regalo' : 'Tu tarjeta de regalo'}
          </h2>
          <p className="mt-2 leading-relaxed">
            {giftBalances.length > 1 ? 'Cada código es' : 'Tu código es'} saldo para comprar en la
            tienda: se escribe en el campo de cupón al pagar. Paga cualquier producto{' '}
            <strong>excepto la Agenda 2027, los paquetes, el libro y otras tarjetas de regalo</strong>;
            el envío se paga aparte.
          </p>
          <GiftBalanceCodes cards={giftBalances} currency={order.currency} />
          <p className="mt-4 text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
            También te enviamos {giftBalances.length > 1 ? 'los códigos' : 'el código'} a{' '}
            <strong>{order.customerEmail}</strong>. Nosotros no le escribimos a quien recibe el
            regalo: tú le compartes el código. Cada código se usa una sola vez; si la compra usa
            menos que el saldo, lo que sobra llega en un código nuevo. Cuídalo como si fuera
            efectivo.
            {balanceHasBonus ? ` El saldo ya incluye la bonificación del ${GIFT_BALANCE_BONUS_PCT} %.` : ''}
          </p>
        </section>
      )}

      {order && giftBalanceRemainder && (
        <section className="mt-8 rounded-2xl border-2 border-[hsl(var(--primary))] bg-[hsl(var(--card))] p-5 shadow-xl shadow-[hsl(var(--primary))]/10 sm:p-6">
          <h2 className="text-2xl font-bold tracking-tight">🎁 Te quedó saldo</h2>
          <p className="mt-2 leading-relaxed">
            Tu tarjeta de regalo ya quedó usada en este pedido. Lo que sobró está en este código
            nuevo: úsalo igual, en el campo de cupón al pagar. También te lo enviamos a{' '}
            <strong>{order.customerEmail}</strong>.
          </p>
          <GiftBalanceCodes
            cards={[giftBalanceCard(giftBalanceRemainder)]}
            currency={order.currency}
            label="Código con tu saldo restante"
          />
        </section>
      )}

      {order && !isClosed && !isHeld && (
        <section className="relative mt-10 overflow-hidden rounded-2xl border-2 border-[hsl(var(--primary))]/25 bg-[hsl(var(--card))] shadow-xl shadow-[hsl(var(--primary))]/10">
          <div className="absolute inset-x-0 top-0 h-1.5 bg-gradient-brand" />
          <div className="flex flex-col gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--primary-soft))]/50 px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-[hsl(var(--primary))]">
                {giftRedemption
                  ? 'Regalo canjeado'
                  : balanceRedemption
                    ? 'Pagado con saldo'
                    : isPaid
                      ? 'Compra confirmada'
                      : 'Pedido registrado'}
              </p>
              <h2 className="mt-1 text-2xl font-bold tracking-tight">
                {giftRedemption
                  ? 'Esto es lo que vas a recibir'
                  : isPaid
                    ? 'Esto es lo que compraste'
                    : 'Esto es lo que pediste'}
              </h2>
            </div>
            {isPaid ? (
              <span className="inline-flex w-fit items-center gap-2 rounded-full bg-[hsl(var(--primary))] px-3.5 py-1.5 text-sm font-bold text-[hsl(var(--primary-foreground))] shadow-sm">
                <span aria-hidden="true">✓</span>{' '}
                {giftRedemption || balanceRedemption ? 'Pagado con tu regalo' : 'Pago aprobado'}
              </span>
            ) : (
              <span className="inline-flex w-fit items-center gap-2 rounded-full bg-amber-500 px-3.5 py-1.5 text-sm font-bold text-white shadow-sm">
                <span aria-hidden="true">⏳</span> Pago por confirmar
              </span>
            )}
          </div>

          <ul className="space-y-3 p-5 sm:p-6">
            {items.map((item) => (
              <li
                key={item.id}
                className="flex flex-col gap-4 rounded-xl border border-[hsl(var(--primary))]/20 bg-primary-soft p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
              >
                <div className="flex items-center gap-4">
                  <span
                    aria-hidden="true"
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--primary))] text-2xl text-[hsl(var(--primary-foreground))] shadow-md shadow-[hsl(var(--primary))]/20"
                  >
                    ✦
                  </span>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-[hsl(var(--primary))]">
                      Tu producto
                    </p>
                    <p className="mt-0.5 text-lg font-bold leading-tight sm:text-xl">
                      {item.name}
                    </p>
                    <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
                      {[visibleVariantName(item.variantName), `Cantidad: ${item.quantity}`].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 text-xl font-bold text-[hsl(var(--primary))] sm:text-2xl">
                  {formatDecimal(item.totalAmount, order.currency)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between border-t border-[hsl(var(--border))] bg-[hsl(var(--muted))]/50 px-6 py-4">
            <span className="font-semibold text-[hsl(var(--muted-foreground))]">
              {isPaid ? 'Total pagado' : 'Total por pagar'}
            </span>
            <span className="text-2xl font-extrabold text-[hsl(var(--foreground))]">
              {formatDecimal(order.totalAmount, order.currency)}
            </span>
          </div>
        </section>
      )}

      {pendingReports.length > 0 && (
        <div className="mt-8 rounded-xl border-2 border-[hsl(var(--primary))]/30 bg-[hsl(var(--primary-soft))]/70 p-6 shadow-sm">
          <h2 className="flex items-center gap-3 text-2xl font-bold tracking-tight text-[hsl(var(--primary))]">
            <span
              aria-hidden="true"
              className="h-6 w-6 shrink-0 animate-spin rounded-full border-[3px] border-[hsl(var(--primary))]/25 border-t-[hsl(var(--primary))]"
            />
            Tus reportes se están generando
          </h2>
          <p className="mt-3 text-base font-medium leading-relaxed text-[hsl(var(--foreground))]/80">
            Algunos reportes usan generación dinámica. Ya estamos preparándolos y te los
            enviaremos por correo en cuanto estén listos. El tiempo estimado es de 5 a
            30 minutos.
          </p>
          <ul className="mt-4 space-y-2 text-base">
            {pendingReports.map((report, index) => (
              <li
                key={`${report.name ?? 'reporte'}-${index}`}
                className="flex flex-col gap-3 rounded-xl border border-[hsl(var(--primary))]/20 bg-[hsl(var(--card))] p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="flex items-center gap-3 font-bold">
                  <span
                    aria-hidden="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--primary-soft))] text-[hsl(var(--primary))]"
                  >
                    ✦
                  </span>
                  {report.name ?? 'Reporte'}
                </span>
                <span className="w-fit rounded-full border border-[hsl(var(--primary))]/20 bg-[hsl(var(--primary-soft))] px-3 py-1 text-sm font-bold text-[hsl(var(--primary))]">
                  {reportStatusLabels[report.status] ?? report.status}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {readyReports.length > 0 && (
        <div className="mt-8">
          <h2 className="mb-1 text-xl font-semibold">Tus reportes</h2>
          <p className="mb-3 text-sm text-[hsl(var(--muted-foreground))]">
            👇 Abre la vista web o descarga el PDF de cada reporte.
          </p>
          <ul className="space-y-3">
            {readyReports.map((report) => (
              <li
                key={`${report.name}-${report.pdfUrl}`}
                className="rounded-xl border border-[hsl(var(--border))] p-4"
              >
                <p className="font-medium">{report.name}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {report.previewUrl && (
                    <a
                      href={report.previewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 rounded-lg border border-[hsl(var(--border))] px-4 py-2 text-sm font-medium hover:bg-[hsl(var(--muted))]"
                    >
                      Ver reporte
                    </a>
                  )}
                  <a
                    href={report.pdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-[hsl(var(--border))] px-4 py-2 text-sm font-medium hover:bg-[hsl(var(--muted))]"
                  >
                    Descargar PDF
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {downloads.length > 0 && (
        <div className="mt-8">
          <h2 className="mb-1 text-xl font-semibold">Tus descargas</h2>
          <p className="mb-3 text-sm text-[hsl(var(--muted-foreground))]">
            👇 Da clic en un botón para descargar tu archivo.
          </p>
          {order && downloads.some((download) => isProtectedUrl(download.fileUrl)) && (
            <p className="mb-3 rounded-lg border border-[hsl(var(--primary)/0.2)] bg-[hsl(var(--primary-soft))] px-4 py-3 text-base">
              🔒 Tu contraseña para abrir el archivo es tu correo, en minúsculas:{' '}
              <strong className="break-all">{pdfPasswordFor(order.customerEmail)}</strong>
            </p>
          )}
          <ul className="space-y-2">
            {downloads.map((download) => (
              <li key={download.token}>
                <a
                  href={`/api/descargas/${download.token}`}
                  className="inline-flex items-center gap-2 rounded-lg border border-[hsl(var(--border))] px-5 py-2.5 text-base font-medium hover:bg-[hsl(var(--muted))]"
                >
                  ⬇️ {download.fileName}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {failedReports.length > 0 && (
        <p className="mt-8 text-center text-sm text-red-500">
          Hay reportes que aún no pudieron terminarse. Intenta actualizar esta página
          más tarde.
        </p>
      )}

      {/* Con tarjetas de regalo la postal ya se ofrece junto a cada código, con el regalo dentro. */}
      {isPaid && giftCards.length === 0 && isPostalNavidadActive() && (
        <section
          aria-labelledby="postal-navidad"
          className="mt-10 rounded-2xl border-2 border-[hsl(var(--primary))]/25 bg-[hsl(var(--primary-soft))]/60 p-6 text-center"
        >
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[hsl(var(--primary))]">
            Un detalle de Navidad
          </p>
          <h2 id="postal-navidad" className="mt-1 text-2xl font-bold tracking-tight">
            Envía una postal con un deseo para 2027
          </h2>
          <p className="mt-2 text-base leading-relaxed text-[hsl(var(--foreground))]/85">
            Crea gratis una postal animada con música, dedícasela a alguien especial y
            compártela por WhatsApp o en tus historias.
          </p>
          <a
            href={POSTAL_NAVIDAD_URL}
            target="_blank"
            rel="noopener"
            className="mt-4 inline-block rounded-lg bg-[hsl(var(--primary))] px-5 py-2.5 font-medium text-[hsl(var(--primary-foreground))]"
          >
            Crear mi postal →
          </a>
        </section>
      )}

      <div className="mt-10 text-center">
        <Link href="/" className="underline underline-offset-4">
          Seguir comprando
        </Link>
      </div>
    </div>
  );
}
