'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { SaleCountdown } from '@/components/sale-countdown';
import { track } from '@/lib/analytics';
import type { AgendaPromo } from '@/lib/agenda-promo';

const PROMOTION = { promotion_id: 'agenda-oferta', promotion_name: 'Oferta de la agenda', creative_slot: 'inicio-tienda' };

/** Banner rojo del inicio con la cuenta regresiva de la oferta de la agenda. */
export function AgendaPromoBanner({ promo }: { promo: AgendaPromo }) {
  useEffect(() => {
    track('view_promotion', PROMOTION);
  }, []);
  const select = () => track('select_promotion', PROMOTION);

  return (
    <SaleCountdown
      endsAt={promo.endsAt}
      tone="promo"
      label={`Tiempo restante del precio especial de la ${promo.name}`}
      className="mb-8 flex flex-col items-center justify-between gap-4 rounded-xl bg-[hsl(var(--promo))] px-5 py-4 text-center text-[hsl(var(--promo-foreground))] shadow-sm sm:px-6 lg:flex-row lg:text-left"
    >
      <div className="min-w-0">
        <p className="text-xl font-bold tracking-tight sm:text-2xl">
          {promo.name} a {promo.price}{' '}
          <span className="whitespace-nowrap text-base font-semibold opacity-80">
            antes <s>{promo.regularPrice}</s>
          </span>
        </p>
        <p className="mt-1 text-sm font-medium">
          Precio especial hasta el {promo.lastDay}.
          {promo.giftAgendaHref || promo.giftBalanceHref
            ? ' ¿Regalo de último minuto? Las tarjetas de regalo te llegan por correo al pagar.'
            : null}
        </p>
        <div className="mt-3 flex flex-wrap justify-center gap-2 lg:justify-start">
          <Link
            href={promo.href}
            onClick={select}
            className="rounded-lg bg-[hsl(var(--promo-foreground))] px-4 py-2 text-sm font-semibold text-[hsl(var(--promo))] transition-opacity hover:opacity-90"
          >
            Comprar la agenda
          </Link>
          {promo.giftAgendaHref ? (
            <Link
              href={promo.giftAgendaHref}
              onClick={select}
              className="rounded-lg border border-[hsl(var(--promo-foreground)/0.7)] px-4 py-2 text-sm font-semibold transition-colors hover:bg-[hsl(var(--promo-foreground)/0.12)]"
            >
              Regalarla con tarjeta
            </Link>
          ) : null}
          {promo.giftBalanceHref ? (
            <Link
              href={promo.giftBalanceHref}
              onClick={select}
              className="rounded-lg border border-[hsl(var(--promo-foreground)/0.7)] px-4 py-2 text-sm font-semibold transition-colors hover:bg-[hsl(var(--promo-foreground)/0.12)]"
            >
              {promo.giftBalanceBonusPct ? `Regalar saldo +${promo.giftBalanceBonusPct}%` : 'Regalar saldo'}
            </Link>
          ) : null}
        </div>
      </div>
    </SaleCountdown>
  );
}
