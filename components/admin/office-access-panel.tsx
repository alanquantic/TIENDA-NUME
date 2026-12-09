'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export type OfficeSystemOption = { value: string; label: string; configured: boolean };

type Result = {
  action: 'lookup' | 'resend';
  ok: boolean;
  httpStatus?: number | null;
  response?: unknown;
  error?: string | null;
};

const dateFmt = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });

function formatDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : dateFmt.format(d);
}

/** Resumen legible de la respuesta (consulta o reenvío). */
function Summary({ result }: { result: Result }) {
  const body = (result.response ?? {}) as Record<string, unknown>;
  if (result.ok && body.exists === false) {
    return <p>No existe una cuenta con ese correo. Se creará al registrar una venta.</p>;
  }
  if (result.ok && (result.action === 'lookup' || body.status === 'sent')) {
    const rows: [string, string | null][] = [
      ['Cuenta', typeof body.email === 'string' ? body.email : null],
      ['Nombre', typeof body.name === 'string' ? body.name : null],
      ['Plan', typeof body.planCode === 'string' ? body.planCode : null],
      ['Estado', typeof body.status === 'string' ? body.status : null],
      ['Vence', formatDate(body.expiresAt)],
    ];
    return (
      <div className="space-y-1">
        <p className="font-medium text-green-600">
          {result.action === 'resend' ? 'Accesos reenviados al cliente.' : 'Cuenta encontrada.'}
        </p>
        {rows
          .filter(([, value]) => value)
          .map(([key, value]) => (
            <p key={key}>
              <span className="text-[hsl(var(--muted-foreground))]">{key}:</span> {value}
            </p>
          ))}
      </div>
    );
  }
  const code = typeof body.error === 'string' ? body.error : null;
  const message =
    code === 'account_not_found'
      ? 'No existe una cuenta con ese correo en este sistema.'
      : code === 'rate_limited'
        ? 'Se alcanzó el límite de reenvíos para este correo. Intenta en una hora.'
        : (typeof body.message === 'string' && body.message) || result.error || 'El sistema no confirmó la operación.';
  return (
    <p className="text-red-600">
      {message}
      {result.httpStatus ? ` (HTTP ${result.httpStatus})` : ''}
    </p>
  );
}

export function OfficeAccessPanel({ systems }: { systems: OfficeSystemOption[] }) {
  const router = useRouter();
  const firstConfigured = systems.find((s) => s.configured)?.value ?? systems[0]?.value ?? '';
  const [system, setSystem] = useState(firstConfigured);
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState<'lookup' | 'resend' | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const current = systems.find((s) => s.value === system);

  async function run(action: 'lookup' | 'resend') {
    if (!email) return;
    if (action === 'resend' && !window.confirm(`¿Reenviar los accesos de ${current?.label} a ${email}?`)) return;
    setLoading(action);
    setResult(null);
    try {
      const res = await fetch('/api/admin/oficina/accesos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, system, email }),
      });
      const data = await res.json().catch(() => ({}));
      setResult({ ...data, action, ok: res.ok && data.ok === true });
      router.refresh();
    } catch {
      setResult({ action, ok: false, error: 'No se recibió respuesta. Consulta la bitácora antes de reintentar.' });
    } finally {
      setLoading(null);
    }
  }

  const input = 'w-full rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-2';
  const label = 'block text-sm text-[hsl(var(--muted-foreground))] mb-1';
  const button = 'rounded-lg border border-[hsl(var(--border))] px-4 py-2 text-sm disabled:opacity-50';

  return (
    <section className="border border-[hsl(var(--border))] rounded-xl p-5 space-y-4">
      <h2 className="font-medium">Accesos de un cliente</h2>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run('lookup');
        }}
      >
        <div className="min-w-[12rem]">
          <label className={label}>Sistema</label>
          <select value={system} onChange={(e) => setSystem(e.target.value)} className={input}>
            {systems.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
                {s.configured ? '' : ' (pendiente)'}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[16rem]">
          <label className={label}>Correo del cliente</label>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
        </div>
        <button type="submit" disabled={!!loading || !current?.configured} className={button}>
          {loading === 'lookup' ? 'Consultando…' : 'Consultar'}
        </button>
        <button
          type="button"
          onClick={() => run('resend')}
          disabled={!!loading || !email || !current?.configured}
          className="rounded-lg bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          {loading === 'resend' ? 'Enviando…' : 'Reenviar accesos'}
        </button>
      </form>
      {current && !current.configured && (
        <p className="text-sm text-[hsl(var(--muted-foreground))]">
          {current.label} todavía no tiene conectadas sus rutas de oficina.
        </p>
      )}
      {result && (
        <div className="rounded-lg bg-[hsl(var(--muted))] p-4 text-sm">
          <Summary result={result} />
        </div>
      )}
    </section>
  );
}
