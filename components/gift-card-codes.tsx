'use client';

import { useState } from 'react';
import type { GiftCardLinks } from '@/lib/gift-code';

/** Códigos de las tarjetas de regalo de un pedido, con sus dos enlaces. */
export function GiftCardCodes({ cards }: { cards: GiftCardLinks[] }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(card: GiftCardLinks) {
    try {
      await navigator.clipboard.writeText(card.redeemUrl);
      setCopied(card.code);
      window.setTimeout(() => setCopied((current) => (current === card.code ? null : current)), 2500);
    } catch {
      // Sin permiso para copiar: el enlace está a la vista para copiarlo a mano.
    }
  }

  return (
    <ul className="mt-5 space-y-4">
      {cards.map((card, index) => (
        <li key={card.code} className="rounded-xl border border-[hsl(var(--primary))]/25 bg-primary-soft p-4 sm:p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-[hsl(var(--primary))]">
            {cards.length > 1 ? `Tarjeta ${index + 1} · ` : ''}Código de regalo
          </p>
          <p className="mt-1 break-all font-mono text-xl font-bold">{card.code}</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            {/* Botón y no enlace: el destino lleva el código, y la medición
                registra a dónde apuntan los enlaces en que se hace clic. */}
            <button
              type="button"
              onClick={() => window.open(card.postcardUrl, '_blank', 'noopener')}
              className="rounded-lg bg-[hsl(var(--primary))] px-5 py-2.5 text-center font-semibold text-[hsl(var(--primary-foreground))]"
            >
              💌 Crear la postal de regalo
            </button>
            <button
              type="button"
              onClick={() => copy(card)}
              className="rounded-lg border border-[hsl(var(--primary))] px-5 py-2.5 font-semibold text-[hsl(var(--primary))]"
            >
              {copied === card.code ? '✓ Enlace copiado' : 'Copiar enlace de canje'}
            </button>
          </div>
          <p className="mt-3 break-all text-sm text-[hsl(var(--muted-foreground))]">
            Enlace de canje: <span className="select-all">{card.redeemUrl}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
