'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function OfficeOrderRetry({ orderId, pending }: { orderId: string; pending: boolean }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  async function retry() {
    setLoading(true);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/oficina/ventas/${orderId}/reintentar`, { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const outcomes = result.outcomes as { status: string }[];
      setMessage(result.processed ? 'Pedido procesado. Revisa el resultado de los avisos.'
        : outcomes.some((outcome) => outcome.status !== 'ok') ? 'Hay avisos sin confirmar. Revisa la bitácora.'
        : outcomes.length ? 'Los sistemas confirmaron los avisos reenviados.' : 'No hay avisos pendientes.');
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo reintentar.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-3">
      <button type="button" onClick={retry} disabled={loading} className="rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50">
        {loading ? 'Procesando…' : pending ? 'Procesar venta' : 'Reintentar activaciones'}
      </button>
      {message && <p className="mt-2 text-sm" role="status">{message}</p>}
    </div>
  );
}
