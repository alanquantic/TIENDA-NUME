import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agendaPromo, lastSaleDay, shortPrice } from '../lib/agenda-promo';

const AGENDA = '/productos/agenda-numerologica-2027';
const card = (slug: string, extra: Partial<Parameters<typeof agendaPromo>[0][number]> = {}) => ({
  slug,
  name: slug,
  currency: 'MXN',
  priceAmount: '999.00',
  regularPriceAmount: null,
  saleEndsAt: null,
  ...extra,
});
const onSale = card('agenda-numerologica-2027', {
  name: 'Agenda Numerológica 2027',
  priceAmount: '777.00',
  regularPriceAmount: '999.00',
  saleEndsAt: '2026-12-26T06:00:00.000Z',
});
const now = new Date('2026-12-19T18:00:00Z');

test('arma el aviso con el precio, el precio regular y el último día de la oferta', () => {
  const promo = agendaPromo(
    [onSale, card('tarjeta-de-regalo-agenda-2027'), card('tarjeta-de-regalo-numerologica')],
    AGENDA,
    now,
  );
  assert.ok(promo);
  assert.equal(promo.price, '$777');
  assert.equal(promo.regularPrice, '$999');
  assert.equal(promo.lastDay, '25 de diciembre');
  assert.equal(promo.giftAgendaHref, '/productos/tarjeta-de-regalo-agenda-2027');
  assert.equal(promo.giftBalanceHref, '/productos/tarjeta-de-regalo-numerologica');
  assert.equal(promo.giftBalanceBonusPct, 15);
});

test('sin oferta vigente no hay aviso', () => {
  assert.equal(agendaPromo([card('agenda-numerologica-2027')], AGENDA, now), null);
  assert.equal(agendaPromo([onSale], AGENDA, new Date('2026-12-26T06:00:00.000Z')), null);
  assert.equal(agendaPromo([onSale], null, now), null);
  // Oferta sin fecha de fin: no hay cuenta regresiva que mostrar.
  assert.equal(agendaPromo([{ ...onSale, saleEndsAt: null }], AGENDA, now), null);
});

test('omite las tarjetas que no están activas y la bonificación vencida', () => {
  const promo = agendaPromo([onSale], AGENDA, now);
  assert.equal(promo?.giftAgendaHref, null);
  assert.equal(promo?.giftBalanceHref, null);
  const late = agendaPromo(
    [{ ...onSale, saleEndsAt: '2027-02-01T06:00:00.000Z' }, card('tarjeta-de-regalo-numerologica')],
    AGENDA,
    new Date('2027-01-10T12:00:00Z'),
  );
  assert.equal(late?.giftBalanceBonusPct, null);
});

test('formatos de precio y fecha', () => {
  assert.equal(shortPrice('1550.00', 'MXN'), '$1,550');
  assert.equal(shortPrice('957.50', 'MXN'), '$957.50');
  assert.equal(lastSaleDay('2027-01-01T06:00:00.000Z'), '31 de diciembre');
});
