import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENDA_BUNDLE_IDS, AGENDA_LIBRO_BUNDLE_ID, AGENDAS_2_BUNDLE_ID, AGENDAS_3_BUNDLE_ID,
  bundleAgendaColors, bundleAgendaShareMinor, shouldCloseAgendaBundles,
} from '../lib/agenda-bundles';
import { AGENDA_2027_PRODUCT_ID, MONDAY_JOB_KEY, buildAgenda2027Payload } from '../lib/monday/agenda-2027';
import { LIBRO_PRODUCT_ID, LIBRO_JOB_KEY, buildLibroPayload } from '../lib/monday/libro';
import { buildInitialMondayJobs } from '../lib/monday/jobs';
import { COUPON_EXCLUDED_PRODUCT_IDS, effectiveMaxPerOrder } from '../lib/order-limits';
import { hasAgendaShippingNotice } from '../components/agenda-shipping-notice';
import { toMinor } from '../lib/money';
import type { MondayItem, MondayOrder } from '../lib/monday/shared';

const order = (totalAmount: string, shippingAmount = '199.00'): MondayOrder => ({
  id: 'bundle-order', number: 'TEST-PAQ', status: 'paid', paidAt: new Date('2026-12-11T02:00:00Z'),
  currency: 'MXN', customerFirstName: 'Ana', customerLastName: 'Pérez',
  customerEmail: 'cliente@example.test', customerPhone: '5512345678',
  shippingAddress: { line1: 'Calle Ejemplo 10', city: 'CDMX', state: 'Ciudad de México', postalCode: '03100', country: 'MX' },
  totalAmount, shippingAmount, metadata: {}, externalPaymentIntentId: 'payment-real', provider: 'mercadopago',
});
const line = (productId: string, variantName: string, totalAmount: string, quantity = 1): MondayItem =>
  ({ productId, variantName, quantity, totalAmount });

describe('Paquetes de la Agenda 2027', () => {
  it('reads the agenda colors of every option the store offers', () => {
    assert.deepEqual(bundleAgendaColors(AGENDA_LIBRO_BUNDLE_ID, 'Morada'), { morada: 1, amarilla: 0 });
    assert.deepEqual(bundleAgendaColors(AGENDA_LIBRO_BUNDLE_ID, 'Amarilla'), { morada: 0, amarilla: 1 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_2_BUNDLE_ID, '2 moradas'), { morada: 2, amarilla: 0 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_2_BUNDLE_ID, '2 amarillas'), { morada: 0, amarilla: 2 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_2_BUNDLE_ID, '1 morada + 1 amarilla'), { morada: 1, amarilla: 1 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_3_BUNDLE_ID, '3 moradas'), { morada: 3, amarilla: 0 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_3_BUNDLE_ID, '3 amarillas'), { morada: 0, amarilla: 3 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_3_BUNDLE_ID, '2 moradas + 1 amarilla'), { morada: 2, amarilla: 1 });
    assert.deepEqual(bundleAgendaColors(AGENDAS_3_BUNDLE_ID, '1 Morada y 2 Amarillas'), { morada: 1, amarilla: 2 });
  });

  it('refuses an option whose agendas do not add up, instead of guessing', () => {
    assert.throws(() => bundleAgendaColors(AGENDAS_3_BUNDLE_ID, '2 moradas'), /unknown-bundle-colors/);
    assert.throws(() => bundleAgendaColors(AGENDAS_2_BUNDLE_ID, 'Default'), /unknown-bundle-colors/);
    assert.throws(() => bundleAgendaColors(AGENDA_2027_PRODUCT_ID, 'Morada'), /not-an-agenda-bundle/);
  });

  it('sends a bundle-only order to the Agenda 2027 board with its colors and amount', () => {
    const items = [line(AGENDAS_3_BUNDLE_ID, '2 moradas + 1 amarilla', '2190.00')];
    const jobs = buildInitialMondayJobs(order('2389.00'), items);
    assert.equal(jobs[MONDAY_JOB_KEY]?.productId, AGENDA_2027_PRODUCT_ID);
    assert.equal(jobs[MONDAY_JOB_KEY]?.status, 'pending');
    assert.equal(jobs[LIBRO_JOB_KEY], undefined);
    const columns = buildAgenda2027Payload(order('2389.00'), items).columns;
    assert.equal(columns.numbers9, 3);
    assert.equal(columns.numbers_2, 2);
    assert.equal(columns.numbers_3, 1);
    assert.equal(columns.numbers, '2190.00');
    assert.equal(columns.pago, '199.00');
  });

  it('splits agenda + book between both boards so the amounts add up to what was paid', () => {
    const items = [line(AGENDA_LIBRO_BUNDLE_ID, 'Amarilla', '1149.00')];
    const paid = order('1348.00');
    const jobs = buildInitialMondayJobs(paid, items);
    assert.ok(jobs[MONDAY_JOB_KEY]);
    assert.equal(jobs[LIBRO_JOB_KEY]?.productId, LIBRO_PRODUCT_ID);
    const agenda = buildAgenda2027Payload(paid, items).columns;
    const libro = buildLibroPayload(paid, items).columns;
    assert.equal(agenda.numbers9, 1);
    assert.equal(agenda.numbers_2, 0);
    assert.equal(agenda.numbers_3, 1);
    assert.equal(libro.numbers9, 1);
    // 1,149 × 999 / 1,448 = 792.71; el resto, 356.29, es del libro.
    assert.equal(agenda.numbers, '792.71');
    assert.equal(libro.numbers, '356.29');
    assert.equal(toMinor(String(agenda.numbers)) + toMinor(String(libro.numbers)), toMinor('1149.00'));
  });

  it('adds bundles to loose agendas and books in the same order', () => {
    const items = [
      line(AGENDA_2027_PRODUCT_ID, 'Morada', '1998.00', 2),
      line(AGENDAS_2_BUNDLE_ID, '1 morada + 1 amarilla', '1590.00'),
      line(AGENDA_LIBRO_BUNDLE_ID, 'Morada', '1149.00'),
      line(LIBRO_PRODUCT_ID, 'Default', '449.00'),
    ];
    const paid = order('5385.00');
    const agenda = buildAgenda2027Payload(paid, items).columns;
    const libro = buildLibroPayload(paid, items).columns;
    assert.equal(agenda.numbers9, 5);
    assert.equal(agenda.numbers_2, 4);
    assert.equal(agenda.numbers_3, 1);
    assert.equal(libro.numbers9, 2);
    assert.equal(toMinor(String(agenda.numbers)) + toMinor(String(libro.numbers)), toMinor('5186.00'));
    assert.equal(libro.numbers, '805.29');
  });

  it('counts every unit when a bundle line has more than one', () => {
    const items = [line(AGENDAS_2_BUNDLE_ID, '2 amarillas', '3180.00', 2)];
    const columns = buildAgenda2027Payload(order('3379.00'), items).columns;
    assert.equal(columns.numbers_3, 4);
    assert.equal(columns.numbers9, 4);
  });

  it('keeps the agenda share proportional to the regular prices', () => {
    assert.equal(bundleAgendaShareMinor(AGENDAS_2_BUNDLE_ID, 159_000), 159_000);
    assert.equal(bundleAgendaShareMinor(AGENDA_LIBRO_BUNDLE_ID, 114_900), 79_271);
  });

  it('never accepts coupons, sells one per order and shows the agenda shipping notice', () => {
    for (const id of AGENDA_BUNDLE_IDS) {
      assert.ok(COUPON_EXCLUDED_PRODUCT_IDS.has(id));
      assert.equal(effectiveMaxPerOrder('physical', null, id), 1);
      assert.ok(hasAgendaShippingNotice(id));
    }
    assert.ok(COUPON_EXCLUDED_PRODUCT_IDS.has(LIBRO_PRODUCT_ID));
    assert.ok(!COUPON_EXCLUDED_PRODUCT_IDS.has(AGENDA_2027_PRODUCT_ID));
  });

  it('closes the bundles from midnight of January 1st (Mexico City) and only that week', () => {
    assert.equal(shouldCloseAgendaBundles(new Date('2026-12-31T23:59:00-06:00')), false);
    assert.equal(shouldCloseAgendaBundles(new Date('2027-01-01T00:00:00-06:00')), true);
    assert.equal(shouldCloseAgendaBundles(new Date('2027-01-05T12:00:00-06:00')), true);
    assert.equal(shouldCloseAgendaBundles(new Date('2028-01-01T00:00:00-06:00')), false);
  });
});
