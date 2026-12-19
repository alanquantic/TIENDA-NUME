import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENDAS_2_BUNDLE_ID, AGENDAS_3_BUNDLE_ID } from '../lib/agenda-bundles';
import {
  POSTAL_NAVIDAD_URL,
  giftPairOffer,
  isPostalNavidadActive,
  type GiftPairSource,
} from '../lib/navidad';
import { AGENDA_2027_PRODUCT_ID, LIBRO_PRODUCT_ID } from '../lib/order-limits';

const pack = (over: Partial<GiftPairSource> = {}): GiftPairSource => ({
  id: AGENDAS_2_BUNDLE_ID,
  slug: 'paquete-2-agendas-2027',
  currency: 'MXN',
  priceAmount: '1550.00',
  inStock: true,
  ...over,
});

describe('postal de Navidad tras el pago', () => {
  it('se ofrece hasta el Día de Reyes, hora de la Ciudad de México', () => {
    assert.equal(isPostalNavidadActive(new Date('2026-12-19T08:00:00-06:00')), true);
    assert.equal(isPostalNavidadActive(new Date('2027-01-06T23:59:59-06:00')), true);
    assert.equal(isPostalNavidadActive(new Date('2027-01-07T00:00:00-06:00')), false);
    assert.equal(isPostalNavidadActive(new Date('2027-03-01T12:00:00-06:00')), false);
  });

  it('lleva a la postal del sitio principal con el origen marcado', () => {
    const url = new URL(POSTAL_NAVIDAD_URL);
    assert.equal(url.origin + url.pathname, 'https://www.numerologia-cotidiana.com/postal-de-navidad/');
    assert.equal(url.searchParams.get('utm_source'), 'tienda');
  });
});

describe('¿Otra para regalar? en la ficha de la Agenda 2027', () => {
  it('sugiere el paquete de 2 con su precio vigente y lo que sale cada agenda', () => {
    assert.deepEqual(giftPairOffer(AGENDA_2027_PRODUCT_ID, [pack()]), {
      href: '/productos/paquete-2-agendas-2027',
      currency: 'MXN',
      priceAmount: '1550.00',
      eachMinor: 77_500,
    });
    // Si el precio cambia en el admin, la sugerencia cambia con él.
    assert.equal(giftPairOffer(AGENDA_2027_PRODUCT_ID, [pack({ priceAmount: '1998.00' })])?.eachMinor, 99_900);
  });

  it('no aparece en otros productos', () => {
    assert.equal(giftPairOffer(LIBRO_PRODUCT_ID, [pack()]), null);
    assert.equal(giftPairOffer(AGENDAS_2_BUNDLE_ID, [pack()]), null);
  });

  it('desaparece si el paquete ya no está a la venta', () => {
    assert.equal(giftPairOffer(AGENDA_2027_PRODUCT_ID, []), null);
    assert.equal(giftPairOffer(AGENDA_2027_PRODUCT_ID, [pack({ id: AGENDAS_3_BUNDLE_ID })]), null);
    assert.equal(giftPairOffer(AGENDA_2027_PRODUCT_ID, [pack({ inStock: false })]), null);
    assert.equal(giftPairOffer(AGENDA_2027_PRODUCT_ID, [pack({ priceAmount: '0.00' })]), null);
  });
});
