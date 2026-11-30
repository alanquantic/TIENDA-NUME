import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { livePrices, MAX_IDS, parseIds, type PriceRow } from '../lib/live-prices';

const ID = '1be11ac4-a5ef-4f05-88de-c13fafd99a91';
const row = (over: Partial<PriceRow> = {}): PriceRow => ({
  id: ID,
  slug: 'agenda-numerologica-2027',
  name: 'Agenda Numerológica 2027',
  currency: 'MXN',
  priceAmount: '999.00',
  salePriceAmount: '890.00',
  saleStartsAt: '2026-11-27T06:00:00Z',
  saleEndsAt: '2026-12-01T08:00:00Z',
  isDefault: true,
  ...over,
});

describe('precios vigentes para otros sitios', () => {
  it('durante la oferta entrega el precio rebajado y el normal tachado', () => {
    assert.deepEqual(livePrices([row()], new Date('2026-11-30T20:00:00Z')), [
      {
        id: ID,
        slug: 'agenda-numerologica-2027',
        name: 'Agenda Numerológica 2027',
        currency: 'MXN',
        price: '890.00',
        regular_price: '999.00',
        on_sale: true,
        sale_ends_at: '2026-12-01T08:00:00.000Z',
      },
    ]);
  });

  it('al terminar vuelve sola al precio normal', () => {
    const [live] = livePrices([row()], new Date('2026-12-01T08:00:00Z'));
    assert.deepEqual([live.price, live.regular_price, live.on_sale, live.sale_ends_at], ['999.00', null, false, null]);
  });

  it('usa la variante por defecto; sin ella, la más barata', () => {
    const now = new Date('2026-11-30T20:00:00Z');
    const cheap = row({ isDefault: false, salePriceAmount: '500.00' });
    assert.equal(livePrices([cheap, row()], now)[0].price, '890.00');
    assert.equal(livePrices([row({ isDefault: false }), cheap], now)[0].price, '500.00');
  });

  it('solo acepta UUID, sin repetir y con tope', () => {
    assert.deepEqual(parseIds([`${ID}, ${ID.toUpperCase()}`, "x' or 1=1", '']), [ID]);
    const many = Array.from({ length: 80 }, (_, i) => `1be11ac4-a5ef-4f05-88de-${String(i).padStart(12, '0')}`);
    assert.equal(parseIds([many.join(',')]).length, MAX_IDS);
  });
});
