import { livePrices, type LivePrice, type PriceRow } from './live-prices';

// Los más vendidos que están en oferta, para la barra de ofertas del sitio.
// Solo da el orden y el precio vigente: nunca unidades ni importes vendidos.

export const DEFAULT_LIMIT = 8;
export const MAX_LIMIT = 12;
/**
 * Últimos 30 días y no "mes calendario": a la medianoche del día 1 el mes nuevo
 * empieza sin ventas, y una oferta puede seguir viva (Cyber Monday cierra a las 2 am).
 */
export const SALES_WINDOW_DAYS = 30;

export type StockRow = PriceRow & { stock: number; trackInventory: boolean };

export function parseLimit(value: string | null): number {
  const limit = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(limit, 1), MAX_LIMIT);
}

/**
 * `ranking`: ids de producto, del más al menos vendido. Se saltan los que no
 * están en oferta, no tienen hora de fin (no habría reloj) o están agotados.
 */
export function bestSellersOnSale(
  ranking: string[],
  rows: StockRow[],
  limit: number,
  now: Date = new Date(),
): LivePrice[] {
  const available = rows.filter((row) => !row.trackInventory || row.stock > 0);
  const byId = new Map(livePrices(available, now).map((live) => [live.id, live]));
  return ranking
    .map((id) => byId.get(id))
    .filter((live): live is LivePrice => !!live && live.on_sale && live.sale_ends_at !== null)
    .slice(0, limit);
}
