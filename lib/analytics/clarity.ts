import Clarity from '@microsoft/clarity';

import type { ConsentSettings, StoredConsent } from './consent';

// Microsoft Clarity: grabaciones de visitas y mapas de calor.
// El id no es secreto: va en el HTML de cualquier sitio que usa Clarity.
// Sitio, tienda y Numerathum comparten este proyecto; la etiqueta "sitio"
// los separa en el panel de Clarity.
export const CLARITY_PROJECT_ID = 'zr4le2tzkf';
export const CLARITY_SITE_TAG = 'tienda';

// Solo producción manda datos. En vistas previas o local se activa a mano en
// un navegador para probar: localStorage.setItem('nume_clarity_prueba', '1')
export const CLARITY_HOSTS = ['tienda.numerologia-cotidiana.com'];
export const CLARITY_TEST_KEY = 'nume_clarity_prueba';

// Zonas con datos de la persona: correo, pedidos, enlaces de descarga o el
// token de un carrito. Si la visita empieza aquí, Clarity no se carga en esa
// pestaña. Los enlaces a estas zonas abren en carga nueva (<a>, no <Link>)
// y el pago vuelve con una redirección, así que siempre se decide de nuevo.
// /regalo/<código>: el código de una tarjeta de regalo es al portador.
const PRIVATE_PREFIXES = ['/admin', '/cuenta', '/checkout/success', '/checkout/cancel', '/carrito/recuperar', '/regalo'];

// Clarity guarda la dirección completa y no deja quitarle parámetros. Solo se
// carga si la dirección trae parámetros conocidos e inofensivos: campañas y
// el que abre el carrito. Así no entran ids de pago, tokens ni correos.
const ALLOWED_PARAMS = /^(utm_[a-z_]+|gclid|gbraid|wbraid|fbclid|msclkid|carrito)$/;

export type ClarityConsent = {
  ad_Storage: 'granted' | 'denied';
  analytics_Storage: 'granted' | 'denied';
};

export type ClarityBlockReason = 'host' | 'private' | 'unknown-params' | 'rejected';

export type ClarityDecision =
  | { load: true; consent: ClarityConsent }
  | { load: false; reason: ClarityBlockReason };

export function isPrivatePath(pathname: string): boolean {
  return PRIVATE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function hasOnlyAllowedParams(search: string): boolean {
  const params = new URLSearchParams(search);
  return Array.from(params.keys()).every((key) => ALLOWED_PARAMS.test(key));
}

// Igual que el aviso de cookies con Google Analytics: sin respuesta, Clarity
// funciona sin cookies; si acepta, con cookies; si rechazó, no se carga.
export function clarityConsentFrom(settings: ConsentSettings | null): ClarityConsent {
  if (!settings) return { ad_Storage: 'denied', analytics_Storage: 'denied' };
  return { ad_Storage: settings.ad_storage, analytics_Storage: settings.analytics_storage };
}

export function decideClarity(input: {
  hostname: string;
  pathname: string;
  search: string;
  // El panel puede vivir en una ruta secreta: se reconoce por su marca.
  adminPanel: boolean;
  consent: StoredConsent | null;
  testMode: boolean;
}): ClarityDecision {
  if (!input.testMode && !CLARITY_HOSTS.includes(input.hostname)) return { load: false, reason: 'host' };
  if (input.adminPanel || isPrivatePath(input.pathname)) return { load: false, reason: 'private' };
  if (!hasOnlyAllowedParams(input.search)) return { load: false, reason: 'unknown-params' };
  if (input.consent?.s.analytics_storage === 'denied') return { load: false, reason: 'rejected' };
  return { load: true, consent: clarityConsentFrom(input.consent?.s ?? null) };
}

let started = false;

// Se decide una sola vez por pestaña, con la dirección con la que llegó la
// visita.
export function startClarityOnce(decision: ClarityDecision) {
  if (started || !decision.load) return;
  started = true;
  try {
    Clarity.init(CLARITY_PROJECT_ID);
    Clarity.consentV2(decision.consent);
    Clarity.setTag('sitio', CLARITY_SITE_TAG);
  } catch {
    // Un bloqueador de anuncios no debe romper la tienda.
  }
}

// El aviso de cookies avisa aquí cuando la persona acepta o rechaza.
export function syncClarityConsent(settings: ConsentSettings) {
  if (!started) return;
  try {
    Clarity.consentV2(clarityConsentFrom(settings));
  } catch {
    // Igual que arriba.
  }
}
