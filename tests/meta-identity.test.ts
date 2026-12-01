import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, describe, it } from 'node:test';
import {
  clickIdFrom,
  fbCookieDomain,
  isFbCookie,
  isSha256,
  newFbp,
  newVisitorId,
  nextFbc,
} from '../lib/analytics/meta-ids';
import { combineUserData } from '../lib/analytics/meta-pixel';
import { accountIdentityCookies } from '../lib/meta-account';
import { buildBrowserMirrorEvent, buildPurchaseEvent, buildUserData, requestContext } from '../lib/meta-capi';
import { mergeIdentity, parseIdentity } from '../lib/meta-hashed-identity';
import {
  clearedIdentityCookies,
  identityCookies,
  identityFrom,
  renewedCookies,
  serializeIdentity,
} from '../lib/meta-identity';
import type { NumeUser } from '../lib/nume-auth';

const h = (v: string) => createHash('sha256').update(v).digest('hex');
const VISITOR = 'a'.repeat(64);
const consent = (s: Record<string, string>) =>
  `tienda_consent=${encodeURIComponent(JSON.stringify({ v: 1, ts: 1, s }))}`;
const GRANTED = consent({ ad_storage: 'granted', ad_user_data: 'granted' });
const request = (cookie: string, headers: Record<string, string> = {}) =>
  new Request('https://tienda.numerologia-cotidiana.com/api/x', {
    headers: { host: 'tienda.numerologia-cotidiana.com', cookie, ...headers },
  });
const saved = (cookies: { name: string; value: string }[], name: string) =>
  cookies.find((c) => c.name === name)?.value;

const laura = identityFrom({ email: 'laura@ejemplo.com', phone: '4491234567', firstName: 'Laura' });

before(() => {
  process.env.NEXT_PUBLIC_META_PIXEL_ID = '1';
});

describe('identificadores propios', () => {
  it('el visitante ya tiene forma de SHA-256 y no se vuelve a cifrar', () => {
    const id = newVisitorId();
    assert.ok(isSha256(id));
    assert.notEqual(id, newVisitorId());
    assert.deepEqual(buildUserData({ externalId: id }).external_id, [id]);
  });

  it('_fbp en el formato de Meta', () => {
    assert.match(newFbp(1700000000000), /^fb\.1\.1700000000000\.\d{10}$/);
    assert.ok(isFbCookie(newFbp()));
  });

  it('_fbc solo cambia con un clic nuevo y respeta mayúsculas', () => {
    const click = 'IwAR0abcdEFGH123';
    assert.equal(nextFbc(null, click, 5), `fb.1.5.${click}`);
    assert.equal(nextFbc(`fb.1.4.${click}`, click, 5), null, 'mismo clic: no se toca');
    assert.equal(nextFbc(`fb.1.4.${click}.Bg`, click, 5), null, 'mismo clic con sufijo de Meta');
    assert.equal(nextFbc('fb.1.4.IwAR0otroClic99', click, 5), `fb.1.5.${click}`);
    assert.equal(nextFbc('fb.1.4.IwAR0otroClic99', null, 5), null);
    assert.equal(nextFbc(null, '<script>', 5), null);
  });

  it('lee el fbclid y usa el dominio raíz solo en el sitio real', () => {
    assert.equal(clickIdFrom('https://x.mx/p?a=1&fbclid=AbC_1#z'), 'AbC_1');
    assert.equal(clickIdFrom('?notfbclid=1'), null);
    assert.equal(fbCookieDomain('tienda.numerologia-cotidiana.com'), '.numerologia-cotidiana.com');
    assert.equal(fbCookieDomain('localhost:3002'), undefined);
    assert.equal(fbCookieDomain('otronumerologia-cotidiana.com'), undefined);
  });
});

describe('recordar al comprador', () => {
  it('solo guarda SHA-256 y nunca la fecha de nacimiento', () => {
    const cookies = identityCookies(request(GRANTED), {
      email: 'Laura@Ejemplo.com ',
      phone: '449 123 4567',
      firstName: 'Laura',
      birthDate: '1985-03-09',
      country: 'mx',
    });
    const identity = cookies.find((c) => c.name === 'nume_mid');
    assert.equal(identity?.httpOnly, true);
    assert.equal(identity?.domain, undefined, 'no viaja a otros subdominios');
    assert.deepEqual(parseIdentity(identity?.value), {
      em: h('laura@ejemplo.com'),
      ph: h('524491234567'),
      fn: h('laura'),
      country: h('mx'),
    });
    assert.doesNotMatch(identity?.value ?? '', /laura|449|1985/i);
    assert.equal(saved(cookies, 'nume_mk'), '1');
  });

  it('sin consentimiento de publicidad o sin correo no guarda nada', () => {
    const input = { email: 'laura@ejemplo.com' };
    assert.deepEqual(identityCookies(request(''), input), []);
    assert.deepEqual(identityCookies(request(consent({ ad_storage: 'denied', ad_user_data: 'granted' })), input), []);
    assert.deepEqual(identityCookies(request(consent({ ad_storage: 'granted', ad_user_data: 'denied' })), input), []);
    assert.deepEqual(identityCookies(request(GRANTED), { firstName: 'Laura' }), []);
  });

  it('completa a la misma persona y reemplaza a otra', () => {
    const cookie = `${GRANTED}; nume_mid=${serializeIdentity(laura)}`;
    const same = identityCookies(request(cookie), { email: 'laura@ejemplo.com', city: 'León' });
    assert.deepEqual(parseIdentity(saved(same, 'nume_mid')), { ...laura, ct: h('leon') });
    const other = identityCookies(request(cookie), { email: 'ana@ejemplo.com' });
    assert.deepEqual(parseIdentity(saved(other, 'nume_mid')), { em: h('ana@ejemplo.com') });
    assert.deepEqual(identityCookies(request(cookie), { email: 'laura@ejemplo.com' }), [], 'sin cambios no reescribe');
  });

  it('descarta una cookie manipulada', () => {
    assert.deepEqual(parseIdentity('em.hola~ph.<x>~zz.' + VISITOR), {});
    assert.deepEqual(parseIdentity(null), {});
  });

  it('cuenta: el equipo no cuenta y sin correo confirmado solo va el correo', () => {
    const user = {
      id: '1',
      email: 'laura@ejemplo.com',
      role: 'reader',
      email_verified: true,
      metadata: { profile: { first_name: 'Laura', phone: '4491234567' } },
    } as unknown as NumeUser;
    const of = (u: NumeUser) => parseIdentity(saved(accountIdentityCookies(request(GRANTED), u), 'nume_mid'));
    assert.deepEqual(of(user), { em: laura.em, ph: laura.ph, fn: laura.fn });
    assert.deepEqual(of({ ...user, email_verified: false }), { em: laura.em });
    assert.deepEqual(accountIdentityCookies(request(GRANTED), { ...user, role: 'admin' }), []);
  });

  it('al salir se borra todo', () => {
    assert.deepEqual(
      clearedIdentityCookies().map((c) => [c.name, c.value, c.maxAge]),
      [['nume_mid', '', 0], ['nume_mk', '', 0], ['nume_vid', '', 0]],
    );
  });

  it('renueva _fbp, _fbc y visitante sin cambiar su valor', () => {
    const cookies = renewedCookies(request(`_fbp=fb.1.1.111; _fbc=roto; nume_vid=${VISITOR}`));
    assert.deepEqual(
      cookies.map((c) => [c.name, c.value, c.domain]),
      [['_fbp', 'fb.1.1.111', '.numerologia-cotidiana.com'], ['nume_vid', VISITOR, undefined]],
    );
  });
});

describe('eventos con identidad', () => {
  const body = {
    event_name: 'AddToCart',
    event_id: 'addtocart-1',
    event_source_url: 'https://tienda.numerologia-cotidiana.com/productos/agenda?fbclid=IwAR0abcdEFGH123',
    custom_data: { currency: 'MXN', value: 890 },
  };
  const opts = { appHost: 'tienda.numerologia-cotidiana.com', now: 1_700_000_000_000 };
  const cookie = `${GRANTED}; nume_vid=${VISITOR}; nume_mid=${serializeIdentity(laura)}`;

  it('visitante anónimo: external_id, país y clic del anuncio', () => {
    const ctx = requestContext(request(`${GRANTED}; nume_vid=${VISITOR}`, { 'x-vercel-ip-country': 'MX' }));
    const data = buildBrowserMirrorEvent(body, ctx, opts)!.user_data;
    assert.deepEqual(data.external_id, [VISITOR]);
    assert.deepEqual(data.country, [h('mx')]);
    assert.equal(data.fbc, 'fb.1.1700000000000.IwAR0abcdEFGH123');
    assert.equal(data.em, undefined);
  });

  it('comprador que vuelve: lleva sus datos aunque el navegador no los mande', () => {
    const data = buildBrowserMirrorEvent({ ...body, user: {} }, requestContext(request(cookie)), opts)!.user_data;
    assert.deepEqual([data.em, data.ph, data.fn], [[laura.em], [laura.ph], [laura.fn]]);
  });

  it('valores ya cifrados no se cifran dos veces', () => {
    const data = buildBrowserMirrorEvent({ ...body, user: laura }, requestContext(request(GRANTED)), opts)!.user_data;
    assert.deepEqual([data.em, data.fn], [[laura.em], [laura.fn]]);
  });

  it('nunca mezcla a dos personas', () => {
    const data = buildBrowserMirrorEvent(
      { ...body, user: { em: 'ana@ejemplo.com' } },
      requestContext(request(cookie)),
      opts,
    )!.user_data;
    assert.deepEqual(data.em, [h('ana@ejemplo.com')]);
    assert.equal(data.ph, undefined);
    assert.deepEqual(mergeIdentity({ ph: h('1') }, laura), { ph: h('1') });
    assert.deepEqual(combineUserData({ em: 'a', ph: '1', external_id: VISITOR }, { em: 'b' }), {
      em: 'b',
      external_id: VISITOR,
    });
    assert.deepEqual(combineUserData({ em: 'a', ph: '1' }, { em: 'a', fn: 'x' }), { em: 'a', ph: '1', fn: 'x' });
  });

  it('sin permiso para usar sus datos no se lee lo recordado', () => {
    const limited = cookie.replace(GRANTED, consent({ ad_storage: 'granted', ad_user_data: 'denied' }));
    assert.deepEqual(requestContext(request(limited)).identity, {});
  });

  it('la compra lleva el mismo external_id que los eventos anteriores', () => {
    const event = buildPurchaseEvent(
      {
        number: 'N-1',
        customerEmail: 'laura@ejemplo.com',
        customerFirstName: 'Laura',
        customerLastName: null,
        customerPhone: null,
        customerBirthDate: null,
        userId: null,
        currency: 'MXN',
        totalAmount: '10',
        shippingAddress: null,
        paidAt: null,
        metadata: { meta: { externalId: VISITOR, adConsent: true } },
      },
      [],
      { appUrl: 'https://tienda.example' },
    );
    assert.deepEqual(event.user_data.external_id, [VISITOR, h('laura@ejemplo.com')]);
  });
});
