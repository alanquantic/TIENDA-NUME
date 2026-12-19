import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { GIFT_PATH_MASK, carriesGiftCode, maskGiftPath } from '../lib/analytics/gift-url';
import { sanitizeUrl } from '../lib/analytics/gtag';
import { generateGiftCode } from '../lib/gift-issue';
import { giftCardLinks } from '../lib/gift-code';
import nextConfig from '../next.config.mjs';

const CODE = generateGiftCode();
const links = giftCardLinks(CODE, 'https://tienda.numerologia-cotidiana.com');

describe('el código de regalo no llega a la medición', () => {
  it('la página de canje se informa a GA sin el código', () => {
    const path = new URL(links.redeemUrl).pathname;
    assert.equal(maskGiftPath(path), GIFT_PATH_MASK);
    assert.equal(sanitizeUrl(path), '/regalo/codigo');
    assert.equal(sanitizeUrl(links.redeemUrl), 'https://tienda.numerologia-cotidiana.com/regalo/codigo');
    assert.equal(sanitizeUrl(`${path}?utm_source=postal-navidad`), '/regalo/codigo?utm_source=postal-navidad');
    assert.ok(!sanitizeUrl(links.redeemUrl).includes(CODE));
  });

  it('el checkout del canje se informa a GA sin el código', () => {
    const url = `/checkout?regalo=${CODE}&utm_source=postal-navidad`;
    assert.equal(sanitizeUrl(url), '/checkout?utm_source=postal-navidad');
  });

  it('las demás direcciones quedan igual', () => {
    for (const path of ['/', '/productos/agenda-numerologica-2027', '/regalo', '/regalos-de-navidad', '/checkout']) {
      assert.equal(maskGiftPath(path), path, path);
      assert.equal(carriesGiftCode(path), false, path);
    }
  });

  it('Meta no recibe nada mientras la dirección trae un código', () => {
    assert.equal(carriesGiftCode(`/regalo/${CODE}`), true);
    assert.equal(carriesGiftCode('/checkout', `?regalo=${CODE}`), true);
    assert.equal(carriesGiftCode('/checkout', '?utm_source=fb'), false);
    assert.equal(carriesGiftCode('/checkout/success'), false);
    // El envío al pixel pasa por un solo punto, y ahí está el candado.
    const pixel = readFileSync('lib/analytics/meta-pixel.ts', 'utf8');
    assert.match(pixel, /if \(carriesGiftCode\(window\.location\.pathname, window\.location\.search\)\) return/);
  });

  it('el primer aviso a GA, que corre antes que React, usa la misma máscara', () => {
    const snippet = readFileSync('components/analytics/google-analytics.tsx', 'utf8');
    assert.match(snippet, /u\.pathname = '\$\{GIFT_PATH_MASK\}'/);
  });

  it('desde las páginas con código no se manda la página de origen', async () => {
    const rules = await nextConfig.headers!();
    const policy = (rule: (typeof rules)[number]) =>
      rule.headers.find((header) => header.key === 'Referrer-Policy')?.value;
    const general = rules.findIndex((rule) => rule.source === '/:path*');
    const redeem = rules.findIndex((rule) => rule.source === '/regalo/:path*');
    const checkout = rules.findIndex((rule) => rule.source === '/checkout');
    assert.equal(policy(rules[general]), 'strict-origin-when-cross-origin');
    assert.equal(policy(rules[redeem]), 'no-referrer');
    assert.equal(policy(rules[checkout]), 'no-referrer');
    assert.deepEqual(rules[checkout].has, [{ type: 'query', key: 'regalo' }]);
    // Con la misma cabecera gana la última regla: las del regalo van después.
    assert.ok(general >= 0 && redeem > general && checkout > general);
    // La propia página de canje lo repite en su HTML.
    const page = readFileSync('app/regalo/[codigo]/page.tsx', 'utf8');
    assert.match(page, /referrer: 'no-referrer'/);
  });

  it('en la página de gracias ningún enlace apunta a una dirección con el código', () => {
    const codes = readFileSync('components/gift-card-codes.tsx', 'utf8');
    assert.doesNotMatch(codes, /href=\{card\.(postcardUrl|redeemUrl)\}/);
    assert.match(codes, /window\.open\(card\.postcardUrl, '_blank', 'noopener'\)/);
  });
});
