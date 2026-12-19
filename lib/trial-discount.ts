/**
 * Código personal de la prueba gratis de Numerathum: 20 % en el primer año del
 * Oráculo 365. Numerathum lo genera (ORACULO20- + 12 hexadecimales) y es quien
 * sabe si vale; la tienda le pregunta al aplicarlo (lib/numerathum-trial-discount.ts).
 * Aquí solo lo puro: reconocerlo, los mensajes y el monto.
 */

import { GIFT_CODE_ANALYTICS_LABEL, isGiftCode } from './gift-code';
import { GIFT_BALANCE_ANALYTICS_LABEL, isGiftBalanceCode } from './gift-balance';

export const TRIAL_DISCOUNT_CODE = /^ORACULO20-[0-9A-F]{12}$/;
export const ORACULO_365_SLUG = 'numerathum-oraculo-365';
/** Lo que llega a GA en lugar del código: el código es de una sola persona. */
export const TRIAL_DISCOUNT_ANALYTICS_LABEL = 'ORACULO20-PRUEBA';

export type TrialDiscountAnswer =
  | { valid: true; percent: number; planCode: string; expiresAt: string }
  | { valid: false; reason: string };

export function isTrialDiscountCode(code: string): boolean {
  return TRIAL_DISCOUNT_CODE.test(code.trim().toUpperCase());
}

export function analyticsCouponLabel(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  // El código de una tarjeta de regalo tampoco sale de la tienda.
  if (isGiftCode(code)) return GIFT_CODE_ANALYTICS_LABEL;
  if (isGiftBalanceCode(code)) return GIFT_BALANCE_ANALYTICS_LABEL;
  return isTrialDiscountCode(code) ? TRIAL_DISCOUNT_ANALYTICS_LABEL : code;
}

export const TRIAL_DISCOUNT_MESSAGES = {
  needsEmail: 'Escribe primero tu correo: este código es personal.',
  unavailable: 'No pudimos revisar tu código en este momento. Intenta de nuevo en unos minutos.',
  notInCart: 'Este código es para el Oráculo 365: agrégalo a tu carrito.',
} as const;

export function trialDiscountRejection(reason: string): string {
  switch (reason) {
    case 'other_email':
      return 'Este código es personal: escribe el correo con el que hiciste tu prueba de Numerathum.';
    case 'expired':
      return 'Tu beneficio de la prueba de Numerathum ya venció.';
    case 'already_paid':
      return 'Este código ya no aplica: tu plan de Numerathum ya está activo.';
    case 'not_started':
      return 'Activa primero tu prueba de Numerathum para usar este código.';
    default:
      return 'El cupón no es válido.';
  }
}

/** Descuento en centavos: el porcentaje solo sobre las líneas del Oráculo 365. */
export function trialDiscountMinor(
  lines: { slug: string; totalMinor: number }[],
  percent: number,
): number {
  const baseMinor = lines.filter((l) => l.slug === ORACULO_365_SLUG).reduce((sum, l) => sum + l.totalMinor, 0);
  return Math.min(baseMinor, Math.round((baseMinor * percent) / 100));
}
