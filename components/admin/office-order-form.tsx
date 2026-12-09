'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAdminHref } from '@/components/admin/admin-path';
import { formatDecimal } from '@/lib/money';

export type OfficeProductOption = {
  id: string;
  name: string;
  currency: string;
  /** Membresía, Licencia Arithmax, Numerathum, Reporte… (null = producto normal). */
  groupLabel: string | null;
  /** Reportes generados que piden datos de la persona (y quizá de la pareja). */
  reports: { key: string; label: string; needsPartner: boolean }[];
  /** PDFs ya hechos que entrega (no piden datos). */
  staticReports: string[];
  variants: { id: string; name: string; price: string }[];
};

type Person = { name: string; birthDate: string };
type Line = { productId: string; variantId: string; quantity: number };

const PAYMENT_OPTIONS = [
  { value: 'efectivo', label: 'Efectivo' },
  { value: 'tarjeta', label: 'Tarjeta (terminal)' },
  { value: 'transferencia', label: 'Transferencia' },
  { value: 'cortesia', label: 'Cortesía ($0)' },
] as const;

const emptyPerson: Person = { name: '', birthDate: '' };

export function OfficeOrderForm({ products }: { products: OfficeProductOption[] }) {
  const router = useRouter();
  const adminHref = useAdminHref();

  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [birthDate, setBirthDate] = useState('');

  const [pickProduct, setPickProduct] = useState('');
  const [pickVariant, setPickVariant] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  // Datos por (variantId:reportKey), igual que en el checkout.
  const [people, setPeople] = useState<Record<string, { person: Person; partner: Person }>>({});

  const [paymentMethod, setPaymentMethod] = useState<(typeof PAYMENT_OPTIONS)[number]['value']>('efectivo');
  const [paymentReference, setPaymentReference] = useState('');
  const [chargedAmount, setChargedAmount] = useState('');
  const [note, setNote] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const sending = useRef(false);
  const requestId = useRef<string>();
  const [done, setDone] = useState<{ orderId: string; number: string; status: string } | null>(null);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const picked = pickProduct ? productById.get(pickProduct) : undefined;
  const currency = productById.get(lines[0]?.productId)?.currency ?? picked?.currency ?? 'MXN';
  const displayAmount = (amount: number) => formatDecimal(amount.toFixed(2), currency);

  const subtotal = lines.reduce((sum, line) => {
    const variant = productById.get(line.productId)?.variants.find((v) => v.id === line.variantId);
    return sum + (variant ? Number(variant.price) * line.quantity : 0);
  }, 0);

  function addLine() {
    if (!picked) return;
    if (lines.length && picked.currency !== currency) {
      setError('Registra una venta separada por moneda.');
      return;
    }
    setError(null);
    const variantId = pickVariant || picked.variants[0]?.id;
    if (!variantId) return;
    setLines((prev) => {
      const existing = prev.find((l) => l.variantId === variantId);
      if (existing) return prev.map((l) => (l === existing ? { ...l, quantity: l.quantity + 1 } : l));
      return [...prev, { productId: picked.id, variantId, quantity: 1 }];
    });
    setPickProduct('');
    setPickVariant('');
  }

  function removeLine(variantId: string) {
    setLines((prev) => prev.filter((l) => l.variantId !== variantId));
  }

  function setQty(variantId: string, quantity: number) {
    setLines((prev) => prev.map((l) => (l.variantId === variantId ? { ...l, quantity: Math.max(1, quantity) } : l)));
  }

  function personFor(key: string) {
    return people[key] ?? { person: emptyPerson, partner: emptyPerson };
  }

  function updatePerson(key: string, who: 'person' | 'partner', field: keyof Person, value: string) {
    setPeople((prev) => {
      const current = prev[key] ?? { person: emptyPerson, partner: emptyPerson };
      return { ...prev, [key]: { ...current, [who]: { ...current[who], [field]: value } } };
    });
  }

  function copyCustomer(key: string) {
    const name = `${firstName} ${lastName}`.trim();
    setPeople((prev) => {
      const current = prev[key] ?? { person: emptyPerson, partner: emptyPerson };
      return { ...prev, [key]: { ...current, person: { name, birthDate } } };
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    setError(null);
    if (lines.length === 0) {
      setError('Agrega al menos un producto.');
      return;
    }

    const reports = lines.flatMap((line) => {
      const product = productById.get(line.productId);
      return (product?.reports ?? []).map((report) => {
        const data = personFor(`${line.variantId}:${report.key}`);
        return {
          variantId: line.variantId,
          reportKey: report.key,
          person: data.person,
          partner: report.needsPartner ? data.partner : null,
        };
      });
    });

    const total = paymentMethod === 'cortesia' ? 0 : chargedAmount ? Number(chargedAmount) : subtotal;
    if (!window.confirm(`¿Registrar la venta a ${email} por ${displayAmount(total)}?`)) {
      return;
    }

    requestId.current ??= window.crypto.randomUUID();
    sending.current = true;
    setLoading(true);
    try {
      const res = await fetch('/api/admin/oficina/ventas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: requestId.current,
          email,
          firstName,
          lastName,
          phone,
          birthDate: birthDate || null,
          items: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
          reports,
          paymentMethod,
          paymentReference: paymentReference || null,
          chargedAmount: paymentMethod === 'cortesia' ? null : chargedAmount || null,
          note: note || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.orderId) {
        if (res.status === 400) requestId.current = undefined;
        setError(data.error ?? 'No se pudo confirmar la venta. Reintenta con los mismos datos.');
        return;
      }
      setDone(data);
      router.refresh();
    } catch {
      setError('No se pudo confirmar la venta. Reintenta con los mismos datos.');
    } finally {
      sending.current = false;
      setLoading(false);
    }
  }

  const input = 'w-full rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-2';
  const label = 'block text-sm text-[hsl(var(--muted-foreground))] mb-1';
  const box = 'border border-[hsl(var(--border))] rounded-xl p-5 space-y-4';

  if (done) {
    return (
      <div className={box}>
        <h2 className="font-medium">Venta registrada: {done.number}</h2>
        <p className="text-sm text-[hsl(var(--muted-foreground))]">
          Estado del pedido: {done.status}. Consulta las activaciones en el detalle del pedido.
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          <Link href={adminHref(`/pedidos/${done.orderId}`)} className="hover:underline">
            Ver pedido →
          </Link>
          <Link href={adminHref('/oficina')} className="hover:underline">
            Bitácora de oficina →
          </Link>
          <button type="button" className="hover:underline" onClick={() => window.location.reload()}>
            Registrar otra venta
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6 max-w-3xl">
      <section className={box}>
        <h2 className="font-medium">Cliente</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={label}>Correo (será su usuario en cada sistema)</label>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>Nombre</label>
            <input required value={firstName} onChange={(e) => setFirstName(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>Apellidos</label>
            <input required value={lastName} onChange={(e) => setLastName(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>Teléfono</label>
            <input required minLength={6} value={phone} onChange={(e) => setPhone(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>Fecha de nacimiento (opcional)</label>
            <input type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} className={input} />
          </div>
        </div>
      </section>

      <section className={box}>
        <h2 className="font-medium">Productos</h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[16rem]">
            <label className={label}>Producto</label>
            <select
              value={pickProduct}
              onChange={(e) => {
                setPickProduct(e.target.value);
                setPickVariant('');
              }}
              className={input}
            >
              <option value="">Elige un producto…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.groupLabel ? `[${p.groupLabel}] ` : ''}
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {picked && picked.variants.length > 1 && (
            <div className="min-w-[12rem]">
              <label className={label}>Variante</label>
              <select value={pickVariant} onChange={(e) => setPickVariant(e.target.value)} className={input}>
                {picked.variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} · {formatDecimal(v.price, picked.currency)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="button"
            onClick={addLine}
            disabled={!picked}
            className="rounded-lg border border-[hsl(var(--border))] px-4 py-2 text-sm disabled:opacity-50"
          >
            Agregar
          </button>
        </div>

        {lines.length > 0 && (
          <ul className="divide-y divide-[hsl(var(--border))]">
            {lines.map((line) => {
              const product = productById.get(line.productId);
              const variant = product?.variants.find((v) => v.id === line.variantId);
              if (!product || !variant) return null;
              return (
                <li key={line.variantId} className="py-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-medium">{product.name}</p>
                      <p className="text-sm text-[hsl(var(--muted-foreground))]">
                        {variant.name !== 'Default' ? `${variant.name} · ` : ''}
                        {formatDecimal(variant.price, product.currency)}
                        {product.staticReports.length > 0 && ` · Incluye: ${product.staticReports.join(', ')}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={line.quantity}
                        onChange={(e) => setQty(line.variantId, Number(e.target.value))}
                        className="w-20 rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-1.5"
                        aria-label="Cantidad"
                      />
                      <button
                        type="button"
                        onClick={() => removeLine(line.variantId)}
                        className="text-sm text-[hsl(var(--muted-foreground))] hover:underline"
                      >
                        Quitar
                      </button>
                    </div>
                  </div>

                  {product.reports.map((report) => {
                    const key = `${line.variantId}:${report.key}`;
                    const data = personFor(key);
                    return (
                      <div key={key} className="rounded-lg bg-[hsl(var(--muted))] p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-medium">Datos para: {report.label}</p>
                          <button type="button" onClick={() => copyCustomer(key)} className="text-xs hover:underline">
                            Usar datos del cliente
                          </button>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <input
                            required
                            placeholder="Nombre completo"
                            value={data.person.name}
                            onChange={(e) => updatePerson(key, 'person', 'name', e.target.value)}
                            className={input}
                          />
                          <input
                            required
                            type="date"
                            aria-label="Fecha de nacimiento"
                            value={data.person.birthDate}
                            onChange={(e) => updatePerson(key, 'person', 'birthDate', e.target.value)}
                            className={input}
                          />
                        </div>
                        {report.needsPartner && (
                          <div className="grid gap-3 sm:grid-cols-2">
                            <input
                              required
                              placeholder="Nombre completo de la pareja"
                              value={data.partner.name}
                              onChange={(e) => updatePerson(key, 'partner', 'name', e.target.value)}
                              className={input}
                            />
                            <input
                              required
                              type="date"
                              aria-label="Fecha de nacimiento de la pareja"
                              value={data.partner.birthDate}
                              onChange={(e) => updatePerson(key, 'partner', 'birthDate', e.target.value)}
                              className={input}
                            />
                          </div>
                        )}
                        {line.quantity > 1 && (
                          <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Se usan estos datos para las {line.quantity} unidades. Si cada una es para una
                            persona distinta, registra ventas separadas.
                          </p>
                        )}
                      </div>
                    );
                  })}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className={box}>
        <h2 className="font-medium">Pago</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={label}>Forma de pago</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}
              className={input}
            >
              {PAYMENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Referencia / folio (opcional)</label>
            <input value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} className={input} />
          </div>
          {paymentMethod !== 'cortesia' && (
            <div>
              <label className={label}>Monto cobrado (vacío = precio de catálogo)</label>
              <input
                inputMode="decimal"
                placeholder={subtotal.toFixed(2)}
                value={chargedAmount}
                onChange={(e) => setChargedAmount(e.target.value)}
                className={input}
              />
            </div>
          )}
          <div className="sm:col-span-2">
            <label className={label}>Nota interna (opcional)</label>
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} className={input} />
          </div>
        </div>
        <p className="text-sm">
          Catálogo: <strong>{displayAmount(subtotal)}</strong>
          {' · '}Cobrado:{' '}
          <strong>
            {displayAmount(paymentMethod === 'cortesia' ? 0 : chargedAmount ? Number(chargedAmount) || 0 : subtotal)}
          </strong>
        </p>
      </section>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={loading}
        className="rounded-lg bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] px-5 py-2.5 font-medium disabled:opacity-50"
      >
        {loading ? 'Registrando…' : 'Registrar venta'}
      </button>
    </form>
  );
}
