import { paymentHoldOf } from '../payment-hold';

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  paid: 'Pagado',
  fulfilled: 'Entregado',
  cancelled: 'Cancelado',
  refunded: 'Reembolsado',
  partially_refunded: 'Reembolso parcial',
};

/**
 * Estado de un pedido en el CSV de pedidos. Un pedido cobrado y retenido para
 * revisión vive en `cancelled` + `metadata.paymentHold`, y se exporta como
 * «Retenido» para no confundirlo con uno cancelado sin cobro.
 */
export function orderExportStatusLabel(order: { status: string; metadata: unknown }): string {
  if (paymentHoldOf(order.metadata)) return 'Retenido';
  return STATUS_LABEL[order.status] ?? order.status;
}
