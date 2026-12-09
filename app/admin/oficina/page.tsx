import Link from 'next/link';
import { desc, eq, sql } from 'drizzle-orm';
import { adminHref } from '@/lib/admin-path';
import { db } from '@/lib/db';
import { adminAuditLog, orders } from '@/lib/db/schema';
import { formatDecimal } from '@/lib/money';
import { OFFICE_PAYMENT_LABEL, type OfficePaymentMethod } from '@/lib/office/order-input';
import {
  OFFICE_SYSTEMS,
  OFFICE_SYSTEM_LABEL,
  isOfficeSystem,
  officeUrl,
} from '@/lib/office/systems';
import { OfficeAccessPanel } from '@/components/admin/office-access-panel';

export const dynamic = 'force-dynamic';

const fmtDateTime = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

const ACTION_LABEL: Record<string, string> = {
  'office_order.create': 'Venta registrada',
  'office_order.hook': 'Alta/renovación en sistema',
  'access.lookup': 'Consulta de cuenta',
  'access.resend': 'Reenvío de accesos',
};

const STATUS_STYLE: Record<string, string> = {
  ok: 'text-green-600',
  error: 'text-red-600',
  not_configured: 'text-amber-600',
};

const STATUS_LABEL: Record<string, string> = { ok: 'OK', error: 'Error', not_configured: 'Sin conectar' };

const RESULT_LABEL: Record<string, string> = {
  created: 'cuenta creada',
  renewed: 'renovado',
  already_applied: 'ya aplicado',
};

/** Qué hizo el sistema externo, en una línea (según su respuesta). */
function outcome(detail: Record<string, unknown>): string {
  const response = detail.response as Record<string, unknown> | null | undefined;
  const results = Array.isArray(response?.results) ? (response.results as Record<string, unknown>[]) : [];
  if (results.length) {
    return results
      .map((r) => RESULT_LABEL[String(r.action)] ?? String(r.action ?? ''))
      .filter(Boolean)
      .join(', ');
  }
  if (response && typeof response === 'object') {
    if (response.exists === false) return 'sin cuenta';
    if (typeof response.error === 'string') return response.error;
    if (response.status === 'sent') return 'correo enviado';
    if (typeof response.planCode === 'string') {
      return `${response.planCode}${typeof response.status === 'string' ? ` · ${response.status}` : ''}`;
    }
  }
  if (typeof detail.error === 'string') return detail.error;
  if (typeof detail.totalAmount === 'string') return `Total $${detail.totalAmount}`;
  return '';
}

export default async function AdminOffice({ searchParams }: { searchParams: { email?: string } }) {
  const emailFilter = searchParams.email?.trim().toLowerCase() || null;

  const systems = OFFICE_SYSTEMS.map((value) => ({
    value,
    label: OFFICE_SYSTEM_LABEL[value],
    configured: !!officeUrl(value, 'account-lookup'),
  }));

  const officeOrders = await db
    .select()
    .from(orders)
    .where(
      emailFilter
        ? sql`${orders.metadata}->>'origin' = 'office' and lower(${orders.customerEmail}) = ${emailFilter}`
        : sql`${orders.metadata}->>'origin' = 'office'`,
    )
    .orderBy(desc(orders.createdAt))
    .limit(30);

  const log = await db
    .select()
    .from(adminAuditLog)
    .where(emailFilter ? eq(adminAuditLog.customerEmail, emailFilter) : undefined)
    .orderBy(desc(adminAuditLog.createdAt))
    .limit(100);

  const orderNumber = new Map(officeOrders.map((o) => [o.id, o.number]));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Ventas de oficina</h1>
        <Link
          href={adminHref('/oficina/nueva')}
          className="rounded-lg bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] px-4 py-2 text-sm font-medium"
        >
          + Nueva venta
        </Link>
      </div>

      <OfficeAccessPanel systems={systems} />

      <form className="flex flex-wrap items-center gap-3 text-sm">
        <input
          type="email"
          name="email"
          defaultValue={emailFilter ?? ''}
          placeholder="Filtrar por correo del cliente"
          className="min-w-[16rem] rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-2"
        />
        <button type="submit" className="rounded-lg border border-[hsl(var(--border))] px-4 py-2">
          Filtrar
        </button>
        {emailFilter && (
          <Link href={adminHref('/oficina')} className="hover:underline">
            Quitar filtro
          </Link>
        )}
      </form>

      <section className="space-y-3">
        <h2 className="font-medium">Ventas registradas</h2>
        {officeOrders.length === 0 ? (
          <p className="text-sm text-[hsl(var(--muted-foreground))]">Aún no hay ventas de oficina.</p>
        ) : (
          <div className="overflow-x-auto border border-[hsl(var(--border))] rounded-xl">
            <table className="w-full text-sm">
              <thead className="text-left text-[hsl(var(--muted-foreground))] border-b border-[hsl(var(--border))]">
                <tr>
                  <th className="px-4 py-3 font-medium">Pedido</th>
                  <th className="px-4 py-3 font-medium">Cliente</th>
                  <th className="px-4 py-3 font-medium">Pago</th>
                  <th className="px-4 py-3 font-medium">Total</th>
                  <th className="px-4 py-3 font-medium">Registró</th>
                  <th className="px-4 py-3 font-medium">Fecha</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[hsl(var(--border))]">
                {officeOrders.map((o) => {
                  const meta = o.metadata as {
                    createdBy?: { email?: string; name?: string | null };
                    officePayment?: { method?: OfficePaymentMethod; reference?: string | null };
                  };
                  const method = meta.officePayment?.method;
                  return (
                    <tr key={o.id}>
                      <td className="px-4 py-3 font-medium">
                        <Link href={adminHref(`/pedidos/${o.id}`)} className="hover:underline">
                          {o.number}
                        </Link>
                        {o.status === 'pending' && <span className="ml-2 text-red-600">sin completar</span>}
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          href={adminHref(`/oficina?email=${encodeURIComponent(o.customerEmail)}`)}
                          className="hover:underline"
                        >
                          {o.customerEmail}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        {method ? OFFICE_PAYMENT_LABEL[method] : '—'}
                        {meta.officePayment?.reference ? (
                          <span className="text-[hsl(var(--muted-foreground))]"> · {meta.officePayment.reference}</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">{formatDecimal(o.totalAmount, o.currency)}</td>
                      <td className="px-4 py-3">{meta.createdBy?.name ?? meta.createdBy?.email ?? '—'}</td>
                      <td className="px-4 py-3 text-[hsl(var(--muted-foreground))]">{fmtDateTime.format(o.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-medium">Bitácora</h2>
        {log.length === 0 ? (
          <p className="text-sm text-[hsl(var(--muted-foreground))]">Sin movimientos.</p>
        ) : (
          <div className="overflow-x-auto border border-[hsl(var(--border))] rounded-xl">
            <table className="w-full text-sm">
              <thead className="text-left text-[hsl(var(--muted-foreground))] border-b border-[hsl(var(--border))]">
                <tr>
                  <th className="px-4 py-3 font-medium">Fecha</th>
                  <th className="px-4 py-3 font-medium">Admin</th>
                  <th className="px-4 py-3 font-medium">Acción</th>
                  <th className="px-4 py-3 font-medium">Sistema</th>
                  <th className="px-4 py-3 font-medium">Cliente</th>
                  <th className="px-4 py-3 font-medium">Resultado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[hsl(var(--border))]">
                {log.map((entry) => {
                  const detail = (entry.detail ?? {}) as Record<string, unknown>;
                  const number = entry.orderId
                    ? (orderNumber.get(entry.orderId) ?? (typeof detail.number === 'string' ? detail.number : null))
                    : null;
                  const summary = outcome(detail);
                  return (
                    <tr key={entry.id} className="align-top">
                      <td className="px-4 py-3 whitespace-nowrap text-[hsl(var(--muted-foreground))]">
                        {fmtDateTime.format(entry.createdAt)}
                      </td>
                      <td className="px-4 py-3">{entry.actorEmail}</td>
                      <td className="px-4 py-3">
                        {ACTION_LABEL[entry.action] ?? entry.action}
                        {entry.orderId && (
                          <>
                            {' · '}
                            <Link href={adminHref(`/pedidos/${entry.orderId}`)} className="hover:underline">
                              {number ?? 'pedido'}
                            </Link>
                          </>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {entry.system && isOfficeSystem(entry.system) ? OFFICE_SYSTEM_LABEL[entry.system] : '—'}
                      </td>
                      <td className="px-4 py-3">{entry.customerEmail ?? '—'}</td>
                      <td className="px-4 py-3">
                        <span className={STATUS_STYLE[entry.status] ?? ''}>
                          {STATUS_LABEL[entry.status] ?? entry.status}
                        </span>
                        {typeof detail.httpStatus === 'number' && (
                          <span className="text-[hsl(var(--muted-foreground))]"> · HTTP {detail.httpStatus}</span>
                        )}
                        {summary && <span className="block text-[hsl(var(--muted-foreground))]">{summary}</span>}
                        <details className="mt-1">
                          <summary className="cursor-pointer text-xs text-[hsl(var(--muted-foreground))]">
                            Detalle
                          </summary>
                          <pre className="mt-2 max-w-md overflow-x-auto whitespace-pre-wrap text-xs">
                            {JSON.stringify(detail, null, 2)}
                          </pre>
                        </details>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
