import Link from 'next/link';
import { asc, desc, eq } from 'drizzle-orm';
import { adminHref } from '@/lib/admin-path';
import { db } from '@/lib/db';
import { discountCodes, products } from '@/lib/db/schema';
import { formatDecimal } from '@/lib/money';
import { config } from '@/lib/config';
import { CouponForm } from '@/components/admin/coupon-form';
import { CouponEmailLimit } from '@/components/admin/coupon-email-limit';
import { isGiftCode } from '@/lib/gift-code';
import { isGiftBalanceCode } from '@/lib/gift-balance';

export const dynamic = 'force-dynamic';

const fmtDate = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });

export default async function AdminCoupons() {
  const allRows = await db.select().from(discountCodes).orderBy(desc(discountCodes.createdAt));
  // Los códigos de las tarjetas de regalo viven en la misma tabla, pero no son
  // cupones: se listan aparte para que no se mezclen ni se borren por error.
  const rows = allRows.filter((row) => !isGiftCode(row.code) && !isGiftBalanceCode(row.code));
  const giftRows = allRows.filter((row) => isGiftCode(row.code));
  const balanceRows = allRows.filter((row) => isGiftBalanceCode(row.code));
  const productList = await db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(eq(products.status, 'active'))
    .orderBy(asc(products.name));
  const productName = new Map(productList.map((p) => [p.id, p.name]));

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Cupones</h1>

      {rows.length > 0 && (
        <div className="overflow-x-auto border border-[hsl(var(--border))] rounded-xl">
          <table className="w-full text-sm">
            <thead className="text-left text-[hsl(var(--muted-foreground))] border-b border-[hsl(var(--border))]">
              <tr>
                <th className="px-4 py-3 font-medium">Código</th>
                <th className="px-4 py-3 font-medium">Descuento</th>
                <th className="px-4 py-3 font-medium">Aplica a</th>
                <th className="px-4 py-3 font-medium">Usos</th>
                <th className="px-4 py-3 font-medium">Máx. usos por correo</th>
                <th className="px-4 py-3 font-medium">Expira</th>
                <th className="px-4 py-3 font-medium">Estado</th>
                <th className="px-4 py-3 font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--border))]">
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-3 font-medium">
                    <Link href={adminHref(`/cupones/${c.id}/editar`)} className="hover:underline">
                      {c.code}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    {c.type === 'percent'
                      ? `${parseFloat(c.value)}%`
                      : formatDecimal(c.value, config.currency)}
                    {c.minSubtotal
                      ? ` (mín. ${formatDecimal(c.minSubtotal, config.currency)})`
                      : ''}
                  </td>
                  <td className="px-4 py-3">
                    {c.scope === 'product' ? (
                      <span title="Solo este producto">
                        {(c.productId && productName.get(c.productId)) ?? 'Producto eliminado'}
                      </span>
                    ) : (
                      <span className="text-[hsl(var(--muted-foreground))]">Todo el carrito</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {c.timesRedeemed}
                    {c.maxRedemptions != null ? ` / ${c.maxRedemptions}` : ''}
                  </td>
                  <td className="px-4 py-3">
                    <CouponEmailLimit id={c.id} code={c.code} limit={c.maxRedemptionsPerEmail} />
                  </td>
                  <td className="px-4 py-3 text-[hsl(var(--muted-foreground))]">
                    {c.expiresAt ? fmtDate.format(c.expiresAt) : '—'}
                  </td>
                  <td className="px-4 py-3">
                    <span className={c.isActive ? 'text-green-600' : 'text-[hsl(var(--muted-foreground))]'}>
                      {c.isActive ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link
                      href={adminHref(`/cupones/${c.id}/editar`)}
                      className="text-[hsl(var(--primary))] hover:underline"
                    >
                      Editar
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {giftRows.length > 0 && (
        <details className="rounded-xl border border-[hsl(var(--border))] p-4">
          <summary className="cursor-pointer font-medium">
            Tarjetas de regalo emitidas ({giftRows.length}) ·{' '}
            {giftRows.filter((c) => c.timesRedeemed > 0).length} canjeadas
          </summary>
          <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
            Cada código vale por una Agenda 2027 con envío estándar y se genera solo al pagarse una
            tarjeta de regalo. Un código aparece como canjeado desde que alguien lo aparta en un
            pedido; si ese pedido no se paga, vuelve a quedar libre. Para cancelar una tarjeta (por
            ejemplo, si se reembolsa su compra), edítala y desactívala. No cambies su descuento ni
            su producto.
          </p>
          <ul className="mt-3 divide-y divide-[hsl(var(--border))] text-sm">
            {giftRows.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="font-mono">{c.code}</span>
                <span className="flex items-center gap-4">
                  <span
                    className={
                      c.timesRedeemed > 0
                        ? 'text-[hsl(var(--muted-foreground))]'
                        : c.isActive
                          ? 'text-green-600'
                          : 'text-amber-600'
                    }
                  >
                    {c.timesRedeemed > 0 ? 'Canjeada' : c.isActive ? 'Sin canjear' : 'Desactivada'}
                  </span>
                  <span className="text-[hsl(var(--muted-foreground))]">
                    {fmtDate.format(c.createdAt)}
                  </span>
                  <Link
                    href={adminHref(`/cupones/${c.id}/editar`)}
                    className="text-[hsl(var(--primary))] hover:underline"
                  >
                    Editar
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {balanceRows.length > 0 && (
        <details className="rounded-xl border border-[hsl(var(--border))] p-4">
          <summary className="cursor-pointer font-medium">
            Tarjetas de saldo emitidas ({balanceRows.length}) ·{' '}
            {balanceRows.filter((c) => c.timesRedeemed > 0).length} usadas
          </summary>
          <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
            Cada código es saldo de un solo uso (su monto es el descuento) y se genera al pagarse una
            tarjeta de saldo o, con lo que sobró, al pagarse un pedido que usó saldo. Un código
            aparece como usado desde que alguien lo aparta en un pedido; si ese pedido no se paga,
            vuelve a quedar libre. Para cancelar uno (por ejemplo, si se reembolsa su compra),
            edítalo y desactívalo. No cambies su monto, su alcance ni su número de usos.
          </p>
          <ul className="mt-3 divide-y divide-[hsl(var(--border))] text-sm">
            {balanceRows.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-mono">{c.code}</span> · {formatDecimal(c.value, config.currency)}
                </span>
                <span className="flex items-center gap-4">
                  <span
                    className={
                      c.timesRedeemed > 0
                        ? 'text-[hsl(var(--muted-foreground))]'
                        : c.isActive
                          ? 'text-green-600'
                          : 'text-amber-600'
                    }
                  >
                    {c.timesRedeemed > 0 ? 'Usada' : c.isActive ? 'Sin usar' : 'Desactivada'}
                  </span>
                  <span className="text-[hsl(var(--muted-foreground))]">
                    {c.expiresAt ? `vence ${fmtDate.format(c.expiresAt)}` : fmtDate.format(c.createdAt)}
                  </span>
                  <Link
                    href={adminHref(`/cupones/${c.id}/editar`)}
                    className="text-[hsl(var(--primary))] hover:underline"
                  >
                    Editar
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <CouponForm products={productList} />
    </div>
  );
}
