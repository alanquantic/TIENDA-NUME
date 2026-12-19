import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ALL_GRANTED, DEFAULT_DENIED, type StoredConsent } from '../lib/analytics/consent';
import {
  clarityConsentFrom,
  decideClarity,
  hasOnlyAllowedParams,
  isPrivatePath,
} from '../lib/analytics/clarity';

const accepted: StoredConsent = { v: 1, ts: 0, s: ALL_GRANTED };
const rejected: StoredConsent = { v: 1, ts: 0, s: DEFAULT_DENIED };

function decide(overrides: Partial<Parameters<typeof decideClarity>[0]> = {}) {
  return decideClarity({
    hostname: 'tienda.numerologia-cotidiana.com',
    pathname: '/',
    search: '',
    adminPanel: false,
    consent: null,
    testMode: false,
    ...overrides,
  });
}

describe('Clarity en la tienda: cuándo se carga', () => {
  it('sin respuesta al aviso de cookies se carga sin cookies', () => {
    assert.deepEqual(decide(), {
      load: true,
      consent: { ad_Storage: 'denied', analytics_Storage: 'denied' },
    });
  });

  it('si aceptó, se carga con cookies', () => {
    assert.deepEqual(decide({ consent: accepted }), {
      load: true,
      consent: { ad_Storage: 'granted', analytics_Storage: 'granted' },
    });
  });

  it('si rechazó, no se carga', () => {
    assert.deepEqual(decide({ consent: rejected }), { load: false, reason: 'rejected' });
  });

  it('vistas previas y local no mandan datos, salvo en modo prueba', () => {
    assert.deepEqual(decide({ hostname: 'tienda-nume-git-x.vercel.app' }), { load: false, reason: 'host' });
    assert.deepEqual(decide({ hostname: 'localhost' }), { load: false, reason: 'host' });
    assert.deepEqual(decide({ hostname: 'www.numerologia-cotidiana.com' }), { load: false, reason: 'host' });
    assert.equal(decide({ hostname: 'localhost', testMode: true }).load, true);
  });

  it('el panel nunca se graba, aunque su ruta sea secreta', () => {
    assert.deepEqual(decide({ pathname: '/ruta-secreta/productos', adminPanel: true }), {
      load: false,
      reason: 'private',
    });
    assert.deepEqual(decide({ pathname: '/ruta-secreta', adminPanel: true, testMode: true }), {
      load: false,
      reason: 'private',
    });
  });

  it('no se carga si la visita empieza en la cuenta, el pago confirmado o un carrito recuperado', () => {
    for (const pathname of [
      '/admin',
      '/admin/pedidos',
      '/cuenta',
      '/cuenta/login',
      '/checkout/success',
      '/checkout/cancel',
      '/carrito/recuperar/abc123',
      '/regalo/TARJETA-BCDFG-HJKLM-NPQRS',
    ]) {
      assert.equal(isPrivatePath(pathname), true, pathname);
      assert.deepEqual(decide({ pathname }), { load: false, reason: 'private' }, pathname);
    }
  });

  it('las páginas de compra sí se graban', () => {
    for (const pathname of ['/', '/productos/agenda-numerologica-2027', '/carrito', '/checkout', '/planes']) {
      assert.equal(isPrivatePath(pathname), false, pathname);
      assert.equal(decide({ pathname }).load, true, pathname);
    }
    assert.equal(isPrivatePath('/cuentas-claras'), false);
  });

  it('solo acepta parámetros de campaña y el del carrito', () => {
    assert.equal(hasOnlyAllowedParams(''), true);
    assert.equal(hasOnlyAllowedParams('?utm_source=fb&utm_campaign=agenda&fbclid=x'), true);
    assert.equal(hasOnlyAllowedParams('?carrito=1&gclid=y'), true);
    for (const search of [
      '?token=abc', '?email=a%40b.com', '?payment_id=1', '?collection_id=2', '?next=/cuenta',
      // Canje de una tarjeta de regalo: el código va en la dirección del checkout.
      '?regalo=TARJETA-BCDFG-HJKLM-NPQRS',
    ]) {
      assert.equal(hasOnlyAllowedParams(search), false, search);
      assert.deepEqual(decide({ search }), { load: false, reason: 'unknown-params' }, search);
    }
  });

  it('el consentimiento pasa tal cual a Clarity', () => {
    assert.deepEqual(clarityConsentFrom(null), { ad_Storage: 'denied', analytics_Storage: 'denied' });
    assert.deepEqual(clarityConsentFrom({ ...DEFAULT_DENIED, analytics_storage: 'granted' }), {
      ad_Storage: 'denied',
      analytics_Storage: 'granted',
    });
  });
});
