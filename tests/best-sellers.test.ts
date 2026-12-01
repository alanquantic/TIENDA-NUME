import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bestSellersOnSale, DEFAULT_LIMIT, MAX_LIMIT, parseLimit, type StockRow } from '../lib/best-sellers';

const NOW = new Date('2026-11-30T21:00:00Z');
const row = (id: string, over: Partial<StockRow> = {}): StockRow => ({
  id,
  slug: `producto-${id}`,
  name: `Producto ${id}`,
  currency: 'MXN',
  priceAmount: '200.00',
  salePriceAmount: '150.00',
  saleStartsAt: '2026-11-27T06:00:00Z',
  saleEndsAt: '2026-12-01T08:00:00Z',
  isDefault: true,
  stock: 0,
  trackInventory: false,
  ...over,
});
const ids = (ranking: string[], rows: StockRow[], limit = 8, now = NOW) =>
  bestSellersOnSale(ranking, rows, limit, now).map((live) => live.id);

describe('más vendidos en oferta', () => {
  it('respeta el orden de ventas y el tope', () => {
    const rows = [row('a'), row('b'), row('c')];
    assert.deepEqual(ids(['c', 'a', 'b'], rows), ['c', 'a', 'b']);
    assert.deepEqual(ids(['c', 'a', 'b'], rows, 2), ['c', 'a']);
  });

  it('salta los que no tienen oferta y completa con el siguiente', () => {
    const rows = [row('a', { salePriceAmount: null }), row('b'), row('c')];
    assert.deepEqual(ids(['a', 'b', 'c'], rows, 2), ['b', 'c']);
  });

  it('salta los retirados, los agotados y las ofertas sin hora de fin', () => {
    const rows = [
      row('agotado', { trackInventory: true, stock: 0 }),
      row('sin-fin', { saleEndsAt: null }),
      row('con-stock', { trackInventory: true, stock: 3 }),
    ];
    assert.deepEqual(ids(['retirado', 'agotado', 'sin-fin', 'con-stock'], rows), ['con-stock']);
  });

  it('al terminar la oferta queda vacío', () => {
    assert.deepEqual(ids(['a'], [row('a')], 8, new Date('2026-12-01T08:00:00Z')), []);
  });

  it('no expone cifras de venta', () => {
    assert.deepEqual(Object.keys(bestSellersOnSale(['a'], [row('a')], 1, NOW)[0]).sort(), [
      'currency', 'id', 'name', 'on_sale', 'price', 'regular_price', 'sale_ends_at', 'slug',
    ]);
  });

  it('acota el límite', () => {
    assert.equal(parseLimit(null), DEFAULT_LIMIT);
    assert.equal(parseLimit('abc'), DEFAULT_LIMIT);
    assert.equal(parseLimit('0'), 1);
    assert.equal(parseLimit('999'), MAX_LIMIT);
  });
});
