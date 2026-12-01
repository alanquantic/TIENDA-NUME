// Identificadores propios para Meta. Archivo sin dependencias: lo usan el
// navegador y el servidor. Nada de esto se crea sin consentimiento de publicidad.

/** Visitante anónimo: 64 hexadecimales al azar. Es el `external_id` de todos sus eventos. */
export const VISITOR_COOKIE = 'nume_vid'
/** Datos del comprador en SHA-256. httpOnly: el navegador no la lee. */
export const IDENTITY_COOKIE = 'nume_mid'
/** Avisa al navegador que existe la anterior, para no preguntar por cada visitante anónimo. */
export const IDENTITY_HINT_COOKIE = 'nume_mk'

const DAY = 24 * 60 * 60
/** Meta recomienda 90 días para _fbc. */
export const FB_COOKIE_MAX_AGE = 90 * DAY
/** Igual que el consentimiento (tienda_consent). */
export const IDENTITY_MAX_AGE = 180 * DAY

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

/** _fbp / _fbc tienen la forma fb.<n>.<timestamp>.<valor>. */
export function isFbCookie(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^fb\.\d\.\d+\.\S+$/.test(value) && value.length < 500
}

/**
 * Con forma de SHA-256 a propósito: ni el Pixel ni el servidor lo vuelven a
 * cifrar, así que los dos mandan exactamente el mismo external_id.
 */
export function newVisitorId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** _fbp en el formato de Meta, para que el primer evento ya lo lleve en las dos copias. */
export function newFbp(now = Date.now()): string {
  const [random] = Array.from(crypto.getRandomValues(new Uint32Array(1)))
  return `fb.1.${now}.${1_000_000_000 + (random % 1_000_000_000)}`
}

/** fbc a partir del fbclid del anuncio: fb.1.<ms>.<fbclid>. Distingue mayúsculas. */
export function fbcFromClickId(fbclid: string | null | undefined, now = Date.now()): string | null {
  const id = fbclid?.trim()
  return id && /^[\w-]{10,400}$/.test(id) ? `fb.1.${now}.${id}` : null
}

/** fbclid de una URL o de un query string. */
export function clickIdFrom(url: string | null | undefined): string | null {
  const match = /[?&]fbclid=([^&#]+)/.exec(url ?? '')
  return match ? match[1] : null
}

/**
 * Valor que debe tomar _fbc, o null si no hay que tocarlo: solo cambia cuando
 * llega un clic nuevo de un anuncio. Nunca se reescribe el del mismo clic.
 */
export function nextFbc(
  current: string | null | undefined,
  fbclid: string | null | undefined,
  now = Date.now(),
): string | null {
  const next = fbcFromClickId(fbclid, now)
  if (!next) return null
  if (!isFbCookie(current)) return next
  // Meta puede agregar un sufijo: fb.1.<ms>.<fbclid>.<sufijo>
  return current.split('.')[3] === next.split('.')[3] ? null : next
}

const ROOT_DOMAIN = 'numerologia-cotidiana.com'

/** El Pixel guarda _fbp/_fbc en el dominio raíz; se usa el mismo para no duplicarlas. */
export function fbCookieDomain(host: string): string | undefined {
  const name = host.split(':')[0].toLowerCase()
  return name === ROOT_DOMAIN || name.endsWith(`.${ROOT_DOMAIN}`) ? `.${ROOT_DOMAIN}` : undefined
}
