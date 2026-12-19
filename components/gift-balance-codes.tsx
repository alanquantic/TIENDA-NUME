'use client';

import { useState } from 'react';
import { formatDecimal } from '@/lib/money';
import type { GiftBalanceCard } from '@/lib/gift-balance';

/** Códigos de saldo de un pedido (comprados o remanente), con botón para copiarlos. */
export function GiftBalanceCodes({
  cards,
  currency,
  label = 'Código de saldo',
}: {
  cards: GiftBalanceCard[];
  currency: string;
  label?: string;
}) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
      window.setTimeout(() => setCopied((current) => (current === code ? null : current)), 2500);
    } catch {
      // Sin permiso para copiar: el código está a la vista para copiarlo a mano.
    }
  }

  return (
    <ul className="mt-5 space-y-4">
      {cards.map((card, index) => (
        <li key={card.code} className="rounded-xl border border-[hsl(var(--primary))]/25 bg-primary-soft p-4 sm:p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-[hsl(var(--primary))]">
            {cards.length > 1 ? `Tarjeta ${index + 1} · ` : ''}
            {label}
          </p>
          <p className="mt-1 select-all break-all font-mono text-xl font-bold">{card.code}</p>
          <p className="mt-2 text-base">
            Saldo: <strong>{formatDecimal(card.amount, currency)}</strong> · vence el {card.expiresLabel}
          </p>
          <button
            type="button"
            onClick={() => copy(card.code)}
            className="mt-4 rounded-lg border border-[hsl(var(--primary))] px-5 py-2.5 font-semibold text-[hsl(var(--primary))]"
          >
            {copied === card.code ? '✓ Código copiado' : 'Copiar código'}
          </button>
        </li>
      ))}
    </ul>
  );
}
