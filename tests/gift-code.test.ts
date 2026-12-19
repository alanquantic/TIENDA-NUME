import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GIFT_AGENDA_MAX_PER_ORDER,
  GIFT_AGENDA_SLUG,
  GIFT_CODE_ALPHABET,
  GIFT_CODE_ANALYTICS_LABEL,
  GIFT_CODE_ENTROPY_BITS,
  GIFT_CODE_EXPIRES_AT,
  GIFT_CODE_MESSAGES,
  GIFT_REDEEM_PRODUCT_ID,
  buildGiftCode,
  giftCardLinks,
  giftCodeProblem,
  giftCodeRow,
  giftCoverageMinor,
  giftMaxPerOrder,
  giftShippingMinor,
  giftUnits,
  isGiftCode,
  isGiftRedemption,
  issuedGiftCards,
  type IssuedGiftCard,
} from '../lib/gift-code';
import { generateGiftCode, issueGiftCodes } from '../lib/gift-issue';
import { acceptsCoupons, couponBaseMinor } from '../lib/coupon-base';
import { AGENDA_2027_PRODUCT_ID, LIBRO_PRODUCT_ID } from '../lib/order-limits';
import { isTestOrder } from '../lib/admin/order-kinds';
import { analyticsCouponLabel } from '../lib/trial-discount';
import {
  renderOrderConfirmation,
  renderOrderNotification,
  type OrderEmailData,
} from '../lib/email-templates';
import { buildMetaCatalogItems, type CatalogProduct } from '../lib/meta-catalog';

const GIFT_PRODUCT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SAMPLE = 'TARJETA-BCDFG-HJKLM-23456';

describe('código de la tarjeta de regalo', () => {
  it('tiene prefijo propio, tres grupos de cinco y cabe en discount_codes.code', () => {
    const code = generateGiftCode();
    assert.match(code, /^TARJETA-[B-DF-HJ-NP-TV-XZ2-9]{5}-[B-DF-HJ-NP-TV-XZ2-9]{5}-[B-DF-HJ-NP-TV-XZ2-9]{5}$/);
    assert.ok(code.length <= 40, code);
    assert.equal(isGiftCode(code), true);
  });

  it('usa un alfabeto sin vocales ni caracteres que se confunden', () => {
    assert.equal(new Set(GIFT_CODE_ALPHABET).size, GIFT_CODE_ALPHABET.length);
    for (const forbidden of 'AEIOUY01') {
      assert.equal(GIFT_CODE_ALPHABET.includes(forbidden), false, forbidden);
    }
    assert.match(GIFT_CODE_ALPHABET, /^[A-Z2-9]+$/);
  });

  it('es imposible de adivinar: al menos 60 bits de azar', () => {
    assert.ok(GIFT_CODE_ENTROPY_BITS >= 60, String(GIFT_CODE_ENTROPY_BITS));
  });

  it('toma cada carácter de la fuente de azar', () => {
    let next = 0;
    const code = buildGiftCode((max) => next++ % max);
    assert.equal(code, 'TARJETA-BCDFG-HJKLM-NPQRS');
    assert.equal(buildGiftCode((max) => max - 1), 'TARJETA-99999-99999-99999');
  });

  it('nunca dice "test" ni "prueba", y un canje de $0 no cuenta como pedido de prueba', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const code = generateGiftCode();
      assert.equal(/test|prueba/i.test(code), false, code);
      codes.add(code);
    }
    assert.equal(codes.size, 3000, 'códigos repetidos');
    // El peor caso del alfabeto (solo consonantes de "test"/"prueba") tampoco forma la palabra.
    assert.equal(/test|prueba/i.test('TARJETA-TSTTS-PRBPR-TSTPR'), false);
    assert.equal(
      isTestOrder({
        metadata: {},
        externalPaymentIntentId: 'GRATIS-NUME-ABC123',
        discountCode: SAMPLE,
        totalAmount: '0.00',
      }),
      false,
    );
  });

  it('no se confunde con los cupones que ya existen', () => {
    assert.equal(isGiftCode(SAMPLE), true);
    assert.equal(isGiftCode(` ${SAMPLE.toLowerCase()} `), true);
    for (const code of [
      'REGALONUMERATHUMPAREJAS',
      'PRUEBATEST',
      'BIENVENIDA',
      'ORACULO20-7F3A09BC12DE',
      'TARJETA',
      'TARJETA-BCDFG-HJKLM',
      'TARJETA-BCDFG-HJKLM-23456-789BC',
      'TARJETA-AEIOU-HJKLM-23456',
      'TARJETA-BCDFG-HJKLM-2345O',
      'REGALO-BCDFG-HJKLM-23456',
      '',
    ]) {
      assert.equal(isGiftCode(code), false, code);
    }
    assert.equal(isGiftCode(null), false);
    assert.equal(isGiftCode(undefined), false);
  });

  it('se guarda como código de un solo uso para la agenda, vigente hasta el 31 dic 2027', () => {
    const row = giftCodeRow(SAMPLE);
    assert.equal(row.code, SAMPLE);
    assert.equal(row.maxRedemptions, 1);
    assert.equal(row.isActive, true);
    assert.equal(row.scope, 'product');
    assert.equal(row.productId, AGENDA_2027_PRODUCT_ID);
    assert.equal(GIFT_REDEEM_PRODUCT_ID, AGENDA_2027_PRODUCT_ID);
    // Fin del 31 de diciembre de 2027 en la Ciudad de México (UTC-6).
    assert.equal(GIFT_CODE_EXPIRES_AT.toISOString(), '2028-01-01T06:00:00.000Z');
    assert.equal(row.expiresAt, GIFT_CODE_EXPIRES_AT);
  });
});

describe('validez de un código de regalo', () => {
  const fresh = { isActive: true, expiresAt: GIFT_CODE_EXPIRES_AT, maxRedemptions: 1, timesRedeemed: 0 };
  const now = new Date('2026-12-24T18:00:00-06:00');

  it('acepta un código activo, sin usar y vigente', () => {
    assert.equal(giftCodeProblem(fresh, now), null);
    assert.equal(giftCodeProblem(fresh, new Date('2027-12-31T23:59:00-06:00')), null);
  });

  it('distingue inexistente, desactivado, usado y vencido', () => {
    assert.equal(giftCodeProblem(undefined, now), 'invalid');
    assert.equal(giftCodeProblem(null, now), 'invalid');
    assert.equal(giftCodeProblem({ ...fresh, isActive: false }, now), 'invalid');
    assert.equal(giftCodeProblem({ ...fresh, timesRedeemed: 1 }, now), 'used');
    assert.equal(giftCodeProblem({ ...fresh, maxRedemptions: null, timesRedeemed: 1 }, now), 'used');
    assert.equal(giftCodeProblem(fresh, new Date('2028-01-01T00:00:01-06:00')), 'expired');
    // Usado y además vencido: lo que importa decir es que ya se canjeó.
    assert.equal(
      giftCodeProblem({ ...fresh, timesRedeemed: 1 }, new Date('2028-02-01T00:00:00-06:00')),
      'used',
    );
  });

  it('tiene un mensaje en español para cada caso', () => {
    assert.match(GIFT_CODE_MESSAGES.invalid, /no es válido/);
    assert.match(GIFT_CODE_MESSAGES.used, /ya se canjeó/);
    assert.match(GIFT_CODE_MESSAGES.expired, /venció/);
    assert.match(GIFT_CODE_MESSAGES.needsAgenda, /Agenda Numerológica 2027/);
  });
});

describe('lo que cubre un código de regalo', () => {
  const agenda = (unitAmountMinor: number, variant = 'morada') => ({
    productId: AGENDA_2027_PRODUCT_ID,
    variant,
    unitAmountMinor,
  });

  it('cubre una agenda a su precio vigente, sea de oferta o regular', () => {
    assert.equal(giftCoverageMinor([agenda(77_700)]), 77_700);
    assert.equal(giftCoverageMinor([agenda(99_900)]), 99_900);
  });

  it('con dos agendas cubre solo una', () => {
    // Dos unidades de la misma variante son una sola línea: el monto es el de UNA unidad.
    assert.equal(giftCoverageMinor([agenda(77_700)]), 77_700);
    assert.equal(giftCoverageMinor([agenda(77_700, 'morada'), agenda(77_700, 'amarilla')]), 77_700);
  });

  it('no cubre otros productos ni la propia tarjeta de regalo', () => {
    assert.equal(giftCoverageMinor([{ productId: GIFT_PRODUCT_ID, unitAmountMinor: 95_700 }]), null);
    assert.equal(giftCoverageMinor([{ productId: LIBRO_PRODUCT_ID, unitAmountMinor: 44_900 }]), null);
    assert.equal(giftCoverageMinor([]), null);
    assert.equal(
      giftCoverageMinor([
        { productId: LIBRO_PRODUCT_ID, unitAmountMinor: 44_900 },
        agenda(77_700),
        { productId: GIFT_PRODUCT_ID, unitAmountMinor: 95_700 },
      ]),
      77_700,
    );
  });

  it('deja el envío estándar en $0 y solo cobra la diferencia de una tarifa más cara', () => {
    assert.equal(giftShippingMinor(18_000, [18_000]), 0);
    assert.equal(giftShippingMinor(18_000, [18_000, 35_000]), 0);
    assert.equal(giftShippingMinor(35_000, [18_000, 35_000]), 17_000);
    assert.equal(giftShippingMinor(0, [0, 18_000]), 0);
    assert.equal(giftShippingMinor(18_000, []), 0);
  });

  it('reconoce el canje sin cobro', () => {
    assert.equal(isGiftRedemption({ discountCode: SAMPLE, totalAmount: '0.00' }), true);
    assert.equal(isGiftRedemption({ discountCode: SAMPLE, totalAmount: '777.00' }), false);
    assert.equal(isGiftRedemption({ discountCode: 'CUPON100', totalAmount: '0.00' }), false);
    assert.equal(isGiftRedemption({ discountCode: null, totalAmount: '0.00' }), false);
  });
});

describe('la tarjeta de regalo como producto', () => {
  const line = (productId: string, slug: string, totalMinor: number) => ({ productId, slug, totalMinor });
  const gift = line(GIFT_PRODUCT_ID, GIFT_AGENDA_SLUG, 95_700);
  const agenda = line(AGENDA_2027_PRODUCT_ID, 'agenda-numerologica-2027', 77_700);
  const report = line('rep-1', 'quien-soy', 29_900);

  it('no admite cupones', () => {
    assert.equal(acceptsCoupons(gift), false);
    assert.equal(acceptsCoupons(agenda), true);
    assert.equal(acceptsCoupons(line(LIBRO_PRODUCT_ID, 'libro-numerologia-cotidiana', 44_900)), false);
    // Cupón de carrito: la tarjeta queda fuera de la base.
    assert.equal(couponBaseMinor([gift], { scope: 'cart', productId: null }), 0);
    assert.equal(couponBaseMinor([gift, report], { scope: 'cart', productId: null }), 29_900);
    // Ni siquiera un cupón creado para ese producto.
    assert.equal(couponBaseMinor([gift], { scope: 'product', productId: GIFT_PRODUCT_ID }), 0);
    assert.equal(couponBaseMinor([gift, agenda], { scope: 'product', productId: AGENDA_2027_PRODUCT_ID }), 77_700);
  });

  it('tiene un tope de 5 por pedido aunque el admin diga otra cosa', () => {
    assert.equal(GIFT_AGENDA_MAX_PER_ORDER, 5);
    assert.equal(giftMaxPerOrder(GIFT_AGENDA_SLUG, null), 5);
    assert.equal(giftMaxPerOrder(GIFT_AGENDA_SLUG, 20), 5);
    assert.equal(giftMaxPerOrder(GIFT_AGENDA_SLUG, 3), 3);
    assert.equal(giftMaxPerOrder('quien-soy', null), null);
    assert.equal(giftMaxPerOrder('agenda-numerologica-2027', 2), 2);
  });

  it('cuenta las tarjetas de un pedido por unidad', () => {
    const ids = new Set([GIFT_PRODUCT_ID]);
    assert.equal(giftUnits([{ productId: GIFT_PRODUCT_ID, quantity: 3 }], ids), 3);
    assert.equal(
      giftUnits(
        [
          { productId: GIFT_PRODUCT_ID, quantity: 2 },
          { productId: AGENDA_2027_PRODUCT_ID, quantity: 1 },
          { productId: null, quantity: 4 },
        ],
        ids,
      ),
      2,
    );
    assert.equal(giftUnits([{ productId: AGENDA_2027_PRODUCT_ID, quantity: 2 }], ids), 0);
  });

  it('no sale en el catálogo de Meta', () => {
    const variant = {
      id: 'var-1', name: 'Default', sku: null, priceAmount: '1179.00', salePriceAmount: null,
      saleStartsAt: null, saleEndsAt: null, stock: 0, trackInventory: false, attributes: {}, isDefault: true,
    };
    const base: CatalogProduct = {
      id: 'prod-1', slug: 'quien-soy', name: 'Reporte', description: 'Texto', shortDescription: null,
      type: 'digital', currency: 'MXN', images: ['https://cdn.example.com/a.png'], metadata: {},
      categoryName: null, categorySlug: null, variants: [variant],
    };
    const items = buildMetaCatalogItems(
      [base, { ...base, id: GIFT_PRODUCT_ID, slug: GIFT_AGENDA_SLUG, variants: [{ ...variant, id: 'var-gift' }] }],
      { appUrl: 'https://tienda.numerologia-cotidiana.com' },
    );
    assert.deepEqual(items.map((item) => item.id), ['var-1']);
  });
});

// Transacción falsa: registra lo que se inserta en discount_codes.
function fakeTx(giftProductIds: string[], collisions = 0) {
  const inserted: ReturnType<typeof giftCodeRow>[] = [];
  let pendingCollisions = collisions;
  const tx = {
    select: () => ({
      from: () => ({ where: async () => giftProductIds.map((id) => ({ id })) }),
    }),
    insert: () => ({
      values: (row: ReturnType<typeof giftCodeRow>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (pendingCollisions > 0) {
              pendingCollisions -= 1;
              return [];
            }
            inserted.push(row);
            return [{ code: row.code }];
          },
        }),
      }),
    }),
  };
  return { inserted, tx: tx as unknown as Parameters<typeof issueGiftCodes>[0] };
}

describe('emisión de códigos al pagarse el pedido', () => {
  const items = [
    { productId: GIFT_PRODUCT_ID, quantity: 3 },
    { productId: AGENDA_2027_PRODUCT_ID, quantity: 1 },
  ];

  it('emite un código distinto por cada tarjeta comprada', async () => {
    const { tx, inserted } = fakeTx([GIFT_PRODUCT_ID]);
    const issued = await issueGiftCodes(tx, items);
    assert.equal(issued.length, 3);
    assert.equal(new Set(issued.map((card) => card.code)).size, 3);
    assert.deepEqual(inserted.map((row) => row.code), issued.map((card) => card.code));
    for (const row of inserted) {
      assert.equal(isGiftCode(row.code), true);
      assert.equal(row.maxRedemptions, 1);
      assert.equal(row.productId, AGENDA_2027_PRODUCT_ID);
    }
  });

  it('no emite nada si el pedido no trae la tarjeta de regalo', async () => {
    const { tx, inserted } = fakeTx([]);
    assert.deepEqual(await issueGiftCodes(tx, [{ productId: AGENDA_2027_PRODUCT_ID, quantity: 2 }]), []);
    assert.deepEqual(await issueGiftCodes(tx, [{ productId: null, quantity: 1 }]), []);
    assert.equal(inserted.length, 0);
  });

  it('es idempotente: si el pedido ya tiene sus códigos, no genera más', async () => {
    const first = fakeTx([GIFT_PRODUCT_ID]);
    const issued = await issueGiftCodes(first.tx, items);
    const second = fakeTx([GIFT_PRODUCT_ID]);
    const again = await issueGiftCodes(second.tx, items, issued);
    assert.deepEqual(again, issued);
    assert.equal(second.inserted.length, 0);
  });

  it('completa solo los que falten', async () => {
    const existing: IssuedGiftCard[] = [{ code: SAMPLE, issuedAt: '2026-12-20T00:00:00.000Z' }];
    const { tx, inserted } = fakeTx([GIFT_PRODUCT_ID]);
    const issued = await issueGiftCodes(tx, items, existing);
    assert.equal(issued.length, 3);
    assert.equal(issued[0].code, SAMPLE);
    assert.equal(inserted.length, 2);
  });

  it('si un código ya existiera, genera otro', async () => {
    const { tx, inserted } = fakeTx([GIFT_PRODUCT_ID], 2);
    const issued = await issueGiftCodes(tx, [{ productId: GIFT_PRODUCT_ID, quantity: 1 }]);
    assert.equal(issued.length, 1);
    assert.equal(inserted.length, 1);
  });

  it('falla (y revierte el pago) antes que entregar menos códigos de los comprados', async () => {
    const { tx } = fakeTx([GIFT_PRODUCT_ID], 50);
    await assert.rejects(issueGiftCodes(tx, [{ productId: GIFT_PRODUCT_ID, quantity: 1 }]), /códigos/);
  });

  it('lee los códigos guardados en el pedido e ignora lo que no lo sea', () => {
    const cards = [{ code: SAMPLE, issuedAt: '2026-12-20T00:00:00.000Z' }];
    assert.deepEqual(issuedGiftCards({ giftCards: cards, mondayAgenda2027: { status: 'pending' } }), cards);
    assert.deepEqual(issuedGiftCards({ giftCards: [{ code: 'CUPON10' }, null, 'x', ...cards] }), cards);
    assert.deepEqual(issuedGiftCards({}), []);
    assert.deepEqual(issuedGiftCards(null), []);
    assert.deepEqual(issuedGiftCards({ giftCards: 'no' }), []);
  });
});

describe('avisos de la tarjeta de regalo', () => {
  const links = giftCardLinks(SAMPLE.toLowerCase(), 'https://tienda.numerologia-cotidiana.com/');
  const order: OrderEmailData = {
    number: 'NUME-REGALO1',
    customerName: 'Ana García',
    customerEmail: 'ana@ejemplo.com',
    customerPhone: null,
    currency: 'MXN',
    items: [
      { name: 'Tarjeta de regalo · Agenda Numerológica 2027', variantName: null, quantity: 1, totalAmount: '957.00', type: 'digital' },
    ],
    subtotalAmount: '957.00',
    discountAmount: '0.00',
    discountCode: null,
    shippingAmount: '0.00',
    taxAmount: '0.00',
    totalAmount: '957.00',
    requiresShipping: false,
    shippingMethod: null,
    shippingAddress: null,
    downloads: [],
    giftCards: [links],
  };

  it('arma el enlace de canje y el de la postal', () => {
    assert.deepEqual(links, {
      code: SAMPLE,
      redeemUrl: `https://tienda.numerologia-cotidiana.com/regalo/${SAMPLE}`,
      postcardUrl: `https://www.numerologia-cotidiana.com/postal-de-navidad/#regalo=${SAMPLE}`,
    });
  });

  it('el correo de quien compra trae el código y sus dos enlaces', () => {
    const { html } = renderOrderConfirmation(order);
    assert.ok(html.includes(SAMPLE));
    assert.ok(html.includes(`href="${links.redeemUrl}"`));
    assert.ok(html.includes(`href="${links.postcardUrl}"`));
    assert.match(html, /Tu tarjeta de regalo/);
    assert.match(html, /31 de diciembre de 2027/);
    const two = renderOrderConfirmation({
      ...order,
      giftCards: [links, giftCardLinks('TARJETA-ZZZZZ-XXXXX-WWWWW', 'https://tienda.numerologia-cotidiana.com')],
    }).html;
    assert.match(two, /Tus tarjetas de regalo/);
    assert.ok(two.includes('TARJETA-ZZZZZ-XXXXX-WWWWW'));
  });

  it('un pedido sin tarjetas no menciona regalos', () => {
    const { html } = renderOrderConfirmation({ ...order, giftCards: [] });
    assert.equal(/tarjeta de regalo<\/td>|Código de regalo/i.test(html), false);
    assert.equal(html.includes('/regalo/'), false);
  });

  it('el aviso al equipo dice cuántas tarjetas se emitieron, sin los códigos', () => {
    const { html } = renderOrderNotification({
      ...order,
      adminUrl: 'https://tienda.test/admin/pedidos/123',
      provider: 'mercadopago',
      isTest: false,
      requiresInvoice: false,
    });
    assert.match(html, /1 tarjeta de regalo emitida/);
    assert.equal(html.includes(SAMPLE), false);
    assert.equal(html.includes('/regalo/'), false);
  });

  const redemption: OrderEmailData = {
    ...order,
    giftCards: [],
    items: [{ name: 'Agenda Numerológica 2027', variantName: 'Morada', quantity: 1, totalAmount: '777.00', type: 'physical' }],
    subtotalAmount: '777.00',
    discountAmount: '777.00',
    discountCode: SAMPLE,
    totalAmount: '0.00',
    requiresShipping: true,
    shippingMethod: 'Envío estándar (México)',
  };

  it('a quien canjea no se le dice que pagó', () => {
    const { html } = renderOrderConfirmation(redemption);
    assert.match(html, /Canjeaste tu tarjeta de regalo/);
    assert.match(html, /Tu regalo va en camino/);
    assert.equal(html.includes('Recibimos tu pago'), false);
    assert.match(html, /Tarjeta de regalo \(TARJETA-BCDFG-HJKLM-23456\)/);
    // Una compra normal conserva su texto.
    assert.match(renderOrderConfirmation(order).html, /Recibimos tu pago correctamente/);
  });

  const DEC = new Date('2026-12-20T12:00:00-06:00');
  const JAN = new Date('2027-01-10T12:00:00-06:00');

  it('el correo de compra pone el regalo primero, con asunto y foto propios', () => {
    const { subject, html } = renderOrderConfirmation(order, DEC);
    assert.equal(subject, '🎁 Tu tarjeta de regalo está lista — pedido NUME-REGALO1');
    assert.match(html, /¡Tu regalo está listo!/);
    assert.ok(html.indexOf(SAMPLE) < html.indexOf('>Cliente<'), 'el código va antes del resumen');
    assert.match(html, /\/images\/correos\/navidad-2027-agendas\.jpg/);
    assert.match(html, /Así se entrega/);
    assert.match(renderOrderConfirmation(order, JAN).html, /\/images\/correos\/agenda-2027\.jpg/);
    const two = renderOrderConfirmation({ ...order, giftCards: [links, links] }, DEC);
    assert.equal(two.subject, '🎁 Tus tarjetas de regalo están listas — pedido NUME-REGALO1');
  });

  it('el correo de canje dice que el envío va incluido y, en temporada, invita a la postal', () => {
    const december = renderOrderConfirmation({ ...redemption, shippingAmount: '0.00' }, DEC);
    assert.equal(december.subject, '🎁 Tu regalo va en camino — pedido NUME-REGALO1');
    assert.match(december.html, /Incluido en tu regalo/);
    assert.match(december.html, /\/images\/correos\/navidad-2027-agendas\.jpg/);
    assert.match(december.html, /utm_medium=email/);
    const january = renderOrderConfirmation({ ...redemption, shippingAmount: '0.00' }, JAN).html;
    assert.match(january, /\/images\/correos\/agenda-2027\.jpg/);
    assert.equal(january.includes('postal-de-navidad'), false);
  });

  it('un pedido normal no cambia de asunto ni trae fotos de regalo', () => {
    const plain = renderOrderConfirmation({ ...order, giftCards: [], items: [{ ...order.items[0], name: 'Reporte' }] }, DEC);
    assert.equal(plain.subject, 'Confirmación de tu pedido NUME-REGALO1');
    assert.equal(plain.html.includes('/images/correos/'), false);
    assert.equal(plain.html.includes('Incluido en tu regalo'), false);
  });

  it('el correo se ajusta al ancho del teléfono (hasta 600 px)', () => {
    const { html } = renderOrderConfirmation(order, DEC);
    assert.match(html, /width:100%;max-width:600px;/);
    assert.equal(html.includes('width:600px;max-width:100%'), false);
  });

  it('el canje se anuncia al equipo como canje, no como venta nueva', () => {
    const { html } = renderOrderNotification({
      ...redemption,
      adminUrl: 'https://tienda.test/admin/pedidos/456',
      provider: 'manual',
      isTest: false,
      requiresInvoice: false,
    });
    assert.match(html, /Canje de tarjeta de regalo/);
    assert.match(html, /Requiere envío/);
    assert.equal(html.includes('[PRUEBA]'), false);
  });

  it('a la analítica no llega el código', () => {
    assert.equal(analyticsCouponLabel(SAMPLE), GIFT_CODE_ANALYTICS_LABEL);
    assert.equal(analyticsCouponLabel('NAVIDAD10'), 'NAVIDAD10');
  });
});
