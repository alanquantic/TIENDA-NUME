// Validación y montos de una venta de oficina. Puro (sin BD) para testearlo.

import { z } from 'zod';
import { checkoutLineSchema, reportInputSchema } from '../validation';

export const OFFICE_PAYMENT_METHODS = ['efectivo', 'tarjeta', 'transferencia', 'cortesia'] as const;
export type OfficePaymentMethod = (typeof OFFICE_PAYMENT_METHODS)[number];

export const OFFICE_PAYMENT_LABEL: Record<OfficePaymentMethod, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta (terminal)',
  transferencia: 'Transferencia',
  cortesia: 'Cortesía',
};

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida.');

export const officeOrderSchema = z.object({
  requestId: z.uuid().optional(),
  email: z.string().trim().email('Correo inválido.'),
  firstName: z.string().trim().min(1, 'El nombre es obligatorio.'),
  lastName: z.string().trim().min(1, 'Los apellidos son obligatorios.'),
  phone: z.string().trim().min(6, 'El teléfono es obligatorio.'),
  birthDate: dateString.nullish().or(z.literal('')),
  items: z.array(checkoutLineSchema).min(1, 'Agrega al menos un producto.'),
  reports: z.array(reportInputSchema).default([]),
  paymentMethod: z.enum(OFFICE_PAYMENT_METHODS),
  /** Folio del ticket, referencia de la transferencia, etc. */
  paymentReference: z.string().trim().max(120).nullish(),
  /**
   * Monto cobrado (ej. "1500.00"). Vacío = precio de catálogo. La diferencia
   * con el catálogo se registra como descuento.
   */
  chargedAmount: z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, 'Monto inválido.')
    .nullish()
    .or(z.literal('')),
  note: z.string().trim().max(1000).nullish(),
});

export type OfficeOrderInput = z.infer<typeof officeOrderSchema>;

export class OfficeOrderError extends Error {}

/**
 * Monto cobrado y descuento, en centavos. Cortesía = $0. Sin monto = catálogo.
 * No se permite cobrar más que el catálogo (eso sería un cargo extra, no venta).
 */
export function officeAmounts(
  subtotalMinor: number,
  paymentMethod: OfficePaymentMethod,
  chargedAmount: string | null | undefined,
): { totalMinor: number; discountMinor: number } {
  let totalMinor = subtotalMinor;
  if (paymentMethod === 'cortesia') totalMinor = 0;
  else if (chargedAmount) totalMinor = Math.round(Number(chargedAmount) * 100);

  if (!Number.isFinite(totalMinor) || totalMinor < 0) {
    throw new OfficeOrderError('Monto cobrado inválido.');
  }
  if (totalMinor > subtotalMinor) {
    throw new OfficeOrderError('El monto cobrado no puede ser mayor al precio de catálogo.');
  }
  if (totalMinor === 0 && paymentMethod !== 'cortesia') {
    throw new OfficeOrderError('Un cobro de $0 debe registrarse como cortesía.');
  }
  return { totalMinor, discountMinor: subtotalMinor - totalMinor };
}
