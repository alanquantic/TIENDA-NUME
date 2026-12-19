import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GIFT_BALANCE_AMOUNTS_MINOR,
  GIFT_BALANCE_ANALYTICS_LABEL,
  GIFT_BALANCE_BONUS_PCT,
  GIFT_BALANCE_BONUS_UNTIL,
  GIFT_BALANCE_MAX_PER_ORDER,
  GIFT_BALANCE_MESSAGES,
  GIFT_BALANCE_REMAINDER_MIN_DAYS,
  GIFT_BALANCE_SLUG,
  GIFT_BALANCE_VALID_MONTHS,
  acceptsGiftBalance,
  buildGiftBalanceCode,
  giftBalanceBonusActive,
  giftBalanceBonusAt,
  giftBalanceCard,
  giftBalanceCodeRow,
  giftBalanceCoverageMinor,
  giftBalanceExpiresAt,
  giftBalanceForPaidMinor,
  giftBalanceOfRow,
  giftBalanceRemainderExpiresAt,
  giftBalanceRemainderMinor,
  giftBalanceRemainderOf,
  giftCardsMaxPerOrder,
  isGiftBalanceCode,
  isGiftBalanceRedemption,
  issuedGiftBalances,
  type IssuedGiftBalance,
} from '../lib/gift-balance';
import {
  generateGiftBalanceCode,
  issueGiftBalanceRemainder,
  issueGiftBalances,
} from '../lib/gift-balance-issue';
import {
  GIFT_AGENDA_MAX_PER_ORDER,
  GIFT_AGENDA_SLUG,
  GIFT_CODE_ALPHABET,
  GiftCodeAlreadyRedeemedError,
  giftCodeProblem,
  isGiftCode,
} from '../lib/gift-code';
import { AGENDA_2027_PRODUCT_ID, LIBRO_PRODUCT_ID } from '../lib/order-limits';
import { AGENDAS_2_BUNDLE_ID, AGENDA_LIBRO_BUNDLE_ID } from '../lib/agenda-bundles';
import { acceptsCoupons } from '../lib/coupon-base';
import { analyticsCouponLabel } from '../lib/trial-discount';
import { externalDiscountCode } from '../lib/external-purchase';
import { isTestOrder } from '../lib/admin/order-kinds';
import { buildMetaCatalogItems, type CatalogProduct } from '../lib/meta-catalog';
import {
  renderOrderConfirmation,
  renderOrderNotification,
  type OrderEmailData,
} from '../lib/email-templates';

// Códigos de ejemplo: no existen en ninguna base.
const SAMPLE = 'SALDO-BCDFG-HJKLM-23456';
const SAMPLE_2 = 'SALDO-NPQRS-TVWXZ-34567';
const BALANCE_PRODUCT_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const BEFORE_END = new Date('2026-12-20T12:00:00-06:00');
const AFTER_END = new Date('2027-01-07T00:00:00-06:00');

/** Línea de carrito con lo mínimo que usa el saldo. */
function line(slug: string, totalMinor: number, productId = `id-${slug}`) {
  return { productId, slug, totalMinor };
}

describe('código de saldo', () => {
  it('tiene el formato SALDO-XXXXX-XXXXX-XXXXX con el alfabeto sin ambiguos', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateGiftBalanceCode();
      assert.match(code, /^SALDO-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/);
      assert.equal(isGiftBalanceCode(code), true, code);
      for (const ch of code.slice('SALDO-'.length).replaceAll('-', '')) {
        assert.ok(GIFT_CODE_ALPHABET.includes(ch), ch);
      }
      // Sin vocales: nunca se marca como pedido de prueba ("test", "prueba").
      assert.equal(/test|prueba/i.test(code), false, code);
    }
  });

  it('72 bits de azar: 15 caracteres de un alfabeto de 28', () => {
    assert.ok(15 * Math.log2(GIFT_CODE_ALPHABET.length) >= 72);
  });

  it('se arma de una fuente de azar inyectada', () => {
    assert.equal(buildGiftBalanceCode(() => 0), 'SALDO-BBBBB-BBBBB-BBBBB');
  });

  it('no se confunde con el código de la tarjeta de la agenda', () => {
    assert.equal(isGiftBalanceCode('TARJETA-BCDFG-HJKLM-23456'), false);
    assert.equal(isGiftCode(SAMPLE), false);
    assert.equal(isGiftBalanceCode(SAMPLE.toLowerCase()), true);
    assert.equal(isGiftBalanceCode('SALDO-BCDFG-HJKLM'), false);
    assert.equal(isGiftBalanceCode('SALDO-BCDFA-HJKLM-23456'), false); // A no está en el alfabeto
    assert.equal(isGiftBalanceCode(null), false);
  });

  it('se guarda como descuento fijo de un solo uso con vencimiento', () => {
    const expires = new Date('2027-12-20T18:00:00.000Z');
    const row = giftBalanceCodeRow(SAMPLE, 28_750, expires);
    assert.deepEqual(row, {
      code: SAMPLE,
      type: 'fixed',
      value: '287.50',
      scope: 'cart',
      productId: null,
      maxRedemptions: 1,
      maxRedemptionsPerEmail: null,
      isActive: true,
      expiresAt: expires,
    });
    assert.equal(giftBalanceOfRow({ value: '287.50' }), 28_750);
  });
});

describe('saldo y bonificación', () => {
  it('bonifica 15 % sobre cada monto a la venta', () => {
    assert.equal(GIFT_BALANCE_BONUS_PCT, 15);
    assert.deepEqual(
      GIFT_BALANCE_AMOUNTS_MINOR.map((paid) => giftBalanceForPaidMinor(paid, BEFORE_END)),
      [28_750, 57_500, 115_000, 575_000, 1_150_000],
    );
  });

  it('redondea en centavos enteros ($250 → $287.50, sin errores de coma flotante)', () => {
    assert.equal(giftBalanceForPaidMinor(25_000, BEFORE_END), 28_750);
    assert.equal(giftBalanceForPaidMinor(1, BEFORE_END), 1); // 1.15 → 1
    assert.equal(giftBalanceForPaidMinor(10, BEFORE_END), 12); // 11.5 → 12
  });

  it('después de la fecha de fin, el saldo es lo pagado', () => {
    assert.equal(GIFT_BALANCE_BONUS_UNTIL, '2027-01-07T00:00:00-06:00');
    assert.equal(giftBalanceBonusActive(new Date(AFTER_END.getTime() - 1)), true);
    assert.equal(giftBalanceBonusActive(AFTER_END), false);
    assert.equal(giftBalanceForPaidMinor(100_000, AFTER_END), 100_000);
  });

  it('un monto en cero no genera saldo', () => {
    assert.equal(giftBalanceForPaidMinor(0, BEFORE_END), 0);
    assert.equal(giftBalanceForPaidMinor(-500, BEFORE_END), 0);
  });

  it('vence 12 meses después del pago', () => {
    assert.equal(GIFT_BALANCE_VALID_MONTHS, 12);
    assert.equal(
      giftBalanceExpiresAt(new Date('2026-12-20T18:00:00.000Z')).toISOString(),
      '2027-12-20T18:00:00.000Z',
    );
  });
});

describe('qué paga el saldo', () => {
  it('no paga la Agenda 2027 (física ni digital), los paquetes, el libro ni las tarjetas de regalo', () => {
    const excluded = [
      line('cualquier-slug', 1, AGENDA_2027_PRODUCT_ID),
      line('agenda-numerologica-2027', 1),
      line('agenda-numerologica-2027-digital-pdf', 1),
      line('otro-slug', 1, AGENDAS_2_BUNDLE_ID),
      line('otro-slug-2', 1, AGENDA_LIBRO_BUNDLE_ID),
      line('paquete-2-agendas-2027', 1),
      line('paquete-nuevo-de-navidad', 1),
      line('libro-numerologia-cotidiana', 1),
      line('otro-libro', 1, LIBRO_PRODUCT_ID),
      line(GIFT_AGENDA_SLUG, 1),
      line(GIFT_BALANCE_SLUG, 1),
    ];
    for (const item of excluded) assert.equal(acceptsGiftBalance(item), false, JSON.stringify(item));
  });

  it('paga cursos, reportes, Numerathum, membresías, licencias y la agenda 2026', () => {
    const eligible = [
      'quien-soy',
      'reporte-numerologia-de-pareja',
      'numerathum-oraculo-365',
      'membresia-360',
      'licencia-software-arithmax-1-ano',
      'combo-niveles-1-2-3-y-4-pregrabados',
      'certificacion-completa-numerologia',
      'agenda-numerologica-2026-fisica',
    ];
    for (const slug of eligible) assert.equal(acceptsGiftBalance(line(slug, 1)), true, slug);
  });

  it('saldo mayor que lo elegible: paga solo lo elegible y sobra el resto', () => {
    const cart = [line('quien-soy', 45_000)];
    assert.equal(giftBalanceCoverageMinor(cart, 115_000), 45_000);
    assert.equal(giftBalanceRemainderMinor(115_000, 45_000), 70_000);
  });

  it('saldo igual a lo elegible: lo paga completo y no sobra nada', () => {
    assert.equal(giftBalanceCoverageMinor([line('quien-soy', 28_750)], 28_750), 28_750);
    assert.equal(giftBalanceRemainderMinor(28_750, 28_750), 0);
  });

  it('saldo menor que lo elegible: paga todo el saldo y lo demás se cobra', () => {
    assert.equal(giftBalanceCoverageMinor([line('membresia-360', 300_000)], 28_750), 28_750);
    assert.equal(giftBalanceRemainderMinor(28_750, 28_750), 0);
  });

  it('carrito mixto: solo descuenta los productos que acepta', () => {
    const cart = [
      line('agenda-numerologica-2027', 77_700, AGENDA_2027_PRODUCT_ID),
      line('quien-soy', 45_000),
      line('libro-numerologia-cotidiana', 35_000, LIBRO_PRODUCT_ID),
      line('reporte-numerologia-de-pareja', 30_000),
    ];
    assert.equal(giftBalanceCoverageMinor(cart, 1_150_000), 75_000);
    assert.equal(giftBalanceCoverageMinor(cart, 50_000), 50_000);
  });

  it('con solo productos excluidos (una tarjeta o un paquete) no aplica', () => {
    assert.equal(giftBalanceCoverageMinor([line(GIFT_BALANCE_SLUG, 100_000)], 115_000), null);
    assert.equal(giftBalanceCoverageMinor([line(GIFT_AGENDA_SLUG, 95_700)], 115_000), null);
    assert.equal(giftBalanceCoverageMinor([line('paquete-3-agendas-2027', 210_000)], 115_000), null);
    assert.match(GIFT_BALANCE_MESSAGES.notInCart, /no paga la Agenda 2027, los paquetes, el libro/);
  });

  it('un código vencido, usado o desactivado no vale', () => {
    const base = { isActive: true, expiresAt: new Date('2027-12-20T00:00:00Z'), maxRedemptions: 1, timesRedeemed: 0 };
    const now = new Date('2027-06-01T00:00:00Z');
    assert.equal(giftCodeProblem(base, now), null);
    assert.equal(giftCodeProblem({ ...base, timesRedeemed: 1 }, now), 'used');
    assert.equal(giftCodeProblem({ ...base, isActive: false }, now), 'invalid');
    assert.equal(giftCodeProblem({ ...base, expiresAt: new Date('2027-01-01T00:00:00Z') }, now), 'expired');
    assert.equal(giftCodeProblem(null, now), 'invalid');
    for (const key of ['invalid', 'used', 'expired'] as const) {
      assert.ok(GIFT_BALANCE_MESSAGES[key].length > 0);
    }
  });
});

describe('la tarjeta de saldo como producto', () => {
  it('se compran hasta 3 por pedido, aunque el admin diga otra cosa', () => {
    assert.equal(GIFT_BALANCE_MAX_PER_ORDER, 3);
    assert.equal(giftCardsMaxPerOrder(GIFT_BALANCE_SLUG, null), 3);
    assert.equal(giftCardsMaxPerOrder(GIFT_BALANCE_SLUG, 10), 3);
    assert.equal(giftCardsMaxPerOrder(GIFT_BALANCE_SLUG, 2), 2);
    // Los demás productos (y la tarjeta de la agenda) siguen su propia regla.
    assert.equal(giftCardsMaxPerOrder('quien-soy', null), null);
    assert.equal(giftCardsMaxPerOrder('quien-soy', 7), 7);
    assert.equal(giftCardsMaxPerOrder(GIFT_AGENDA_SLUG, null), GIFT_AGENDA_MAX_PER_ORDER);
  });

  it('no admite cupones', () => {
    assert.equal(acceptsCoupons({ productId: BALANCE_PRODUCT_ID, slug: GIFT_BALANCE_SLUG }), false);
    assert.equal(acceptsCoupons({ productId: 'otro', slug: 'quien-soy' }), true);
  });

  it('no sale en el catálogo de Meta', () => {
    const variant = {
      id: 'var-1', name: 'Default', sku: null, priceAmount: '450.00', salePriceAmount: null,
      saleStartsAt: null, saleEndsAt: null, stock: 0, trackInventory: false, attributes: {}, isDefault: true,
    };
    const base: CatalogProduct = {
      id: 'prod-1', slug: 'quien-soy', name: 'Reporte', description: 'Texto', shortDescription: null,
      type: 'digital', currency: 'MXN', images: ['https://cdn.example.com/a.png'], metadata: {},
      categoryName: null, categorySlug: null, variants: [variant],
    };
    const items = buildMetaCatalogItems(
      [base, { ...base, id: BALANCE_PRODUCT_ID, slug: GIFT_BALANCE_SLUG, variants: [{ ...variant, id: 'var-saldo' }] }],
      { appUrl: 'https://tienda.numerologia-cotidiana.com' },
    );
    assert.deepEqual(items.map((item) => item.id), ['var-1']);
  });
});

describe('privacidad del código', () => {
  it('la analítica solo ve una etiqueta', () => {
    assert.equal(analyticsCouponLabel(SAMPLE), GIFT_BALANCE_ANALYTICS_LABEL);
    assert.equal(analyticsCouponLabel(SAMPLE)?.includes('BCDFG'), false);
  });

  it('los sistemas externos tampoco reciben el código (ni el de la agenda)', () => {
    assert.equal(externalDiscountCode(SAMPLE), GIFT_BALANCE_ANALYTICS_LABEL);
    assert.equal(externalDiscountCode('TARJETA-BCDFG-HJKLM-23456'), 'TARJETA-REGALO');
    assert.equal(externalDiscountCode('NAVIDAD10'), 'NAVIDAD10');
    assert.equal(externalDiscountCode(null), null);
  });

  it('un pedido pagado completo con saldo no se marca como prueba', () => {
    const order = { metadata: {}, externalPaymentIntentId: 'GRATIS-NUME-1', discountCode: SAMPLE, totalAmount: '0.00' };
    assert.equal(isTestOrder(order), false);
    assert.equal(isGiftBalanceRedemption(order), true);
    assert.equal(isGiftBalanceRedemption({ ...order, totalAmount: '120.00' }), false);
  });
});

// ───────────────────────────────────────────────────────────────
// Transacción falsa: lo que se inserta en discount_codes, en memoria.
// ───────────────────────────────────────────────────────────────

type Row = ReturnType<typeof giftBalanceCodeRow> & { timesRedeemed: number };

function fakeDb(balanceProductIds: string[], collisions = 0) {
  const codes = new Map<string, Row>();
  const inserted: Row[] = [];
  let pendingCollisions = collisions;
  const tx = {
    select: () => ({
      from: () => ({ where: async () => balanceProductIds.map((id) => ({ id })) }),
    }),
    insert: () => ({
      values: (row: ReturnType<typeof giftBalanceCodeRow>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (pendingCollisions > 0 || codes.has(row.code)) {
              pendingCollisions = Math.max(0, pendingCollisions - 1);
              return [];
            }
            const stored = { ...row, timesRedeemed: 0 };
            codes.set(row.code, stored);
            inserted.push(stored);
            return [{ code: row.code }];
          },
        }),
      }),
    }),
  };
  return { codes, inserted, tx: tx as unknown as Parameters<typeof issueGiftBalances>[0] };
}

describe('emisión de códigos de saldo al pagarse el pedido', () => {
  const items = [
    { id: 'item-1', productId: BALANCE_PRODUCT_ID, quantity: 2, unitAmount: '250.00' },
    { id: 'item-2', productId: BALANCE_PRODUCT_ID, quantity: 1, unitAmount: '10000.00' },
    { id: 'item-3', productId: AGENDA_2027_PRODUCT_ID, quantity: 1, unitAmount: '777.00' },
  ];
  const paidAt = new Date('2026-12-20T18:00:00.000Z');

  it('emite un código por unidad, con su saldo y la bonificación', async () => {
    const { tx, inserted } = fakeDb([BALANCE_PRODUCT_ID]);
    const issued = await issueGiftBalances(tx, items, [], paidAt);
    assert.equal(issued.length, 3);
    assert.equal(new Set(issued.map((entry) => entry.code)).size, 3);
    assert.deepEqual(
      issued.map((entry) => [entry.orderItemId, entry.paid, entry.amount]),
      [
        ['item-1', '250.00', '287.50'],
        ['item-1', '250.00', '287.50'],
        ['item-2', '10000.00', '11500.00'],
      ],
    );
    for (const entry of issued) assert.equal(entry.expiresAt, '2027-12-20T18:00:00.000Z');
    assert.deepEqual(inserted.map((row) => row.value), ['287.50', '287.50', '11500.00']);
    assert.ok(inserted.every((row) => row.maxRedemptions === 1 && row.type === 'fixed'));
  });

  it('la fecha de la bonificación: la del pedido, salvo en el pago tardío de un cancelado', () => {
    const createdAt = BEFORE_END;
    const paid = new Date('2027-01-10T18:00:00.000Z');
    assert.equal(giftBalanceBonusAt({ status: 'pending', createdAt }, paid), createdAt);
    assert.equal(giftBalanceBonusAt({ status: 'cancelled', createdAt }, paid), paid);
  });

  it('la bonificación depende de cuándo se hizo el pedido, no de cuándo se acreditó', async () => {
    const after = new Date('2027-01-10T18:00:00.000Z');
    const one = [{ id: 'i', productId: BALANCE_PRODUCT_ID, quantity: 1, unitAmount: '1000.00' }];
    const promised = await issueGiftBalances(fakeDb([BALANCE_PRODUCT_ID]).tx, one, [], after, BEFORE_END);
    assert.equal(promised[0].amount, '1150.00');
    const late = await issueGiftBalances(fakeDb([BALANCE_PRODUCT_ID]).tx, one, [], after, after);
    assert.equal(late[0].amount, '1000.00');
  });

  it('no emite nada si el pedido no trae la tarjeta de saldo', async () => {
    const { tx, inserted } = fakeDb([]);
    assert.deepEqual(await issueGiftBalances(tx, [items[2]], [], paidAt), []);
    assert.equal(inserted.length, 0);
  });

  it('es idempotente: no repite códigos ya emitidos y completa los que falten', async () => {
    const first = fakeDb([BALANCE_PRODUCT_ID]);
    const issued = await issueGiftBalances(first.tx, items, [], paidAt);
    const again = fakeDb([BALANCE_PRODUCT_ID]);
    assert.deepEqual(await issueGiftBalances(again.tx, items, issued, paidAt), issued);
    assert.equal(again.inserted.length, 0);
    const partial = fakeDb([BALANCE_PRODUCT_ID]);
    const completed = await issueGiftBalances(partial.tx, items, issued.slice(0, 1), paidAt);
    assert.equal(completed.length, 3);
    assert.equal(partial.inserted.length, 2);
  });

  it('una variante en $0 no genera saldo', async () => {
    const { tx, inserted } = fakeDb([BALANCE_PRODUCT_ID]);
    const original = console.error;
    console.error = () => {};
    try {
      const issued = await issueGiftBalances(
        tx,
        [{ id: 'gratis', productId: BALANCE_PRODUCT_ID, quantity: 1, unitAmount: '0.00' }],
        [],
        paidAt,
      );
      assert.deepEqual(issued, []);
    } finally {
      console.error = original;
    }
    assert.equal(inserted.length, 0);
  });

  it('si un código ya existiera, genera otro; si no puede, falla (y revierte el pago)', async () => {
    const one = [{ id: 'i', productId: BALANCE_PRODUCT_ID, quantity: 1, unitAmount: '500.00' }];
    const retry = fakeDb([BALANCE_PRODUCT_ID], 2);
    assert.equal((await issueGiftBalances(retry.tx, one, [], paidAt)).length, 1);
    await assert.rejects(issueGiftBalances(fakeDb([BALANCE_PRODUCT_ID], 50).tx, one, [], paidAt), /código/);
  });
});

describe('remanente del saldo al pagarse el pedido', () => {
  const expiresAt = new Date('2027-12-20T18:00:00.000Z');
  const usedAt = new Date('2027-02-01T18:00:00.000Z');
  const row = { value: '1150.00', expiresAt };

  it('sobra saldo: emite un código nuevo con el resto y el mismo vencimiento', async () => {
    const { tx, codes } = fakeDb([]);
    const remainder = await issueGiftBalanceRemainder(tx, { code: SAMPLE, row, usedAmount: '450.00', now: usedAt });
    assert.ok(remainder);
    assert.equal(remainder.amount, '700.00');
    assert.equal(remainder.expiresAt, expiresAt.toISOString());
    assert.equal(remainder.from, SAMPLE);
    assert.equal(remainder.paid, null);
    assert.notEqual(remainder.code, SAMPLE);
    assert.equal(isGiftBalanceCode(remainder.code), true);
    assert.equal(codes.get(remainder.code)!.value, '700.00');
    assert.equal(codes.get(remainder.code)!.expiresAt, expiresAt);
    assert.equal(codes.get(remainder.code)!.maxRedemptions, 1);
  });

  it('usa todo el saldo: no emite remanente', async () => {
    const { tx, inserted } = fakeDb([]);
    assert.equal(
      await issueGiftBalanceRemainder(tx, { code: SAMPLE, row: { value: '287.50', expiresAt }, usedAmount: '287.50', now: usedAt }),
      null,
    );
    assert.equal(inserted.length, 0);
  });

  it('un código sin vencimiento deja un remanente a 12 meses', async () => {
    const { tx } = fakeDb([]);
    const remainder = await issueGiftBalanceRemainder(tx, {
      code: SAMPLE,
      row: { value: '500.00', expiresAt: null },
      usedAmount: '100.00',
      now: usedAt,
    });
    assert.equal(remainder?.expiresAt, '2028-02-01T18:00:00.000Z');
  });

  it('un remanente dura al menos 30 días aunque el original venza antes', async () => {
    const { tx, codes } = fakeDb([]);
    const soon = new Date('2027-02-05T18:00:00.000Z');
    const remainder = await issueGiftBalanceRemainder(tx, {
      code: SAMPLE,
      row: { value: '1150.00', expiresAt: soon },
      usedAmount: '150.00',
      now: usedAt,
    });
    assert.equal(GIFT_BALANCE_REMAINDER_MIN_DAYS, 30);
    assert.equal(remainder?.expiresAt, '2027-03-03T18:00:00.000Z');
    assert.equal(codes.get(remainder!.code)!.expiresAt?.toISOString(), '2027-03-03T18:00:00.000Z');
    // Si el original vence después de esos 30 días, se respeta su fecha.
    assert.equal(giftBalanceRemainderExpiresAt(expiresAt, usedAt).toISOString(), expiresAt.toISOString());
    assert.equal(giftBalanceRemainderExpiresAt(null, usedAt).toISOString(), '2028-02-01T18:00:00.000Z');
  });

  it('no emite un segundo remanente si el pedido ya tiene uno', async () => {
    const first = fakeDb([]);
    const remainder = await issueGiftBalanceRemainder(first.tx, { code: SAMPLE, row, usedAmount: '450.00', now: usedAt });
    const again = fakeDb([]);
    const repeated = await issueGiftBalanceRemainder(again.tx, {
      code: SAMPLE,
      row,
      usedAmount: '450.00',
      now: usedAt,
      metadata: { paymentMode: 'production', giftBalanceRemainder: remainder },
    });
    assert.deepEqual(repeated, remainder);
    assert.equal(again.inserted.length, 0);
  });

  it('el pedido en $0 que pierde la carrera se cancela con un aviso de saldo', () => {
    const error = new GiftCodeAlreadyRedeemedError(GIFT_BALANCE_MESSAGES.used);
    assert.equal(error.name, 'GiftCodeAlreadyRedeemedError');
    assert.match(error.message, /ya se usó/);
  });
});

describe('lo que queda guardado en el pedido', () => {
  const entry: IssuedGiftBalance = {
    code: SAMPLE,
    amount: '1150.00',
    paid: '1000.00',
    expiresAt: '2027-12-20T18:00:00.000Z',
    issuedAt: '2026-12-20T18:00:00.000Z',
    orderItemId: 'item-1',
  };

  it('lee los códigos comprados y el remanente, e ignora basura', () => {
    assert.deepEqual(issuedGiftBalances({ giftBalances: [entry, { code: 'NO' }, null] }), [entry]);
    assert.deepEqual(issuedGiftBalances(null), []);
    assert.deepEqual(giftBalanceRemainderOf({ giftBalanceRemainder: entry }), entry);
    assert.equal(giftBalanceRemainderOf({ giftBalanceRemainder: { code: 'X' } }), null);
  });

  it('muestra el vencimiento en hora de CDMX', () => {
    assert.deepEqual(giftBalanceCard(entry), {
      code: SAMPLE,
      amount: '1150.00',
      expiresLabel: '20 de diciembre de 2027',
    });
  });
});

describe('correos de la tarjeta de saldo', () => {
  const card = { code: SAMPLE, amount: '1150.00', expiresLabel: '20 de diciembre de 2027' };
  const purchase: OrderEmailData = {
    number: 'NUME-SALDO1',
    customerName: 'Ana García',
    customerEmail: 'ana@ejemplo.com',
    customerPhone: null,
    currency: 'MXN',
    items: [{ name: 'Tarjeta de regalo Numerológica', variantName: '$1,000', quantity: 1, totalAmount: '1000.00', type: 'digital' }],
    subtotalAmount: '1000.00',
    discountAmount: '0.00',
    discountCode: null,
    shippingAmount: '0.00',
    taxAmount: '0.00',
    totalAmount: '1000.00',
    requiresShipping: false,
    shippingMethod: null,
    shippingAddress: null,
    downloads: [],
    giftBalances: [card],
  };

  it('el correo de compra trae el código, el saldo y el vencimiento', () => {
    const { html } = renderOrderConfirmation(purchase);
    assert.ok(html.includes(SAMPLE));
    assert.match(html, /\$1,150\.00/);
    assert.match(html, /20 de diciembre de 2027/);
    assert.match(html, /Tu tarjeta de regalo/);
    assert.match(html, /excepto la Agenda 2027, los paquetes, el libro/);
    const two = renderOrderConfirmation({ ...purchase, giftBalances: [card, { ...card, code: SAMPLE_2 }] }).html;
    assert.match(two, /Tus tarjetas de regalo/);
    assert.ok(two.includes(SAMPLE_2));
  });

  it('el correo de un pedido pagado con saldo trae el remanente', () => {
    const used: OrderEmailData = {
      ...purchase,
      items: [{ name: '¿Quién soy?', variantName: null, quantity: 1, totalAmount: '450.00', type: 'digital' }],
      subtotalAmount: '450.00',
      discountAmount: '450.00',
      discountCode: SAMPLE,
      totalAmount: '0.00',
      giftBalances: [],
      giftBalanceRemainder: { code: SAMPLE_2, amount: '700.00', expiresLabel: '20 de diciembre de 2027' },
    };
    const { html } = renderOrderConfirmation(used);
    assert.match(html, /Pagaste tu pedido con el saldo de tu tarjeta de regalo/);
    assert.match(html, /Saldo de tarjeta de regalo/);
    assert.match(html, /Te quedó saldo/);
    assert.ok(html.includes(SAMPLE_2));
    assert.match(html, /\$700\.00/);
    // Sin remanente no aparece el bloque.
    assert.equal(/Te quedó saldo/.test(renderOrderConfirmation({ ...used, giftBalanceRemainder: null }).html), false);
  });

  it('el regalo va primero, con asunto propio, y el remanente se anuncia en el asunto', () => {
    const bought = renderOrderConfirmation(purchase);
    assert.match(bought.subject, /^🎁 Tu tarjeta de regalo está lista — pedido NUME-SALDO1$/);
    assert.ok(bought.html.indexOf(SAMPLE) < bought.html.indexOf('Cliente'), 'el código va antes del resumen');
    assert.match(bought.html, /Así se usa/);
    assert.match(bought.html, /¡Tu regalo está listo!/);
    // No habla de la agenda: este código es saldo.
    assert.equal(/Gracias por regalar la Agenda/.test(bought.html), false);
    const two = renderOrderConfirmation({ ...purchase, giftBalances: [card, { ...card, code: SAMPLE_2 }] });
    assert.match(two.subject, /^🎁 Tus tarjetas de regalo están listas/);

    const used = renderOrderConfirmation({
      ...purchase,
      discountCode: SAMPLE,
      discountAmount: '450.00',
      totalAmount: '0.00',
      giftBalances: [],
      giftBalanceRemainder: { code: SAMPLE_2, amount: '700.00', expiresLabel: '20 de diciembre de 2027' },
    });
    assert.match(used.subject, /te quedó saldo$/);
    assert.ok(used.html.indexOf(SAMPLE_2) < used.html.indexOf('Cliente'), 'el código nuevo va antes del resumen');
    // Envío pagado aparte: con saldo no se dice que va incluido en un regalo.
    assert.equal(/Incluido en tu regalo/.test(used.html), false);
  });

  it('el aviso al equipo cuenta las tarjetas y el remanente, sin los códigos', () => {
    const base = {
      adminUrl: 'https://tienda.test/admin/pedidos/123',
      provider: 'mercadopago',
      isTest: false,
      requiresInvoice: false,
    };
    const bought = renderOrderNotification({ ...purchase, ...base }).html;
    assert.match(bought, /1 tarjeta de saldo emitida/);
    assert.equal(bought.includes(SAMPLE), false);

    const used = renderOrderNotification({
      ...purchase,
      ...base,
      giftBalances: [],
      discountCode: SAMPLE,
      discountAmount: '450.00',
      totalAmount: '120.00',
      giftBalanceRemainder: { code: SAMPLE_2, amount: '700.00', expiresLabel: '20 de diciembre de 2027' },
    }).html;
    assert.match(used, /Usó <strong>\$450\.00 MXN<\/strong> de saldo/);
    assert.match(used, /Le sobraron <strong>\$700\.00 MXN<\/strong>/);
    assert.equal(used.includes(SAMPLE_2), false);
  });
});
