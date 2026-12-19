import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { couponBaseMinor, isGiftCardLine, thresholdSubtotalMinor } from '../lib/coupon-base';
import { GIFT_AGENDA_SLUG } from '../lib/gift-code';
import { GIFT_BALANCE_SLUG } from '../lib/gift-balance';

const agenda = { productId: 'agenda', slug: 'agenda-2027', totalMinor: 77_700 };
const reporte = { productId: 'reporte', slug: 'quien-soy', totalMinor: 29_900 };
const tarjetaAgenda = { productId: 'tarjeta-agenda', slug: GIFT_AGENDA_SLUG, totalMinor: 77_700 };
const tarjetaSaldo = { productId: 'tarjeta-saldo', slug: GIFT_BALANCE_SLUG, totalMinor: 100_000 };

describe('mínimos del cupón y del envío gratis', () => {
  it('las tarjetas de regalo no cuentan para alcanzar un mínimo', () => {
    assert.equal(isGiftCardLine(tarjetaAgenda), true);
    assert.equal(isGiftCardLine(tarjetaSaldo), true);
    assert.equal(isGiftCardLine(agenda), false);
    assert.equal(thresholdSubtotalMinor([reporte, tarjetaSaldo, tarjetaAgenda]), 29_900);
    assert.equal(thresholdSubtotalMinor([agenda, reporte]), 107_600);
    assert.equal(thresholdSubtotalMinor([tarjetaSaldo]), 0);
  });

  it('un cupón nunca descuenta una tarjeta de regalo (ni de carrito ni de producto)', () => {
    assert.equal(couponBaseMinor([reporte, tarjetaSaldo, tarjetaAgenda], { scope: 'cart', productId: null }), 29_900);
    assert.equal(couponBaseMinor([tarjetaSaldo, tarjetaAgenda], { scope: 'cart', productId: null }), 0);
    assert.equal(couponBaseMinor([tarjetaSaldo], { scope: 'product', productId: 'tarjeta-saldo' }), 0);
    assert.equal(couponBaseMinor([tarjetaAgenda], { scope: 'product', productId: 'tarjeta-agenda' }), 0);
  });
});
