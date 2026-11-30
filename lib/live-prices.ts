import { toMinor } from './money';
import { effectivePrice } from './sale-price';

// Precio vigente por producto para otros sitios (avisos de "Laura te
// recomienda"). Misma regla con la que se cobra; sin BD para poder probarlo.

export type PriceRow = {
  id: string;
  slug: string;
  name: string;
  currency: string;
  priceAmount: string;
  salePriceAmount: string | null;
  saleStartsAt: Date | string | null;
  saleEndsAt: Date | string | null;
  isDefault: boolean;
};

export type LivePrice = {
  id: string;
  slug: string;
  name: string;
  currency: string;
  /** Lo que se cobra hoy. */
  price: string;
  /** Precio regular tachado; null si no hay oferta vigente. */
  regular_price: string | null;
  on_sale: boolean;
  /** Fin de la oferta vigente (ISO): pasado ese momento vale `regular_price`. */
  sale_ends_at: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_IDS = 50;

/** `?ids=a,b` o `?ids=a&ids=b`: solo UUID, sin repetir y con tope. */
export function parseIds(values: string[]): string[] {
  const ids = values
    .flatMap((value) => value.split(','))
    .map((value) => value.trim().toLowerCase())
    .filter((value) => UUID.test(value));
  return Array.from(new Set(ids)).slice(0, MAX_IDS);
}

/** Una fila por variante → un precio por producto: la variante por defecto o, si no hay, la más barata. */
export function livePrices(rows: PriceRow[], now: Date = new Date()): LivePrice[] {
  const best = new Map<string, { row: PriceRow; live: LivePrice }>();
  for (const row of rows) {
    const price = effectivePrice(row, now);
    const live: LivePrice = {
      id: row.id,
      slug: row.slug,
      name: row.name,
      currency: row.currency,
      price: price.priceAmount,
      regular_price: price.regularPriceAmount,
      on_sale: price.onSale,
      sale_ends_at: price.saleEndsAt,
    };
    const current = best.get(row.id);
    const wins =
      !current ||
      (row.isDefault && !current.row.isDefault) ||
      (row.isDefault === current.row.isDefault && toMinor(live.price) < toMinor(current.live.price));
    if (wins) best.set(row.id, { row, live });
  }
  return Array.from(best.values(), ({ live }) => live);
}
