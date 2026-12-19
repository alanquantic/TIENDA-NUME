import { GIFT_AGENDA_SLUG } from './gift-code';
import { GIFT_BALANCE_BONUS_PCT, GIFT_BALANCE_SLUG, giftBalanceBonusActive } from './gift-balance';

/**
 * Aviso de la oferta de la agenda en el inicio de la tienda. Todo sale del
 * catálogo: precio, precio regular y fin de la oferta son los de la variante
 * en el panel, así que el aviso aparece al poner la oferta y se va solo cuando
 * termina (o si se quita antes). No hay fechas ni precios escritos aquí.
 */

type PromoCard = {
  slug: string;
  name: string;
  currency: string;
  priceAmount: string;
  regularPriceAmount: string | null;
  saleEndsAt: string | null;
};

export type AgendaPromo = {
  href: string;
  name: string;
  price: string;
  regularPrice: string;
  endsAt: string;
  /** Último día completo con el precio especial ("25 de diciembre"). */
  lastDay: string;
  giftAgendaHref: string | null;
  giftBalanceHref: string | null;
  /** Bonificación vigente de la tarjeta de saldo; null si ya terminó. */
  giftBalanceBonusPct: number | null;
};

/** "$777" o "$1,149.50": sin centavos cuando no los hay. */
export function shortPrice(amount: string, currency: string): string {
  const value = Number(amount);
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** El fin es exclusivo: si termina a las 00:00 del 26, el último día es el 25. */
export function lastSaleDay(endsAt: string): string {
  return new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'long',
    timeZone: 'America/Mexico_City',
  }).format(new Date(Date.parse(endsAt) - 1));
}

export function agendaPromo(
  catalog: readonly PromoCard[],
  agendaHref: string | null,
  now: Date = new Date(),
): AgendaPromo | null {
  if (!agendaHref) return null;
  const agenda = catalog.find((p) => `/productos/${p.slug}` === agendaHref);
  if (!agenda?.regularPriceAmount || !agenda.saleEndsAt) return null;
  const endsAt = Date.parse(agenda.saleEndsAt);
  if (!Number.isFinite(endsAt) || endsAt <= now.getTime()) return null;

  const has = (slug: string) => catalog.some((p) => p.slug === slug);
  return {
    href: agendaHref,
    name: agenda.name,
    price: shortPrice(agenda.priceAmount, agenda.currency),
    regularPrice: shortPrice(agenda.regularPriceAmount, agenda.currency),
    endsAt: agenda.saleEndsAt,
    lastDay: lastSaleDay(agenda.saleEndsAt),
    giftAgendaHref: has(GIFT_AGENDA_SLUG) ? `/productos/${GIFT_AGENDA_SLUG}` : null,
    giftBalanceHref: has(GIFT_BALANCE_SLUG) ? `/productos/${GIFT_BALANCE_SLUG}` : null,
    giftBalanceBonusPct: giftBalanceBonusActive(now) ? GIFT_BALANCE_BONUS_PCT : null,
  };
}
