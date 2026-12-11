import 'server-only';
import { randomUUID } from 'node:crypto';
import { postSignedJson } from './external-hooks';
import { officeUrl } from './office/systems';
import type { TrialDiscountAnswer } from './trial-discount';

/**
 * Pregunta a Numerathum si el código personal de una prueba vale para este
 * correo. Firmado con STORE_WEBHOOK_SECRET, en la misma ruta base que las
 * ventas de oficina (NUMERATHUM_OFFICE_API_URL). Solo lee: el código deja de
 * valer cuando la compra activa el plan. null = no se pudo preguntar.
 */
export async function askNumerathumTrialDiscount(code: string, email: string): Promise<TrialDiscountAnswer | null> {
  const url = officeUrl('numerathum', 'trial-discount');
  if (!url) {
    console.error('[cupon-prueba] falta NUMERATHUM_OFFICE_API_URL');
    return null;
  }
  const requestId = randomUUID();
  const result = await postSignedJson(
    url,
    { event: 'trial.discount', requestId, sentAt: new Date().toISOString(), code, email: email.trim().toLowerCase() },
    { 'X-Nume-Event': 'trial.discount', 'X-Nume-Delivery': requestId },
    true,
  );
  const body = result.body as Partial<TrialDiscountAnswer> & { ok?: boolean } | null;
  if (!result.ok || !body || body.ok !== true || typeof body.valid !== 'boolean') {
    console.error('[cupon-prueba] Numerathum no respondió bien', { status: result.httpStatus, error: result.error });
    return null;
  }
  if (body.valid && typeof (body as { percent?: unknown }).percent !== 'number') return null;
  return body as TrialDiscountAnswer;
}
