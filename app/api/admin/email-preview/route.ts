import { config } from '@/lib/config';
import { adminHref } from '@/lib/admin-path';
import {
  renderOrderConfirmation,
  renderOrderFailed,
  renderGiftRevocationNotification,
  renderOrderHeldNotification,
  renderOrderNotification,
  type OrderEmailData,
} from '@/lib/email-templates';
import { giftCardLinks } from '@/lib/gift-code';

export const runtime = 'nodejs';

const sample: OrderEmailData = {
  number: 'NUME-EJEMPLO01',
  customerName: 'Ana García López',
  customerEmail: 'ana@ejemplo.com',
  customerPhone: '55 1234 5678',
  currency: config.currency,
  items: [
    {
      name: 'Reporte: Numerología de Pareja',
      variantName: null,
      quantity: 1,
      totalAmount: '299.00',
      type: 'digital',
    },
    {
      name: 'Agenda Numerológica 2026 Física',
      variantName: null,
      quantity: 2,
      totalAmount: '1398.00',
      type: 'physical',
    },
  ],
  subtotalAmount: '1697.00',
  discountAmount: '169.70',
  discountCode: 'BIENVENIDA',
  shippingAmount: '0.00',
  taxAmount: '0.00',
  totalAmount: '1527.30',
  requiresShipping: true,
  shippingMethod: 'Envío estándar (México)',
  shippingAddress: {
    name: 'Ana García López',
    line1: 'Av. Reforma 123',
    line2: 'Depto 4',
    city: 'Ciudad de México',
    state: 'CDMX',
    postalCode: '06600',
    country: 'MX',
  },
  downloads: [
    { name: 'Agenda Numerológica 2027', url: `${config.appUrl}/api/descargas/ejemplo`, password: 'ana@ejemplo.com', limit: 5 },
  ],
  reports: [
    { name: 'Reporte: Numerología de Pareja', url: 'https://generador.up.railway.app/files/abc123/reporte-pareja.pdf' },
    { name: 'Reporte: ¿Quién soy?', url: 'https://generador.up.railway.app/files/def456/reporte-quien-soy.pdf' },
  ],
};

// Compra de una tarjeta de regalo (el código es de ejemplo: no existe en la base).
const giftSample: OrderEmailData = {
  ...sample,
  items: [
    {
      name: 'Tarjeta de regalo · Agenda Numerológica 2027',
      variantName: null,
      quantity: 1,
      totalAmount: '957.00',
      type: 'digital',
    },
  ],
  subtotalAmount: '957.00',
  discountAmount: '0.00',
  discountCode: null,
  totalAmount: '957.00',
  requiresShipping: false,
  shippingMethod: null,
  shippingAddress: null,
  downloads: [],
  reports: [],
  giftCards: [giftCardLinks('TARJETA-BCDFG-HJKLM-23456', config.appUrl)],
};

// Compra de una tarjeta de saldo y uso de saldo con remanente (códigos de ejemplo: no existen en la base).
const balanceSample: OrderEmailData = {
  ...sample,
  items: [
    {
      name: 'Tarjeta de regalo Numerológica',
      variantName: '$1,000',
      quantity: 1,
      totalAmount: '1000.00',
      type: 'digital',
    },
  ],
  subtotalAmount: '1000.00',
  discountAmount: '0.00',
  discountCode: null,
  shippingAmount: '0.00',
  taxAmount: '0.00',
  totalAmount: '1000.00',
  requiresShipping: false,
  shippingMethod: null,
  shippingAddress: null,
  downloads: [],
  reports: [],
  giftBalances: [{ code: 'SALDO-BCDFG-HJKLM-23456', amount: '1150.00', expiresLabel: '19 de diciembre de 2027' }],
};
const balanceUseSample: OrderEmailData = {
  ...sample,
  discountCode: 'SALDO-BCDFG-HJKLM-23456',
  giftBalanceRemainder: { code: 'SALDO-NPQRS-TVWXZ-34567', amount: '250.00', expiresLabel: '19 de diciembre de 2027' },
};

// Canje de una tarjeta de regalo: la agenda sale en $0 y el envío estándar va incluido.
const redemptionSample: OrderEmailData = {
  ...sample,
  number: 'NUME-EJEMPLO02',
  items: [
    { name: 'Agenda Numerológica 2027', variantName: 'Morada', quantity: 1, totalAmount: '777.00', type: 'physical' },
  ],
  subtotalAmount: '777.00',
  discountAmount: '777.00',
  discountCode: 'TARJETA-BCDFG-HJKLM-23456',
  shippingAmount: '0.00',
  totalAmount: '0.00',
  shippingMethod: 'Envío estándar',
  downloads: [],
  reports: [],
};

// Vista previa de los templates (protegida por el middleware de /api/admin/*).
// Uso: /api/admin/email-preview?type=confirmation  |  ?type=failed  |  ?type=notification  |  ?type=retenido  |  ?type=desactivadas  |  ?type=regalo  |  ?type=canje  |  ?type=saldo  |  ?type=saldo-uso
export async function GET(req: Request) {
  const type = new URL(req.url).searchParams.get('type') ?? 'confirmation';
  const adminUrl = `${config.appUrl}${adminHref('/pedidos/ejemplo')}`;
  const render = (): { html: string } => {
    switch (type) {
      case 'failed':
        return renderOrderFailed(sample);
      case 'notification':
        return renderOrderNotification({
          ...sample,
          adminUrl,
          provider: 'mercadopago',
          isTest: false,
          requiresInvoice: true,
        });
      case 'retenido':
        return renderOrderHeldNotification({
          ...balanceUseSample,
          giftBalanceRemainder: null,
          adminUrl,
          provider: 'mercadopago',
          isTest: false,
          requiresInvoice: false,
          paymentId: '1234567890',
          reasonText:
            'Cuando llegó el pago (el pedido ya estaba cancelado), la tarjeta de regalo SALDO-•••••-•••••-•3456 ya la había usado el pedido pagado NUME-EJEMPLO02.',
          latePaymentReason: false,
        });
      case 'desactivadas':
        return renderGiftRevocationNotification({
          number: sample.number,
          customerName: sample.customerName,
          customerEmail: sample.customerEmail,
          currency: sample.currency,
          adminUrl,
          paymentStatus: 'refunded',
          paymentId: '1234567890',
          deactivated: [
            { code: 'SALDO-BCDFG-HJKLM-23456', amount: '1150.00' },
            { code: 'SALDO-NPQRS-TVWXZ-34567', amount: '250.00' },
          ],
          spent: [{ code: 'SALDO-CDFGH-JKLMN-45678', orderNumber: 'NUME-EJEMPLO02', amount: '900.00' }],
        });
      case 'regalo':
        return renderOrderConfirmation(giftSample);
      case 'canje':
        return renderOrderConfirmation(redemptionSample);
      case 'saldo':
        return renderOrderConfirmation(balanceSample);
      case 'saldo-uso':
        return renderOrderConfirmation(balanceUseSample);
      default:
        return renderOrderConfirmation(sample);
    }
  };
  const { html } = render();
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
