import 'server-only';
import { randomUUID } from 'node:crypto';
import { postSignedJson, type SignedPostResult } from '../external-hooks';
import { actorForPayload, type OrderActor } from '../external-purchase';
import { OFFICE_SYSTEM_KIND, officeUrl, type OfficeSystem } from './systems';

/**
 * Consulta y reenvío de accesos en los sistemas externos (Arithmax, Numerathum,
 * membresías). Los correos al cliente los manda cada sistema; la tienda solo
 * pide la acción y guarda la respuesta en la bitácora.
 */

export type AccessCallResult =
  | { configured: false; system: OfficeSystem }
  | ({ configured: true; system: OfficeSystem; requestId: string } & SignedPostResult);

async function callAccess(
  system: OfficeSystem,
  operation: 'resend-access' | 'account-lookup',
  body: Record<string, unknown>,
): Promise<AccessCallResult> {
  const url = officeUrl(system, operation);
  if (!url) return { configured: false, system };
  const requestId = randomUUID();
  const event = operation === 'resend-access' ? 'access.resend' : 'access.lookup';
  const payload = {
    event,
    requestId,
    sentAt: new Date().toISOString(),
    kind: OFFICE_SYSTEM_KIND[system],
    ...body,
  };
  const result = await postSignedJson(url, payload, {
    'X-Nume-Event': event,
    'X-Nume-Kind': payload.kind,
    'X-Nume-Delivery': requestId,
  }, true);
  return { configured: true, system, requestId, ...result };
}

export function lookupAccount(system: OfficeSystem, email: string) {
  return callAccess(system, 'account-lookup', { email: email.trim().toLowerCase() });
}

export function resendAccess(system: OfficeSystem, email: string, requestedBy: OrderActor) {
  return callAccess(system, 'resend-access', {
    email: email.trim().toLowerCase(),
    requestedBy: actorForPayload(requestedBy),
  });
}
