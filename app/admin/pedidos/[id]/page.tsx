import Link from 'next/link';
import { notFound } from 'next/navigation';
import { asc, desc, eq } from 'drizzle-orm';
import { ExtraDownloadButton } from '@/components/admin/extra-download-button';
import { OfficeOrderRetry } from '@/components/admin/office-order-retry';
import { adminHref } from '@/lib/admin-path';
import { db } from '@/lib/db';
import {
  adminAuditLog,
  digitalAssets,
  downloadGrants,
  emailMessages,
  generatedReports,
  orderItems,
  orders,
} from '@/lib/db/schema';
import {
  EMAIL_KIND_LABEL,
  EMAIL_STATUS_LABEL,
  emailStatusClass,
  formatUsd,
} from '@/lib/admin/email-labels';
import { itemsForOrders } from '@/lib/admin/order-items';
import { ITEM_KIND_LABEL, isTestOrder } from '@/lib/admin/order-kinds';
import { formatDecimal } from '@/lib/money';
import { downloadEvents, isProtectedUrl, pdfPasswordFor } from '@/lib/protected-files';
import { REGIMEN_FISCAL, USO_CFDI } from '@/lib/sat-catalog';
import { orderOriginOf } from '@/lib/external-purchase';
import { OFFICE_PAYMENT_LABEL, type OfficePaymentMethod } from '@/lib/office/order-input';
import { OFFICE_SYSTEM_LABEL, isOfficeSystem } from '@/lib/office/systems';
import { giftBalancesForAdmin, giftCardsForAdmin } from '@/lib/gift-admin';
import { giftBalanceExpiryLabel } from '@/lib/gift-balance';
import { giftCodeHoldOf, giftHoldTransfersOf } from '@/lib/gift-hold';
import { paymentHoldOf, paymentHoldReasonText } from '@/lib/payment-hold';
import { giftRevocationsOf } from '@/lib/gift-revoke';
import { maskGiftCode } from '@/lib/gift-code';
import { visibleVariantName } from '@/lib/variant-name';

export const dynamic = 'force-dynamic';

const fmtDate = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'America/Mexico_City',
});
const fmtShort = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Mexico_City',
});

const REPORT_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  queued: 'En cola',
  running: 'Generando',
  ready: 'Listo',
  error: 'Error',
  skipped: 'Omitido',
  failed: 'Fallido',
};

function reportStatusClass(status: string): string {
  if (status === 'ready') return 'text-green-600';
  if (status === 'error' || status === 'failed') return 'text-red-500';
  return 'text-amber-600';
}

const REGIMEN_LABEL = new Map(REGIMEN_FISCAL);
const USO_LABEL = new Map(USO_CFDI);

type Address = {
  name?: string;
  line1?: string;
  exteriorNumber?: string | null;
  line2?: string | null;
  neighborhood?: string | null;
  crossStreets?: string | null;
  city?: string;
  state?: string | null;
  postalCode?: string;
  country?: string;
  phone?: string | null;
};

type Billing = {
  rfc?: string;
  razonSocial?: string;
  regimenFiscal?: string;
  usoCfdi?: string;
  postalCode?: string;
  email?: string | null;
};

export default async function OrderDetail({ params }: { params: { id: string } }) {
  const [order] = await db.select().from(orders).where(eq(orders.id, params.id)).limit(1);
  if (!order) notFound();

  const [itemsByOrder, reports, emails, audit] = await Promise.all([
    itemsForOrders([order.id]),
    db
      .select()
      .from(generatedReports)
      .where(eq(generatedReports.orderId, order.id))
      .orderBy(asc(generatedReports.createdAt)),
    db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.orderId, order.id))
      .orderBy(desc(emailMessages.sentAt)),
    db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.orderId, order.id))
      .orderBy(asc(adminAuditLog.createdAt)),
  ]);
  const office = orderOriginOf(order.metadata);
  const officePayment = (order.metadata as { officePayment?: { method?: OfficePaymentMethod; reference?: string | null } })
    .officePayment;
  const items = itemsByOrder.get(order.id) ?? [];
  const withUsage = reports.filter((r) => r.usage);
  const tokenCost = withUsage.reduce((sum, r) => sum + (r.usage?.tokenCostUsd ?? 0), 0);
  const productionCost = withUsage.reduce((sum, r) => sum + (r.usage?.productionCostUsd ?? 0), 0);
  const downloads = await db
    .select({
      id: downloadGrants.id,
      token: downloadGrants.token,
      fileName: digitalAssets.fileName,
      fileUrl: digitalAssets.fileUrl,
      used: downloadGrants.downloadsUsed,
      limit: downloadGrants.downloadLimit,
      itemMetadata: orderItems.metadata,
    })
    .from(downloadGrants)
    .innerJoin(digitalAssets, eq(downloadGrants.digitalAssetId, digitalAssets.id))
    .innerJoin(orderItems, eq(downloadGrants.orderItemId, orderItems.id))
    .where(eq(downloadGrants.orderId, order.id));

  const [gift, balance] = await Promise.all([giftCardsForAdmin(order), giftBalancesForAdmin(order)]);
  // Tarjeta de regalo apartada por este pedido pendiente, o pedido cobrado y retenido.
  const giftHold = giftCodeHoldOf(order.metadata);
  const paymentHold = paymentHoldOf(order.metadata);
  // Traspasos del apartado entre pedidos, y tarjetas desactivadas por reembolso o contracargo.
  const holdTransfers = giftHoldTransfersOf(order.metadata);
  const revocations = giftRevocationsOf(order.metadata);

  const addr = (order.shippingAddress ?? null) as Address | null;
  const billing = (order.billingInfo ?? null) as Billing | null;

  return (
    <div>
      <Link href={adminHref('/pedidos')} className="text-sm text-[hsl(var(--muted-foreground))] hover:underline">
        ← Pedidos
      </Link>
      <div className="mt-2 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{order.number}</h1>
        <div className="flex items-center gap-2">
          {isTestOrder(order) && (
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-sm text-amber-600">
              Prueba
            </span>
          )}
          <span className="rounded-full border border-[hsl(var(--border))] px-3 py-1 text-sm">
            {paymentHold ? 'retenido' : order.status}
          </span>
        </div>
      </div>
      <p className="text-sm text-[hsl(var(--muted-foreground))] mt-1">
        {fmtDate.format(order.createdAt)}
        {order.paidAt ? ` · pagado ${fmtDate.format(order.paidAt)}` : ''}
      </p>

      {paymentHold && (
        <div className="mt-6 rounded-xl border-2 border-red-600/50 bg-red-600/10 p-4 text-sm leading-relaxed">
          <p className="text-base font-semibold text-red-700 dark:text-red-400">
            Cobrado y retenido: este pedido no se entregó
          </p>
          <p className="mt-1">
            Se cobraron {formatDecimal(paymentHold.amount, order.currency)}
            {paymentHold.paymentId ? <> (pago <span className="font-mono">{paymentHold.paymentId}</span>)</> : null}.{' '}
            {paymentHoldReasonText(paymentHold)}{' '}
            {paymentHold.rivalOrder && (
              <Link
                href={adminHref(`/pedidos/${paymentHold.rivalOrder.id}`)}
                className="underline underline-offset-4"
              >
                Ver {paymentHold.rivalOrder.number}
              </Link>
            )}
          </p>
          <p className="mt-1">
            No se activó ningún producto ni se generaron descargas, reportes o correo al cliente.
          </p>
          <p className="mt-2 font-semibold">
            Reembolsar lo cobrado o entregar a mano (por ejemplo, con una venta de oficina en
            cortesía) y avisarle al cliente.
          </p>
        </div>
      )}

      {(holdTransfers.length > 0 || revocations.length > 0) && (
        <div className="mt-6 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm leading-relaxed">
          {holdTransfers.map((transfer) => {
            const other = transfer.from.id === order.id ? transfer.to : transfer.from;
            const gave = transfer.from.id === order.id;
            return (
              <p key={`${transfer.at}-${transfer.from.id}`}>
                {fmtShort.format(new Date(transfer.at))}: el apartado de la tarjeta{' '}
                <span className="font-mono">{maskGiftCode(transfer.code)}</span>{' '}
                {gave ? 'pasó de este pedido a' : 'llegó a este pedido desde'}{' '}
                <Link href={adminHref(`/pedidos/${other.id}`)} className="underline underline-offset-4">
                  {other.number}
                </Link>{' '}
                {transfer.reason === 'retry'
                  ? '(el cliente volvió a intentar la compra).'
                  : gave
                    ? '(ese pedido se pagó y este seguía sin pagar).'
                    : '(este pedido se pagó y aquel seguía sin pagar).'}
              </p>
            );
          })}
          {revocations.map((revocation) => (
            <div key={revocation.key} className={holdTransfers.length > 0 ? 'mt-2' : ''}>
              <p className="font-semibold">
                {fmtShort.format(new Date(revocation.at))}: el pago {revocation.paymentId}{' '}
                {revocation.status === 'refunded'
                  ? 'se reembolsó'
                  : revocation.status === 'charged_back'
                    ? 'tuvo un contracargo'
                    : 'entró en disputa'}
                . Tarjetas de regalo desactivadas: {revocation.deactivated.length}.
              </p>
              {revocation.deactivated.map((entry) => (
                <p key={entry.code} className="font-mono">
                  {maskGiftCode(entry.code)}
                  {entry.amount ? ` · ${formatDecimal(entry.amount, order.currency)}` : ''}
                </p>
              ))}
              {revocation.spent.map((entry) => (
                <p key={entry.code}>
                  Ya gastada: <span className="font-mono">{maskGiftCode(entry.code)}</span> ·{' '}
                  {formatDecimal(entry.amount, order.currency)} en{' '}
                  <Link href={adminHref(`/pedidos/${entry.orderId}`)} className="underline underline-offset-4">
                    {entry.orderNumber}
                  </Link>
                </p>
              ))}
            </div>
          ))}
        </div>
      )}

      <div className="mt-8 grid md:grid-cols-2 gap-6">
        <Card title="Cliente">
          <Row k="Nombre" v={`${order.customerFirstName ?? ''} ${order.customerLastName ?? ''}`.trim() || '—'} />
          <Row k="Correo" v={order.customerEmail} />
          <Row k="Teléfono" v={order.customerPhone ?? '—'} />
          <Row k="Nacimiento" v={order.customerBirthDate ?? '—'} />
        </Card>

        <Card title="Pago">
          <Row k="Proveedor" v={order.provider} />
          <Row k="Checkout ID" v={order.externalCheckoutId ?? '—'} />
          <Row k="Payment Intent" v={order.externalPaymentIntentId ?? '—'} />
          <Row k="Cupón" v={order.discountCode ?? '—'} />
          {giftHold && order.status === 'pending' && (
            <p className="mt-2 text-sm">
              La tarjeta de regalo quedó apartada para este pedido. Si no se paga y se cancela, se
              libera sola.
            </p>
          )}
          {gift.purchasedIn && (
            <p className="mt-2 text-sm">
              Canje de una tarjeta de regalo comprada en el pedido{' '}
              <Link href={adminHref(`/pedidos/${gift.purchasedIn.id}`)} className="underline underline-offset-4">
                {gift.purchasedIn.number}
              </Link>
              .
            </p>
          )}
          {balance.usedHere && (
            <div className="mt-2 space-y-1 text-sm">
              <p>
                Pagó {formatDecimal(balance.usedHere.used, order.currency)} con saldo de una tarjeta de
                regalo
                {balance.usedHere.origin ? (
                  <>
                    {' '}
                    {balance.usedHere.origin.kind === 'purchase'
                      ? 'comprada en el pedido'
                      : 'que sobró del pedido'}{' '}
                    <Link
                      href={adminHref(`/pedidos/${balance.usedHere.origin.id}`)}
                      className="underline underline-offset-4"
                    >
                      {balance.usedHere.origin.number}
                    </Link>
                  </>
                ) : null}
                .
              </p>
              {balance.usedHere.remainder && (
                <p>
                  Le sobraron {formatDecimal(balance.usedHere.remainder.amount, order.currency)}: se
                  emitió el código <span className="font-mono">{balance.usedHere.remainder.code}</span>{' '}
                  (vence el {giftBalanceExpiryLabel(balance.usedHere.remainder.expiresAt)}).
                </p>
              )}
            </div>
          )}
        </Card>

        {balance.issued.length > 0 && (
          <Card title="Tarjetas de saldo de este pedido" wide>
            <ul className="space-y-2 text-sm">
              {balance.issued.map((card) => (
                <li key={card.code} className="flex flex-wrap justify-between gap-2">
                  <span>
                    <span className="font-mono">{card.code}</span> ·{' '}
                    {formatDecimal(card.amount, order.currency)}
                    {card.paid && card.paid !== card.amount
                      ? ` (pagó ${formatDecimal(card.paid, order.currency)})`
                      : ''}{' '}
                    · vence el {giftBalanceExpiryLabel(card.expiresAt)}
                  </span>
                  {card.redeemedBy ? (
                    <span>
                      Usó {formatDecimal(card.redeemedBy.used, order.currency)} en{' '}
                      <Link href={adminHref(`/pedidos/${card.redeemedBy.id}`)} className="underline underline-offset-4">
                        {card.redeemedBy.number}
                      </Link>
                      {card.redeemedBy.remainder
                        ? ` · sobró ${formatDecimal(card.redeemedBy.remainder.amount, order.currency)} (${card.redeemedBy.remainder.code})`
                        : ''}
                    </span>
                  ) : card.heldBy ? (
                    <span className="text-amber-600">
                      Apartada en{' '}
                      <Link href={adminHref(`/pedidos/${card.heldBy.id}`)} className="underline underline-offset-4">
                        {card.heldBy.number}
                      </Link>{' '}
                      (sin pagar)
                    </span>
                  ) : card.active ? (
                    <span className="text-green-600">Sin usar</span>
                  ) : (
                    <span className="text-amber-600">Desactivada</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-[hsl(var(--muted-foreground))]">
              Cada código es saldo de un solo uso para la tienda (no paga la Agenda 2027, los
              paquetes, el libro ni otras tarjetas). Lo que sobra de una compra se emite en un código
              nuevo. Para cancelar una tarjeta (por ejemplo, si se reembolsa este pedido), desactiva
              su código en Cupones.
            </p>
          </Card>
        )}

        {gift.issued.length > 0 && (
          <Card title="Tarjetas de regalo de este pedido" wide>
            <ul className="space-y-1 text-sm">
              {gift.issued.map((card) => (
                <li key={card.code} className="flex flex-wrap justify-between gap-2">
                  <span className="font-mono">{card.code}</span>
                  {card.redeemedBy ? (
                    <span>
                      Canjeada en{' '}
                      <Link href={adminHref(`/pedidos/${card.redeemedBy.id}`)} className="underline underline-offset-4">
                        {card.redeemedBy.number}
                      </Link>
                    </span>
                  ) : card.heldBy ? (
                    <span className="text-amber-600">
                      Apartada en{' '}
                      <Link href={adminHref(`/pedidos/${card.heldBy.id}`)} className="underline underline-offset-4">
                        {card.heldBy.number}
                      </Link>{' '}
                      (sin pagar)
                    </span>
                  ) : card.active ? (
                    <span className="text-green-600">Sin canjear</span>
                  ) : (
                    <span className="text-amber-600">Desactivada</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-[hsl(var(--muted-foreground))]">
              Cada código vale por una Agenda 2027 con envío estándar. Para cancelar una tarjeta
              (por ejemplo, si se reembolsa este pedido), desactiva su código en Cupones.
            </p>
          </Card>
        )}

        {office.origin === 'office' && (
          <Card title="Venta de oficina" wide>
            <Row k="Registró" v={office.createdBy ? (office.createdBy.name ? `${office.createdBy.name} · ${office.createdBy.email}` : office.createdBy.email) : '—'} />
            <Row k="Forma de pago" v={officePayment?.method ? OFFICE_PAYMENT_LABEL[officePayment.method] : '—'} />
            <Row k="Referencia" v={officePayment?.reference ?? '—'} />
            {order.note && <Row k="Nota" v={order.note} />}
            {audit.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {audit.map((entry) => {
                  const detail = (entry.detail ?? {}) as { httpStatus?: number | null; error?: string | null };
                  return (
                    <li key={entry.id} className="flex flex-wrap justify-between gap-2">
                      <span>
                        {entry.action === 'office_order.hook'
                          ? `Aviso a ${entry.system && isOfficeSystem(entry.system) ? OFFICE_SYSTEM_LABEL[entry.system] : 'sistema'}`
                          : 'Venta registrada'}
                        <span className="text-[hsl(var(--muted-foreground))]"> · {entry.actorEmail}</span>
                      </span>
                      <span className={entry.status === 'ok' ? 'text-green-600' : entry.status === 'error' ? 'text-red-600' : 'text-amber-600'}>
                        {entry.status === 'ok' ? 'OK' : entry.status === 'error' ? 'Error' : 'Sin conectar'}
                        {detail.httpStatus ? ` · HTTP ${detail.httpStatus}` : ''}
                        {entry.status !== 'ok' && detail.error ? ` · ${detail.error}` : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {['pending', 'paid', 'fulfilled'].includes(order.status) && (
              <OfficeOrderRetry orderId={order.id} pending={order.status === 'pending'} />
            )}
          </Card>
        )}

        {order.requiresShipping && (
          <Card title="Envío">
            <Row k="Método" v={order.shippingMethod ?? '—'} />
            {addr && (
              <p className="text-sm mt-2">
                {addr.name}
                <br />
                {addr.line1}
                {addr.exteriorNumber ? ` ${addr.exteriorNumber}` : ''}
                {addr.line2 ? `, ${addr.line2}` : ''}
                {addr.neighborhood && <><br />Colonia: {addr.neighborhood}</>}
                {addr.crossStreets && <><br />Entre calles y referencias para localizar tu domicilio: {addr.crossStreets}</>}
                <br />
                {addr.city}
                {addr.state ? `, ${addr.state}` : ''} {addr.postalCode}
                <br />
                {addr.country}
              </p>
            )}
          </Card>
        )}

        {order.requiresInvoice && (
          <Card title="Facturación (CFDI)">
            {billing ? (
              <>
                <Row k="RFC" v={billing.rfc ?? '—'} />
                <Row k="Razón social" v={billing.razonSocial ?? '—'} />
                <Row
                  k="Régimen"
                  v={
                    billing.regimenFiscal
                      ? (REGIMEN_LABEL.get(billing.regimenFiscal) ?? billing.regimenFiscal)
                      : '—'
                  }
                />
                <Row
                  k="Uso CFDI"
                  v={billing.usoCfdi ? (USO_LABEL.get(billing.usoCfdi) ?? billing.usoCfdi) : '—'}
                />
                <Row k="CP fiscal" v={billing.postalCode ?? '—'} />
                <Row k="Correo factura" v={billing.email || order.customerEmail} />
              </>
            ) : (
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Solicitó factura, sin datos fiscales registrados.
              </p>
            )}
          </Card>
        )}

        {reports.length > 0 && (
          <Card title="Reportes" wide>
            <ul className="divide-y divide-[hsl(var(--border))] text-sm">
              {reports.map((r) => {
                const previewUrl = (r.input as { previewUrl?: string | null } | null)?.previewUrl;
                return (
                  <li key={r.id} className="py-2 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{r.productName ?? r.reportKey}</span>
                      <span className={reportStatusClass(r.status)}>
                        {REPORT_STATUS_LABEL[r.status] ?? r.status}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]">
                      {r.url ? (
                        <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-[hsl(var(--primary))] hover:underline">
                          Abrir PDF ↗
                        </a>
                      ) : (
                        <span>Sin enlace todavía</span>
                      )}
                      {previewUrl && (
                        <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="text-[hsl(var(--primary))] hover:underline">
                          Vista web ↗
                        </a>
                      )}
                      {r.usage && (
                        <span>
                          {r.usage.totalTokens != null && `${r.usage.totalTokens.toLocaleString('es-MX')} tokens · `}
                          Tokens (USD) {formatUsd(r.usage.tokenCostUsd)} · Producción (USD) {formatUsd(r.usage.productionCostUsd)}
                          {r.usage.model && ` · ${r.usage.model}`}
                        </span>
                      )}
                      {r.error && r.status !== 'ready' && <span className="text-red-500">{r.error}</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
            {withUsage.length > 0 && (
              <p className="mt-3 border-t border-[hsl(var(--border))] pt-3 text-sm">
                Costo IA del pedido (USD): tokens <strong>{formatUsd(tokenCost)}</strong> · producción{' '}
                <strong>{formatUsd(productionCost)}</strong>
              </p>
            )}
          </Card>
        )}

        <Card title="Correos" wide>
          {emails.length === 0 ? (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              Sin correos registrados. El registro empezó con esta versión del admin.
            </p>
          ) : (
            <ul className="divide-y divide-[hsl(var(--border))] text-sm">
              {emails.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="font-medium">{EMAIL_KIND_LABEL[m.kind] ?? m.kind}</div>
                    <div className="break-all text-xs text-[hsl(var(--muted-foreground))]">
                      {m.toEmail} · {fmtShort.format(m.sentAt)}
                    </div>
                  </div>
                  <div className="text-right text-xs">
                    <div className={emailStatusClass(m.status)}>{EMAIL_STATUS_LABEL[m.status] ?? m.status}</div>
                    <div className="text-[hsl(var(--muted-foreground))]">
                      {m.openedAt ? `Abierto ${fmtShort.format(m.openedAt)}` : 'Sin abrir'}
                      {' · '}
                      {m.clickedAt ? `Clic ${fmtShort.format(m.clickedAt)}` : 'Sin clic'}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {downloads.length > 0 && (
          <Card title="Descargas">
            <ul className="space-y-1 text-sm">
              {downloads.map((d) => (
                <li key={d.token} className="py-1">
                  <div className="flex items-center justify-between gap-3">
                    <span>
                      {isProtectedUrl(d.fileUrl) ? '🔒 ' : ''}
                      {d.fileName}
                    </span>
                    <span className="flex items-center gap-2 whitespace-nowrap text-[hsl(var(--muted-foreground))]">
                      {d.limit != null ? `${d.used} de ${d.limit} descargas` : `${d.used} descargas`}
                      {isProtectedUrl(d.fileUrl) && (
                        <ExtraDownloadButton grantId={d.id} label={pdfPasswordFor(order.customerEmail)} />
                      )}
                    </span>
                  </div>
                  {isProtectedUrl(d.fileUrl) && (
                    <>
                      <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                        Se abre con:{' '}
                        <strong className="select-all break-all">{pdfPasswordFor(order.customerEmail)}</strong>
                      </p>
                      <ul className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                        {downloadEvents(d.itemMetadata, d.id).map((event) => (
                          <li key={event.at}>
                            {fmtShort.format(new Date(event.at))} · {[event.country, event.device].filter(Boolean).join(' · ')}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      <div className="mt-6 border border-[hsl(var(--border))] rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-[hsl(var(--border))]">
            {items.map((i) => (
              <tr key={i.id}>
                <td className="px-4 py-3">
                  {i.name}
                  {visibleVariantName(i.variantName) ? ` — ${visibleVariantName(i.variantName)}` : ''}
                  <span className="text-[hsl(var(--muted-foreground))]"> × {i.quantity}</span>
                  <span className="ml-2 rounded-full bg-[hsl(var(--muted))] px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                    {ITEM_KIND_LABEL[i.kind]}
                  </span>
                  <div className="text-xs text-[hsl(var(--muted-foreground))]">
                    {i.categoryName ?? 'Sin categoría'}
                  </div>
                </td>
                <td className="px-4 py-3 text-right">{formatDecimal(i.totalAmount, order.currency)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-[hsl(var(--border))]">
            <FootRow k="Subtotal" v={formatDecimal(order.subtotalAmount, order.currency)} />
            {parseFloat(order.discountAmount) > 0 && (
              <FootRow k="Descuento" v={`- ${formatDecimal(order.discountAmount, order.currency)}`} />
            )}
            {order.requiresShipping && (
              <FootRow k="Envío" v={formatDecimal(order.shippingAmount, order.currency)} />
            )}
            {parseFloat(order.taxAmount) > 0 && (
              <FootRow k="Impuestos" v={formatDecimal(order.taxAmount, order.currency)} />
            )}
            <FootRow k="Total" v={formatDecimal(order.totalAmount, order.currency)} bold />
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function Card({ title, children, wide }: { title: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`border border-[hsl(var(--border))] rounded-xl p-5${wide ? ' md:col-span-2' : ''}`}>
      <h2 className="font-medium mb-3">{title}</h2>
      {children}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3 text-sm py-0.5">
      <span className="text-[hsl(var(--muted-foreground))]">{k}</span>
      <span className="text-right break-all">{v}</span>
    </div>
  );
}

function FootRow({ k, v, bold }: { k: string; v: string; bold?: boolean }) {
  return (
    <tr className={bold ? 'font-semibold' : ''}>
      <td className="px-4 py-2 text-right text-[hsl(var(--muted-foreground))]">{k}</td>
      <td className="px-4 py-2 text-right w-40">{v}</td>
    </tr>
  );
}
