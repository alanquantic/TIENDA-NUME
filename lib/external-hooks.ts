import 'server-only';
import { createHmac } from 'node:crypto';
import {
  buildPurchasePayload,
  envVarFor,
  type ExternalHookKind,
  type ExternalPurchasePayload,
  type ItemLike,
  type OrderLike,
} from './external-purchase';
import { officeSystemFor, officeUrl } from './office/systems';

/**
 * Envío del aviso a sistemas externos cuando se completa una compra de cierto
 * grupo (membresías, licencias Arithmax, Numerathum, Kit Primavera).
 *
 * El OBJETO y su armado viven en `lib/external-purchase.ts` (puro y testeable);
 * aquí solo está el transporte (HTTP + firma), que es server-only porque usa
 * node:crypto y el secreto compartido.
 *
 * Se dispara UNA vez por grupo presente en el pedido (no una por producto) y
 * siempre lleva el pedido completo + el cliente.
 *
 * Son TRES destinos (el ruteo vive en `ENDPOINT_ENV`, en external-purchase):
 *
 *   MEMBERSHIP_WEBHOOK_URL=https://...      ← 1. membresías 180/360
 *   LICENSE_WEBHOOK_URL=https://...         ← 2. licencias Arithmax 1/3 años
 *   KIT_NUMERATHUM_WEBHOOK_URL=https://...  ← 3. Kit Primavera Y Numerathum
 *   STORE_WEBHOOK_SECRET=...                ← firma HMAC-SHA256 (mismo valor en el API receptor)
 *
 * ⚠️ INACTIVO mientras no exista la variable de entorno del endpoint: en ese
 * caso solo deja rastro en consola y no envía nada.
 */

export type {
  ExternalHookKind,
  ExternalPurchasePayload,
  ItemLike,
  OrderLike,
} from './external-purchase';
export { buildPurchasePayload, EXTERNAL_EVENT, ENDPOINT_ENV, envVarFor } from './external-purchase';

export function endpointFor(kind: ExternalHookKind): string | null {
  return process.env[envVarFor(kind)] || null;
}

/** Respuesta de un sistema externo: código HTTP y cuerpo (JSON si se pudo leer). */
export type SignedPostResult = {
  url: string;
  httpStatus: number | null;
  ok: boolean;
  body: unknown;
  error: string | null;
};

/**
 * POST firmado (HMAC-SHA256 del cuerpo exacto en `X-Signature`, con
 * STORE_WEBHOOK_SECRET). Nunca lanza: los errores de red vuelven en `error`.
 */
export async function postSignedJson(
  url: string,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
  requireSignature = false,
): Promise<SignedPostResult> {
  // Se firma EXACTAMENTE el mismo string que se envía como cuerpo.
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extraHeaders };
  const secret = process.env.STORE_WEBHOOK_SECRET;
  if (secret) {
    headers['X-Signature'] = createHmac('sha256', secret).update(body).digest('hex');
  } else if (requireSignature) {
    return { url, httpStatus: null, ok: false, body: null, error: 'Falta STORE_WEBHOOK_SECRET.' };
  } else {
    console.warn(`[hook] sin STORE_WEBHOOK_SECRET: ${url} se llama SIN firma y puede responder 401.`);
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text.slice(0, 2000);
    }
    return { url, httpStatus: res.status, ok: res.ok, body: parsed, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (err) {
    return { url, httpStatus: null, ok: false, body: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export type ExternalPurchaseResult = {
  payload: ExternalPurchasePayload;
  /** null = no se envió (sin endpoint configurado o pedido sin pagar). */
  delivery: SignedPostResult | null;
  /** Por qué no se envió. */
  skipped: 'not_paid' | 'not_configured' | null;
  /** Ruta usada: la de oficina (ventas del admin) o la de compra en línea. */
  route: 'office' | 'online';
};

/**
 * Envía el aviso. Best-effort: NUNCA lanza, para no romper el fulfillment ni el
 * correo de confirmación (misma política que el envío de correo).
 *
 * Las ventas de oficina van a la ruta `<base>/purchase` del sistema (ver
 * lib/office/systems.ts). Si ese sistema aún no tiene ruta de oficina, se usa
 * el webhook de compra en línea: el payload trae `order.origin = 'office'`.
 */
export async function notifyExternalPurchase(input: {
  kind: ExternalHookKind;
  order: OrderLike;
  items: ItemLike[];
  triggerItems: ItemLike[];
}): Promise<ExternalPurchaseResult> {
  const payload = buildPurchasePayload(input);
  const officeEndpoint =
    payload.order.origin === 'office' ? officeUrl(officeSystemFor(input.kind), 'purchase') : null;
  const url = officeEndpoint ?? endpointFor(input.kind);
  const route = officeEndpoint ? 'office' : 'online';

  // Un aviso de compra solo sale para pedidos pagados: activa membresías y
  // licencias, así que la API receptora puede (y debe) exigir 'paid'.
  if (payload.order.status !== 'paid' && payload.order.status !== 'fulfilled') {
    console.error(
      `[hook:${input.kind}] pedido ${payload.order.number} con estado "${payload.order.status}": no se envía.`,
    );
    return { payload, delivery: null, skipped: 'not_paid', route };
  }

  if (!url) {
    console.info(
      `[hook:${input.kind}] (sin ${envVarFor(input.kind)}) se habría enviado ` +
        `pedido ${payload.order.number} · ${payload.customer.email} · ` +
        `${payload.triggeredBy.map((i) => i.slug ?? i.name).join(', ')}`,
    );
    return { payload, delivery: null, skipped: 'not_configured', route };
  }

  const delivery = await postSignedJson(url, payload, {
    'X-Nume-Event': payload.event,
    'X-Nume-Kind': payload.kind,
    'X-Nume-Delivery': payload.deliveryId,
  }, payload.order.origin === 'office');
  if (!delivery.ok) {
    console.error(`[hook:${input.kind}] ${url} falló para ${payload.order.number}: ${delivery.error}`);
  }
  return { payload, delivery, skipped: null, route };
}
