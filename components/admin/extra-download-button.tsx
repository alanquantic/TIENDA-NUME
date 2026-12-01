'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/** Suma una descarga al límite de un comprador. */
export function ExtraDownloadButton({ grantId, label }: { grantId: string; label: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    if (!window.confirm(`¿Dar una descarga más a ${label}?`)) return;
    setLoading(true);
    setError(null);
    const res = await fetch(`/api/admin/descargas/${grantId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'extra' }),
    });
    if (res.ok) router.refresh();
    else {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? 'No se pudo agregar.');
    }
    setLoading(false);
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={add}
        disabled={loading}
        className="whitespace-nowrap rounded-lg border border-[hsl(var(--border))] px-2.5 py-1 text-xs font-medium hover:bg-[hsl(var(--muted))] disabled:opacity-50"
      >
        {loading ? 'Agregando…' : '+1 descarga'}
      </button>
      {error && <span className="text-xs text-red-500">{error}</span>}
    </span>
  );
}
