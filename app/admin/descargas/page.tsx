import Link from 'next/link';
import { ExtraDownloadButton } from '@/components/admin/extra-download-button';
import { adminHref } from '@/lib/admin-path';
import {
  customerName,
  eventsOf,
  filterGrants,
  grantCountries,
  grantState,
  GRANT_STATE_LABEL,
  summarizeGrants,
  type GrantState,
} from '@/lib/admin/protected-grants';
import { protectedGrants } from '@/lib/protected-downloads';
import { pdfPasswordFor } from '@/lib/protected-files';

export const dynamic = 'force-dynamic';

const fmt = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Mexico_City',
});

const STATE_CLASS: Record<GrantState, string> = {
  'sin-descargar': 'text-[hsl(var(--muted-foreground))]',
  'con-descargas': 'text-green-600',
  'en-el-limite': 'text-amber-600',
};

const input =
  'rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-2 text-sm';

type SearchParams = { q?: string; producto?: string; estado?: string };

export default async function DescargasPage({ searchParams }: { searchParams: SearchParams }) {
  const all = await protectedGrants();
  const products = Array.from(new Map(all.map((row) => [row.productId, row.productName])));
  const rows = filterGrants(all, searchParams);
  const summary = summarizeGrants(rows);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Descargas protegidas</h1>
      <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
        Quién compró cada PDF con contraseña, con qué correo se abre y cuántas veces lo ha bajado.
      </p>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Copias vendidas" value={summary.copies} />
        <Stat label="Descargas" value={summary.downloads} />
        <Stat label="Sin descargar" value={summary.never} />
        <Stat label="En el límite" value={summary.atLimit} />
      </div>

      <form className="mt-6 flex flex-wrap gap-2" method="get">
        <input
          name="q"
          defaultValue={searchParams.q ?? ''}
          placeholder="Correo, pedido o nombre"
          aria-label="Buscar por correo, pedido o nombre"
          className={`${input} min-w-[220px] flex-1`}
        />
        <select name="producto" defaultValue={searchParams.producto ?? ''} aria-label="Producto" className={input}>
          <option value="">Todos los productos</option>
          {products.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select name="estado" defaultValue={searchParams.estado ?? ''} aria-label="Estado" className={input}>
          <option value="">Todos los estados</option>
          {Object.entries(GRANT_STATE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="rounded-lg bg-[hsl(var(--primary))] px-4 py-2 text-sm font-medium text-[hsl(var(--primary-foreground))]">
          Buscar
        </button>
      </form>

      {rows.length === 0 ? (
        <p className="mt-8 text-sm text-[hsl(var(--muted-foreground))]">
          {all.length === 0 ? 'Todavía no se vende ningún PDF protegido.' : 'Nada coincide con la búsqueda.'}
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-xl border border-[hsl(var(--border))]">
          <table className="w-full text-sm">
            <thead className="bg-[hsl(var(--muted))] text-left text-xs uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
              <tr>
                <th className="px-4 py-3 font-medium">Comprador y contraseña</th>
                <th className="px-4 py-3 font-medium">Pedido</th>
                <th className="px-4 py-3 font-medium">Descargas</th>
                <th className="px-4 py-3 font-medium">Última</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--border))]">
              {rows.map((row) => {
                const state = grantState(row);
                const events = eventsOf(row);
                const countries = grantCountries(events);
                return (
                  <tr key={row.id} className="align-top">
                    <td className="px-4 py-3">
                      <div>{customerName(row) || '—'}</div>
                      <div className="select-all break-all font-medium">{pdfPasswordFor(row.email)}</div>
                      <div className="text-xs text-[hsl(var(--muted-foreground))]">{row.productName}</div>
                    </td>
                    <td className="px-4 py-3">
                      <Link href={adminHref(`/pedidos/${row.orderId}`)} className="text-[hsl(var(--primary))] hover:underline">
                        {row.orderNumber}
                      </Link>
                      <div className="text-xs text-[hsl(var(--muted-foreground))]">{fmt.format(row.createdAt)}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium tabular-nums">
                        {row.used} de {row.limit ?? '∞'}
                      </div>
                      <div className={`text-xs ${STATE_CLASS[state]}`}>{GRANT_STATE_LABEL[state]}</div>
                    </td>
                    <td className="px-4 py-3">
                      {events[0] ? (
                        <>
                          <div>{fmt.format(new Date(events[0].at))}</div>
                          <div className={`text-xs ${countries.length > 1 ? 'text-amber-600' : 'text-[hsl(var(--muted-foreground))]'}`}>
                            {[countries.join(', '), events[0].device].filter(Boolean).join(' · ')}
                          </div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <ExtraDownloadButton grantId={row.id} label={pdfPasswordFor(row.email)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-[hsl(var(--border))] p-4">
      <div className="text-xs text-[hsl(var(--muted-foreground))]">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}
