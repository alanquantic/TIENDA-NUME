import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { visibleVariantName } from '../lib/variant-name';
import { renderCartRecovery, renderOrderConfirmation, type OrderEmailData } from '../lib/email-templates';

describe('nombre de la variante', () => {
  it('la variante única "Default" no se muestra', () => {
    assert.equal(visibleVariantName('Default'), null);
    assert.equal(visibleVariantName(' Default '), null);
    assert.equal(visibleVariantName(''), null);
    assert.equal(visibleVariantName(null), null);
    assert.equal(visibleVariantName(undefined), null);
  });

  it('las variantes con nombre se conservan', () => {
    assert.equal(visibleVariantName('Morada'), 'Morada');
    assert.equal(visibleVariantName('$1,000'), '$1,000');
    assert.equal(visibleVariantName('Anual'), 'Anual');
  });
});

describe('correos de pedidos con productos sin variaciones', () => {
  const order: OrderEmailData = {
    number: 'NUME-VARIANTE1',
    customerName: 'Ana García',
    customerEmail: 'ana@ejemplo.com',
    customerPhone: null,
    currency: 'MXN',
    items: [
      // Así quedaron guardados los pedidos anteriores a este cambio.
      { name: 'Numerología en el amor', variantName: 'Default', quantity: 1, totalAmount: '209.00', type: 'digital' },
      { name: 'Agenda Numerológica 2027', variantName: 'Morada', quantity: 1, totalAmount: '777.00', type: 'physical' },
    ],
    subtotalAmount: '986.00',
    discountAmount: '0.00',
    discountCode: null,
    shippingAmount: '0.00',
    taxAmount: '0.00',
    totalAmount: '986.00',
    requiresShipping: false,
    shippingMethod: null,
    shippingAddress: null,
    downloads: [],
  };

  it('la confirmación no dice "Default" y sí el color', () => {
    const { html } = renderOrderConfirmation(order);
    assert.equal(html.includes('Default'), false);
    assert.ok(html.includes('— Morada'));
  });

  it('el recordatorio de carrito no dice "Default"', () => {
    const { html } = renderCartRecovery({
      customerName: 'Ana',
      recoveryUrl: 'https://tienda.numerologia-cotidiana.com/carrito',
      items: [
        { name: 'Numerología en el amor', variantName: 'Default', quantity: 1 },
        { name: 'Agenda Numerológica 2027', variantName: 'Morada', quantity: 1 },
      ],
    });
    assert.equal(html.includes('Default'), false);
    assert.ok(html.includes('(Morada)'));
  });

  it('los nombres de variante se escapan', () => {
    const { html } = renderOrderConfirmation({
      ...order,
      items: [{ name: 'Reporte', variantName: '<b>x</b>', quantity: 1, totalAmount: '1.00', type: 'digital' }],
    });
    assert.equal(html.includes('<b>x</b>'), false);
    assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  });
});
