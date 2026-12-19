import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LATE_PAYMENT_GRACE_DAYS,
  latePaymentPastGrace,
  paymentHoldOf,
  paymentHoldReasonText,
  type PaymentHold,
} from '../lib/payment-hold';
import { maskGiftCode } from '../lib/gift-code';
import { orderExportStatusLabel } from '../lib/admin/order-status-label';
import {
  renderOrderHeldNotification,
  renderOrderNotification,
  type OrderHeldEmailData,
} from '../lib/email-templates';

// Códigos de prueba (formato válido, no existen en la tienda).
const SALDO = 'SALDO-BCDFG-HJKLM-23456';
const TARJETA = 'TARJETA-BCDFG-HJKLM-23456';
const CANCELLED = new Date('2027-01-10T18:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const hold = (over: Partial<PaymentHold> = {}): PaymentHold => ({
  reason: 'gift-code-unavailable',
  code: SALDO,
  codeProblem: 'used',
  rivalOrder: { id: 'r', number: 'NUME-RIVAL' },
  paymentId: 'mp-1',
  amount: '550.00',
  at: '2027-01-12T18:00:00.000Z',
  late: false,
  cancelledAt: null,
  ...over,
});

describe('margen del pago tardío', () => {
  const cancelled = { status: 'cancelled', cancelledAt: CANCELLED, updatedAt: CANCELLED };

  it('hasta 7 días después de cancelado se entrega; después se retiene', () => {
    assert.equal(LATE_PAYMENT_GRACE_DAYS, 7);
    assert.equal(latePaymentPastGrace(cancelled, new Date(CANCELLED.getTime() + 7 * DAY)), false);
    assert.equal(latePaymentPastGrace(cancelled, new Date(CANCELLED.getTime() + 7 * DAY + 1000)), true);
  });

  it('un pedido pendiente nunca es tardío; sin fecha de cancelación usa la última actualización', () => {
    assert.equal(latePaymentPastGrace({ ...cancelled, status: 'pending' }, new Date(CANCELLED.getTime() + 30 * DAY)), false);
    assert.equal(
      latePaymentPastGrace({ status: 'cancelled', cancelledAt: null, updatedAt: CANCELLED }, new Date(CANCELLED.getTime() + 8 * DAY)),
      true,
    );
  });
});

describe('motivo de la retención', () => {
  it('tarjeta usada por un pedido pagado: nombra el pedido y enmascara el código', () => {
    const text = paymentHoldReasonText(hold());
    assert.equal(
      text,
      'Cuando se confirmó el pago, la tarjeta de regalo SALDO-•••••-•••••-•3456 ya la había usado el pedido pagado NUME-RIVAL.',
    );
    assert.equal(text.includes(SALDO), false);
  });

  it('desactivada, vencida, y pago que llegó con el pedido ya cancelado', () => {
    assert.match(paymentHoldReasonText(hold({ codeProblem: 'inactive', rivalOrder: null })), /estaba desactivada/);
    assert.match(paymentHoldReasonText(hold({ codeProblem: 'expired', rivalOrder: null })), /ya había vencido/);
    assert.match(paymentHoldReasonText(hold({ late: true })), /^Cuando llegó el pago \(el pedido ya estaba cancelado\)/);
  });

  it('pago tardío: cuántos días después llegó y cuál es el margen', () => {
    const text = paymentHoldReasonText(
      hold({ reason: 'late-payment', code: null, codeProblem: null, rivalOrder: null, late: true, cancelledAt: CANCELLED.toISOString(), at: '2027-01-20T18:00:00.000Z' }),
    );
    assert.equal(text, 'El pago llegó 10 días después de que el pedido se canceló (el margen es de 7 días).');
  });

  it('lee la marca guardada con sus campos nuevos', () => {
    const stored = hold({ reason: 'late-payment', late: true, cancelledAt: CANCELLED.toISOString() });
    assert.deepEqual(paymentHoldOf({ paymentHold: stored }), stored);
    assert.deepEqual(paymentHoldOf({ paymentHold: { ...stored, rivalOrder: { id: 5 } } })?.rivalOrder, null);
  });
});

describe('códigos enmascarados', () => {
  it('deja el prefijo y los últimos 4 caracteres', () => {
    assert.equal(maskGiftCode(SALDO), 'SALDO-•••••-•••••-•3456');
    assert.equal(maskGiftCode(TARJETA), 'TARJETA-•••••-•••••-•3456');
    assert.equal(maskGiftCode(` ${SALDO.toLowerCase()} `), 'SALDO-•••••-•••••-•3456');
  });
});

describe('CSV de pedidos', () => {
  it('un pedido cobrado y retenido se exporta como «Retenido»', () => {
    assert.equal(orderExportStatusLabel({ status: 'cancelled', metadata: { paymentHold: hold() } }), 'Retenido');
    assert.equal(orderExportStatusLabel({ status: 'cancelled', metadata: {} }), 'Cancelado');
    assert.equal(orderExportStatusLabel({ status: 'paid', metadata: null }), 'Pagado');
    assert.equal(orderExportStatusLabel({ status: 'otro', metadata: null }), 'otro');
  });
});

describe('correos internos', () => {
  const data: OrderHeldEmailData = {
    number: 'NUME-1042',
    customerName: 'Ana García',
    customerEmail: 'ana@ejemplo.com',
    customerPhone: null,
    currency: 'MXN',
    items: [{ name: 'Agenda 2027', variantName: null, quantity: 1, totalAmount: '1000.00', type: 'physical' }],
    subtotalAmount: '1000.00',
    discountAmount: '450.00',
    discountCode: SALDO,
    shippingAmount: '0.00',
    taxAmount: '0.00',
    totalAmount: '550.00',
    requiresShipping: true,
    shippingMethod: null,
    shippingAddress: null,
    downloads: [],
    adminUrl: 'https://tienda.test/admin/pedidos/123',
    provider: 'mercadopago',
    isTest: false,
    requiresInvoice: false,
    paymentId: 'mp-1',
    reasonText: paymentHoldReasonText(hold({ reason: 'late-payment', code: null, codeProblem: null, rivalOrder: null, late: true, cancelledAt: CANCELLED.toISOString(), at: '2027-01-20T18:00:00.000Z' })),
    latePaymentReason: true,
  };

  it('el aviso de retenido dice el motivo y no muestra el código completo', () => {
    const { html } = renderOrderHeldNotification(data);
    assert.ok(html.includes('El pago llegó 10 días después'));
    assert.equal(html.includes(SALDO), false);
    assert.ok(html.includes('SALDO-•••••-•••••-•3456'));
  });

  it('el aviso de pedido nuevo tampoco muestra el código completo', () => {
    const { html } = renderOrderNotification(data);
    assert.equal(html.includes(SALDO), false);
    assert.ok(html.includes('Saldo de tarjeta de regalo (SALDO-•••••-•••••-•3456)'));
  });
});
