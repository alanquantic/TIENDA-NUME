import { adminHref } from '../admin-path';
import { config } from '../config';
import { db } from '../db';
import { sendGiftRevocationNotification } from '../email';
import { revokeGiftCardsForPayment, type RevokeResult } from '../gift-revoke';

/**
 * Un pago se reembolsó o se disputó: desactiva las tarjetas de regalo sin
 * gastar que emitió el pedido y avisa al equipo. Si el correo falla, la
 * desactivación ya quedó guardada (y no se repite).
 */
export async function revokeGiftCardsAfterRefund(input: {
  orderId: string;
  paymentId: string;
  status: string;
  mode: string;
}): Promise<RevokeResult> {
  const result = await revokeGiftCardsForPayment(db, input);
  if (result.status !== 'revoked') return result;

  const { order, revocation } = result;
  console.error(
    `[regalo] pago ${revocation.paymentId} del pedido ${order.number} en ${revocation.status}: ${revocation.deactivated.length} tarjetas desactivadas, ${revocation.spent.length} ya gastadas`,
  );
  try {
    await sendGiftRevocationNotification(
      {
        number: order.number,
        customerName: `${order.customerFirstName ?? ''} ${order.customerLastName ?? ''}`.trim(),
        customerEmail: order.customerEmail,
        currency: order.currency,
        adminUrl: `${config.appUrl}${adminHref(`/pedidos/${order.id}`)}`,
        paymentStatus: revocation.status,
        paymentId: revocation.paymentId,
        deactivated: revocation.deactivated,
        spent: revocation.spent.map((entry) => ({
          code: entry.code,
          orderNumber: entry.orderNumber,
          amount: entry.amount,
        })),
      },
      order.id,
    );
  } catch (err) {
    console.error('[regalo] no se pudo enviar el aviso de tarjetas desactivadas', order.number, err);
  }
  return result;
}
