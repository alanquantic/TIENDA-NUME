import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { actorForPayload, buildPurchasePayload, orderOriginOf, type OrderLike } from '../lib/external-purchase';
import { OfficeOrderError, officeAmounts, officeOrderSchema } from '../lib/office/order-input';
import { officeSystemFor, officeUrl } from '../lib/office/systems';
import { buildReportMetas } from '../lib/report-metas';
import { PRODUCT_TO_REPORTS } from '../lib/report-catalog';

const env = {
  ARITHMAX_OFFICE_API_URL: 'https://arithmax.example/webhooks/store/office/',
  NUMERATHUM_OFFICE_API_URL: 'https://numerathum.example/api/webhooks/store-office',
};

describe('ruteo de ventas de oficina', () => {
  it('cada grupo va a su sistema', () => {
    assert.equal(officeSystemFor('license'), 'arithmax');
    assert.equal(officeSystemFor('membership'), 'membresias');
    assert.equal(officeSystemFor('numerathum'), 'numerathum');
    assert.equal(officeSystemFor('kit-primavera'), 'numerathum');
    assert.equal(officeSystemFor('agenda-fisica-2026'), 'numerathum');
  });

  it('arma la URL de cada operación y quita la diagonal final', () => {
    assert.equal(officeUrl('arithmax', 'purchase', env), 'https://arithmax.example/webhooks/store/office/purchase');
    assert.equal(
      officeUrl('numerathum', 'resend-access', env),
      'https://numerathum.example/api/webhooks/store-office/resend-access',
    );
    assert.equal(officeUrl('membresias', 'account-lookup', env), null);
  });
});

describe('montos de la venta de oficina', () => {
  it('sin monto cobra el catálogo', () => {
    assert.deepEqual(officeAmounts(250000, 'efectivo', null), { totalMinor: 250000, discountMinor: 0 });
  });

  it('un monto menor queda como descuento', () => {
    assert.deepEqual(officeAmounts(250000, 'tarjeta', '2000.50'), { totalMinor: 200050, discountMinor: 49950 });
  });

  it('cortesía es $0 aunque traiga monto', () => {
    assert.deepEqual(officeAmounts(250000, 'cortesia', '100'), { totalMinor: 0, discountMinor: 250000 });
  });

  it('no permite cobrar más que el catálogo ni $0 sin cortesía', () => {
    assert.throws(() => officeAmounts(1000, 'efectivo', '10.01'), OfficeOrderError);
    assert.throws(() => officeAmounts(1000, 'transferencia', '0'), OfficeOrderError);
  });

  it('valida el formulario', () => {
    const ok = officeOrderSchema.safeParse({
      email: 'cliente@example.test',
      firstName: 'Ana',
      lastName: 'López',
      phone: '5512345678',
      items: [{ variantId: '00000000-0000-4000-8000-000000000001', quantity: 1 }],
      paymentMethod: 'efectivo',
    });
    assert.ok(ok.success);
    assert.deepEqual(ok.data.reports, []);
    const bad = officeOrderSchema.safeParse({ email: 'x', items: [], paymentMethod: 'bitcoin' });
    assert.equal(bad.success, false);
  });
});

describe('payload con origen', () => {
  const order: OrderLike = {
    id: 'order-1',
    number: 'NUME-1',
    status: 'paid',
    currency: 'MXN',
    paidAt: '2026-12-02T18:00:00.000Z',
    subtotalAmount: '2699.00',
    discountAmount: '0.00',
    discountCode: null,
    shippingAmount: '0.00',
    taxAmount: '0.00',
    totalAmount: '2699.00',
    requiresShipping: false,
    shippingMethod: null,
    shippingAddress: null,
    requiresInvoice: false,
    billingInfo: null,
    customerEmail: 'cliente@example.test',
    customerFirstName: 'Ana',
    customerLastName: 'López',
    customerPhone: null,
    customerBirthDate: null,
  };
  const item = {
    id: 'item-1',
    slug: 'licencia-software-arithmax-1-ano',
    name: 'Licencia Arithmax 1 año',
    variantName: null,
    sku: null,
    type: 'digital' as const,
    quantity: 1,
    unitAmount: '2699.00',
    totalAmount: '2699.00',
  };

  it('compra en línea: origin online sin autor', () => {
    const payload = buildPurchasePayload({ kind: 'license', order, items: [item], triggerItems: [item] });
    assert.equal(payload.order.origin, 'online');
    assert.equal(payload.order.createdBy, null);
  });

  it('venta de oficina: origin office con el admin', () => {
    const createdBy = { id: 'admin-1', email: 'admin@example.test', name: 'Admin' };
    const payload = buildPurchasePayload({
      kind: 'license',
      order: { ...order, metadata: { origin: 'office', createdBy } },
      items: [item],
      triggerItems: [item],
    });
    assert.equal(payload.order.origin, 'office');
    assert.deepEqual(payload.order.createdBy, createdBy);
    assert.equal(payload.triggeredBy[0].access?.planCode, 'arithmax-1-ano');
  });

  it('admin sin nombre: se manda su correo, nunca null (los receptores responden 400)', () => {
    const actor = { id: 'admin-1', email: 'admin@example.test', name: null };
    const named = { ...actor, name: 'admin@example.test' };
    assert.deepEqual(actorForPayload(actor), named);
    assert.deepEqual(actorForPayload({ ...actor, name: '  ' }), named);
    assert.deepEqual(orderOriginOf({ origin: 'office', createdBy: actor }).createdBy, named);
  });

  it('metadata ajena no se toma como oficina', () => {
    assert.deepEqual(orderOriginOf({ origin: 'otra' }), { origin: 'online', createdBy: null });
    assert.deepEqual(orderOriginOf(null), { origin: 'online', createdBy: null });
  });
});

describe('datos de reportes', () => {
  // Un producto con reporte generado que pide pareja.
  const [slug, mappings] = Object.entries(PRODUCT_TO_REPORTS).find(([, m]) =>
    m.some((r) => r.kind === 'generated' && r.needsPartner),
  )!;
  const report = mappings.find((r) => r.kind === 'generated' && r.needsPartner)!;
  const line = { slug, variantId: 'v1', variantName: null, variantAttributes: {} };
  const person = { name: 'Ana López', birthDate: '1990-01-02' };

  it('informa cuando faltan los datos', () => {
    const { missing } = buildReportMetas(line, []);
    assert.ok(missing.some((m) => m.reportKey === report.report && m.field === 'person'));
  });

  it('informa cuando falta la pareja', () => {
    const { missing, metas } = buildReportMetas(line, [{ variantId: 'v1', reportKey: report.report, person }]);
    assert.ok(missing.some((m) => m.reportKey === report.report && m.field === 'partner'));
    assert.ok(metas.some((m) => m.key === report.report));
  });

  it('con datos completos no falta nada', () => {
    const inputs = mappings
      .filter((r) => r.kind === 'generated')
      .map((r) => ({ variantId: 'v1', reportKey: r.report, person, partner: person }));
    const { missing, metas } = buildReportMetas(line, inputs);
    assert.deepEqual(missing, []);
    assert.ok(metas.find((m) => m.key === report.report)?.partner);
  });

  it('ignora datos de otra variante', () => {
    const { missing } = buildReportMetas(line, [
      { variantId: 'otra', reportKey: report.report, person, partner: person },
    ]);
    assert.ok(missing.length > 0);
  });
});
