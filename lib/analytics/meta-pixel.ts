// Meta Pixel (anuncios de Facebook/Instagram). No se carga nada de Meta hasta
// que el usuario acepta las cookies de publicidad; mientras tanto, los eventos
// de la página actual esperan en una cola y se envían al aceptar.

import { isAdminPanelPage } from './admin-panel'
import { carriesGiftCode } from './gift-url'
import { normalizePhone } from './meta-country'
import type { AnalyticsEventMap, AnalyticsEventName, EcommerceItem } from './events'
import {
  clickIdFrom,
  FB_COOKIE_MAX_AGE,
  fbCookieDomain,
  IDENTITY_HINT_COOKIE,
  IDENTITY_MAX_AGE,
  isFbCookie,
  isSha256,
  newFbp,
  newVisitorId,
  nextFbc,
  VISITOR_COOKIE
} from './meta-ids'

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void
  queue: unknown[]
  push: Fbq
  loaded: boolean
  version: string
  disablePushState?: boolean
  allowDuplicatePageViews?: boolean
}

declare global {
  interface Window {
    fbq?: Fbq
    _fbq?: Fbq
  }
}

export const META_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID

type AnyEvent = {
  [K in AnalyticsEventName]: { event: K; params: AnalyticsEventMap[K] }
}[AnalyticsEventName]

export type MetaEvent = {
  name: string
  params: Record<string, unknown>
  eventId?: string
}

function commerceParams(params: { currency: string; value: number; items: EcommerceItem[] }) {
  return {
    currency: params.currency,
    value: params.value,
    content_type: 'product',
    content_ids: params.items.map((i) => i.item_id),
    contents: params.items.map((i) => ({
      id: i.item_id,
      quantity: i.quantity ?? 1,
      item_price: i.price
    })),
    num_items: params.items.reduce((n, i) => n + (i.quantity ?? 1), 0)
  }
}

/**
 * Traduce un evento GA4 al evento estándar de Meta equivalente. Los que no
 * tienen equivalente (view_item_list, view_cart, etc.) se quedan solo en GA.
 */
export function toMetaEvent({ event, params }: AnyEvent): MetaEvent | null {
  switch (event) {
    case 'view_item':
      return {
        name: 'ViewContent',
        params: {
          ...commerceParams(params),
          content_name: params.items[0]?.item_name,
          content_category: params.items[0]?.item_category
        }
      }
    case 'add_to_cart':
      return { name: 'AddToCart', params: commerceParams(params) }
    case 'begin_checkout':
      return { name: 'InitiateCheckout', params: commerceParams(params) }
    case 'add_payment_info':
      return { name: 'AddPaymentInfo', params: commerceParams(params) }
    case 'purchase':
      // Mismo eventID que manda el servidor al confirmarse el pago (lib/meta-capi.ts):
      // Meta cuenta la compra una sola vez.
      return {
        name: 'Purchase',
        params: commerceParams(params),
        eventId: `purchase-${params.transaction_id}`
      }
    default:
      return null
  }
}

type QueuedCall = { path: string; args: unknown[] }

/** Datos del comprador para la coincidencia avanzada (el Pixel los cifra antes de enviarlos). */
export type MetaUserDataInput = {
  email?: string | null
  phone?: string | null
  firstName?: string | null
  lastName?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  country?: string | null
  externalId?: string | null
}

let consented = false
let pending: QueuedCall[] = []
let lastPageView = ''
let userData: Record<string, string> = {}
let initializedWith = ''
let identity: 'idle' | 'loading' | 'ready' = 'idle'

/**
 * Clic del anuncio con el que llegó. Vive solo en memoria hasta que acepta
 * publicidad: si acepta páginas después, la URL ya no lo trae. Si hubo una carga
 * completa de por medio, la página anterior de la tienda viene en el referrer.
 */
function landingClickId(): string | null {
  if (typeof window === 'undefined') return null
  const fromStore = document.referrer.startsWith(`${window.location.origin}/`) ? document.referrer : null
  return clickIdFrom(window.location.search) ?? clickIdFrom(fromStore)
}

const landing = { fbclid: landingClickId(), at: Date.now() }

/** Espera máxima por los datos recordados antes de mandar los primeros eventos. */
const IDENTITY_TIMEOUT_MS = 700

/** Eventos que también se mandan al servidor (API de Conversiones). */
const MIRRORED = new Set(['ViewContent', 'AddToCart', 'InitiateCheckout', 'AddPaymentInfo'])

function newEventId(name: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  return `${name.toLowerCase()}-${random}`
}

const clean = (v: string | null | undefined) => (v ?? '').trim().toLowerCase()

/**
 * Formato de coincidencia avanzada del Pixel (en minúsculas, sin espacios; el
 * Pixel aplica el hash). Valores que ya vienen en SHA-256 se pasan tal cual.
 */
export function toPixelUserData(input: MetaUserDataInput): Record<string, string> {
  const given = clean(input.country)
  const country = given === 'mexico' || given === 'méxico' ? 'mx' : given
  const data: Record<string, string> = {
    em: clean(input.email),
    ph: normalizePhone(input.phone, country) ?? '',
    fn: clean(input.firstName),
    ln: clean(input.lastName),
    ct: clean(input.city).replace(/\s+/g, ''),
    st: clean(input.state).replace(/\s+/g, ''),
    zp: clean(input.postalCode).replace(/\s+/g, ''),
    country,
    external_id: clean(input.externalId)
  }
  for (const key of Object.keys(data)) if (!data[key]) delete data[key]
  return data
}

/**
 * Suma datos nuevos a los que ya se tenían. Si el correo cambia, es otra persona
 * (o se corrigió): se descarta lo anterior para no mezclar. El external_id es
 * del visitante y se conserva, salvo que llegue uno nuevo.
 */
export function combineUserData(
  current: Record<string, string>,
  incoming: Record<string, string>
): Record<string, string> {
  const otherPerson = Boolean(incoming.em && current.em && incoming.em !== current.em)
  if (!otherPerson) return { ...current, ...incoming }
  return { ...(current.external_id ? { external_id: current.external_id } : {}), ...incoming }
}

/**
 * Guarda los datos del comprador para la coincidencia avanzada. Si el Pixel ya
 * cargó, se vuelve a inicializar con ellos (así lo indica Meta para actualizar
 * los datos en la misma página).
 */
export function setMetaUserData(input: MetaUserDataInput) {
  const next = combineUserData(userData, toPixelUserData(input))
  if (JSON.stringify(next) === JSON.stringify(userData)) return
  userData = next
  if (consented && META_PIXEL_ID && typeof window !== 'undefined' && window.fbq) {
    initPixel(window.fbq, META_PIXEL_ID)
  }
}

/**
 * Igual que setMetaUserData pero con valores ya cifrados en SHA-256 por el
 * servidor (p. ej. en la página de compra exitosa, donde los datos vienen del
 * pedido y no deben viajar en claro al navegador).
 */
export function setMetaHashedUserData(hashed: Record<string, string>) {
  const next = combineUserData(userData, onlyHashed(hashed))
  if (JSON.stringify(next) === JSON.stringify(userData)) return
  userData = next
  if (consented && META_PIXEL_ID && typeof window !== 'undefined' && window.fbq) {
    initPixel(window.fbq, META_PIXEL_ID)
  }
}

function onlyHashed(values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(values)) if (isSha256(value)) out[key] = value
  return out
}

function readCookie(name: string): string | null {
  const row = document.cookie.split('; ').find((part) => part.startsWith(`${name}=`))
  return row ? decodeURIComponent(row.slice(name.length + 1)) : null
}

function writeCookie(name: string, value: string, maxAge: number, domain?: string) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  const scope = domain ? `; domain=${domain}` : ''
  document.cookie = `${name}=${value}; path=/; max-age=${maxAge}; SameSite=Lax${scope}${secure}`
}

/**
 * Deja listos external_id, _fbp y _fbc antes del primer evento, para que la copia
 * del navegador y la del servidor lleven lo mismo desde el inicio. Solo se llama
 * con consentimiento.
 */
function ensureIds() {
  try {
    const stored = readCookie(VISITOR_COOKIE)
    const visitor = isSha256(stored) ? stored : newVisitorId()
    if (visitor !== stored) writeCookie(VISITOR_COOKIE, visitor, IDENTITY_MAX_AGE)
    userData = { ...userData, external_id: visitor }

    const domain = fbCookieDomain(window.location.hostname)
    if (!isFbCookie(readCookie('_fbp'))) writeCookie('_fbp', newFbp(), FB_COOKIE_MAX_AGE, domain)
    const fbc = nextFbc(readCookie('_fbc'), landing.fbclid, landing.at)
    if (fbc) writeCookie('_fbc', fbc, FB_COOKIE_MAX_AGE, domain)
  } catch {
    // sin identificadores propios el Pixel funciona igual
  }
}

/**
 * ¿Ya se puede mandar? Al visitante anónimo no se le hace esperar; a quien ya dio
 * sus datos, solo lo que tarde la tienda en devolverlos (con tope).
 */
function identityReady(): boolean {
  if (identity === 'ready') return true
  if (identity === 'loading') return false
  ensureIds()
  // Con el correo en la página (checkout, compra) ya no hay nada que esperar.
  if (userData.em || !readCookie(IDENTITY_HINT_COOKIE)) {
    identity = 'ready'
    return true
  }
  identity = 'loading'
  // Lo primero que ocurra: llegan los datos, falla la red o se cumple el tope.
  const done = () => {
    if (identity !== 'loading') return
    identity = 'ready'
    if (consented) flush()
  }
  setTimeout(done, IDENTITY_TIMEOUT_MS)
  void fetch('/api/meta/identity', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { user?: Record<string, unknown> } | null) => {
      // Lo que el comprador ya escribió en esta página manda sobre lo recordado.
      if (data?.user && identity === 'loading' && !userData.em) {
        userData = { ...onlyHashed(data.user), ...userData }
      }
    })
    .catch(() => {})
    .then(done)
  return false
}

/** Rechazó la publicidad: se borra lo que se hubiera guardado con un permiso anterior. */
function forgetIdentity() {
  userData = {}
  identity = 'idle'
  try {
    if (!readCookie(VISITOR_COOKIE) && !readCookie(IDENTITY_HINT_COOKIE)) return
    const domain = fbCookieDomain(window.location.hostname)
    for (const name of ['_fbp', '_fbc']) {
      writeCookie(name, '', 0)
      if (domain) writeCookie(name, '', 0, domain)
    }
    void fetch('/api/meta/identity', { method: 'DELETE', keepalive: true }).catch(() => {})
  } catch {
    // nunca romper la página por métricas
  }
}

function initPixel(fbq: Fbq, pixelId: string) {
  const key = JSON.stringify(userData)
  if (key === initializedWith && fbq.loaded) return
  initializedWith = key
  if (Object.keys(userData).length) fbq('init', pixelId, userData)
  else fbq('init', pixelId)
}

/** Copia del evento a la API de Conversiones de la tienda (mismo eventID). */
function mirrorToServer(args: unknown[]) {
  const [kind, name, params, options] = args as [string, string, Record<string, unknown>?, { eventID?: string }?]
  if (kind !== 'track' || !MIRRORED.has(name) || !options?.eventID) return
  try {
    void fetch('/api/meta/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        event_name: name,
        event_id: options.eventID,
        event_source_url: window.location.href.split('#')[0],
        custom_data: params ?? {},
        user: userData
      })
    }).catch(() => {})
  } catch {
    // nunca romper la página por métricas
  }
}

function loadPixel(pixelId: string): Fbq {
  if (window.fbq) return window.fbq
  // Mismo stub que el snippet oficial: encola las llamadas hasta que carga fbevents.js.
  const fbq = function () {
    // eslint-disable-next-line prefer-rest-params
    if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments as never)
    // eslint-disable-next-line prefer-rest-params
    else fbq.queue.push(arguments)
  } as Fbq
  fbq.push = fbq
  fbq.loaded = true
  fbq.version = '2.0'
  fbq.queue = []
  // Los page views los manda RouteTracker: se apaga el PageView automático por
  // navegación y se permite más de uno por carga (si no, Meta descarta los siguientes).
  fbq.disablePushState = true
  fbq.allowDuplicatePageViews = true
  window.fbq = fbq
  window._fbq = fbq
  initializedWith = ''
  initPixel(fbq, pixelId)

  const script = document.createElement('script')
  script.async = true
  script.src = 'https://connect.facebook.net/en_US/fbevents.js'
  document.head.appendChild(script)
  return fbq
}

function send(args: unknown[]) {
  if (!META_PIXEL_ID || typeof window === 'undefined') return
  // El panel no cuenta como visita a la tienda ni manda sus URLs a Meta.
  if (isAdminPanelPage()) return
  // El pixel manda la dirección tal cual: con un código de regalo en ella no se manda nada.
  if (carriesGiftCode(window.location.pathname, window.location.search)) return
  const path = window.location.pathname
  if (consented && identityReady()) {
    loadPixel(META_PIXEL_ID)(...args)
    mirrorToServer(args)
    return
  }
  // El pixel usa la URL del momento del envío: lo de páginas anteriores ya no sirve.
  pending = pending.filter((call) => call.path === path)
  pending.push({ path, args })
}

export function metaPageView() {
  if (typeof window === 'undefined') return
  // Un mismo page view registrado dos veces (p. ej. efectos dobles de React) cuenta una vez.
  const url = window.location.pathname + window.location.search
  if (url === lastPageView) return
  lastPageView = url
  send(['track', 'PageView'])
}

export function metaTrack<K extends AnalyticsEventName>(event: K, params: AnalyticsEventMap[K]) {
  const mapped = toMetaEvent({ event, params } as AnyEvent)
  if (!mapped) return
  // Cada evento lleva su eventID para que Meta lo deduplique contra la copia
  // del servidor (la nuestra y la de la API hospedada por Meta).
  send(['track', mapped.name, mapped.params, { eventID: mapped.eventId ?? newEventId(mapped.name) }])
}

export function setMetaConsent(granted: boolean) {
  if (!META_PIXEL_ID || typeof window === 'undefined') return
  if (!granted) {
    if (consented) window.fbq?.('consent', 'revoke')
    consented = false
    pending = []
    forgetIdentity()
    return
  }
  if (consented) return
  consented = true
  window.fbq?.('consent', 'grant')
  flush()
}

/** Manda lo que esperaba (consentimiento o datos recordados) de la página actual. */
function flush() {
  // PageView primero, como en el snippet oficial.
  const path = window.location.pathname
  const queued = pending
    .filter((call) => call.path === path)
    .sort((a, b) => Number(b.args[1] === 'PageView') - Number(a.args[1] === 'PageView'))
  pending = []
  for (const call of queued) send(call.args)
}
