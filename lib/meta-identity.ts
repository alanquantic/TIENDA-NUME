// Identidad de primera parte para Meta (lado servidor, sin red ni BD).
//
// Cuando el visitante da sus datos (checkout, carrito o inicio de sesión) y
// aceptó publicidad, se guardan SOLO sus SHA-256 en una cookie httpOnly de la
// tienda. Así sus siguientes eventos (ViewContent, AddToCart…) llegan a Meta con
// los mismos datos que su compra, aunque recargue la página o vuelva otro día.

import {
  FB_COOKIE_MAX_AGE,
  fbCookieDomain,
  IDENTITY_COOKIE,
  IDENTITY_HINT_COOKIE,
  IDENTITY_MAX_AGE,
  isFbCookie,
  isSha256,
  VISITOR_COOKIE,
} from './analytics/meta-ids';
import { buildUserData, hasAdUserDataConsent, readCookie, type MetaUserInput } from './meta-capi';
import {
  IDENTITY_KEYS,
  mergeIdentity,
  parseIdentity,
  type HashedIdentity,
} from './meta-hashed-identity';

type Cookie = {
  name: string;
  value: string;
  httpOnly: boolean;
  sameSite: 'lax';
  secure: boolean;
  path: '/';
  maxAge: number;
  domain?: string;
};

function cookie(name: string, value: string, maxAge: number, httpOnly: boolean, domain?: string): Cookie {
  return {
    name,
    value,
    httpOnly,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
    ...(domain ? { domain } : {}),
  };
}

/** Solo los campos que se recuerdan; la fecha de nacimiento no se guarda. */
export function identityFrom(input: MetaUserInput): HashedIdentity {
  const data = buildUserData(input);
  const out: HashedIdentity = {};
  for (const key of IDENTITY_KEYS) {
    const value = data[key]?.[0];
    if (value) out[key] = value;
  }
  return out;
}

export function serializeIdentity(identity: HashedIdentity): string {
  return IDENTITY_KEYS.filter((key) => identity[key])
    .map((key) => `${key}.${identity[key]}`)
    .join('~');
}

/**
 * Cookies para recordar al comprador. Vacío si no aceptó publicidad, si no hay
 * correo o si ya estaba guardado igual.
 */
export function identityCookies(req: Request, input: MetaUserInput): Cookie[] {
  if (!process.env.NEXT_PUBLIC_META_PIXEL_ID) return [];
  const cookies = req.headers.get('cookie');
  if (!hasAdUserDataConsent(cookies)) return [];
  const known = identityFrom(input);
  if (!known.em) return [];
  const value = serializeIdentity(mergeIdentity(known, parseIdentity(readCookie(cookies, IDENTITY_COOKIE))));
  if (value === readCookie(cookies, IDENTITY_COOKIE)) return [];
  return [
    cookie(IDENTITY_COOKIE, value, IDENTITY_MAX_AGE, true),
    cookie(IDENTITY_HINT_COOKIE, '1', IDENTITY_MAX_AGE, false),
  ];
}

/**
 * Renueva desde el servidor las cookies que el navegador creó. Safari borra en
 * 7 días (o menos) las que nacen en JavaScript; las del servidor duran completas.
 * Nunca cambia su valor.
 */
export function renewedCookies(req: Request): Cookie[] {
  const cookies = req.headers.get('cookie');
  const domain = fbCookieDomain(req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '');
  const out: Cookie[] = [];
  for (const name of ['_fbp', '_fbc']) {
    const value = readCookie(cookies, name);
    if (isFbCookie(value)) out.push(cookie(name, value, FB_COOKIE_MAX_AGE, false, domain));
  }
  const visitor = readCookie(cookies, VISITOR_COOKIE);
  if (isSha256(visitor)) out.push(cookie(VISITOR_COOKIE, visitor, IDENTITY_MAX_AGE, false));
  return out;
}

/** Al cerrar sesión o rechazar publicidad: la siguiente persona empieza de cero. */
export function clearedIdentityCookies(): Cookie[] {
  return [
    cookie(IDENTITY_COOKIE, '', 0, true),
    cookie(IDENTITY_HINT_COOKIE, '', 0, false),
    cookie(VISITOR_COOKIE, '', 0, false),
  ];
}
