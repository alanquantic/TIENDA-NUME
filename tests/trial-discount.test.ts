import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ORACULO_365_SLUG,
  analyticsCouponLabel,
  isTrialDiscountCode,
  trialDiscountMinor,
  trialDiscountRejection,
} from '../lib/trial-discount';

describe('código personal de la prueba de Numerathum', () => {
  it('reconoce solo el formato que genera Numerathum', () => {
    assert.equal(isTrialDiscountCode('ORACULO20-7F3A09BC12DE'), true);
    assert.equal(isTrialDiscountCode(' oraculo20-7f3a09bc12de '), true);
    for (const code of ['ORACULO20-123', 'ORACULO20-7F3A09BC12DEX', 'CUPON10', 'ORACULO-7F3A09BC12DE']) {
      assert.equal(isTrialDiscountCode(code), false, code);
    }
  });

  it('descuenta el porcentaje solo al Oráculo 365', () => {
    const lines = [
      { slug: ORACULO_365_SLUG, totalMinor: 189_900 },
      { slug: 'agenda-numerologica-2027', totalMinor: 99_900 },
    ];
    assert.equal(trialDiscountMinor(lines, 20), 37_980);
    assert.equal(trialDiscountMinor([{ slug: 'agenda-numerologica-2027', totalMinor: 99_900 }], 20), 0);
    assert.equal(trialDiscountMinor([{ slug: ORACULO_365_SLUG, totalMinor: 100 }], 150), 100);
  });

  it('explica por qué no aplica', () => {
    assert.match(trialDiscountRejection('other_email'), /correo con el que hiciste tu prueba/);
    assert.match(trialDiscountRejection('expired'), /venció/);
    assert.match(trialDiscountRejection('already_paid'), /ya está activo/);
    assert.match(trialDiscountRejection('not_started'), /Activa primero/);
    assert.equal(trialDiscountRejection('not_found'), 'El cupón no es válido.');
  });

  it('a la analítica no llega el código personal', () => {
    assert.equal(analyticsCouponLabel('ORACULO20-7F3A09BC12DE'), 'ORACULO20-PRUEBA');
    assert.equal(analyticsCouponLabel('NAVIDAD10'), 'NAVIDAD10');
    assert.equal(analyticsCouponLabel(null), undefined);
  });
});
