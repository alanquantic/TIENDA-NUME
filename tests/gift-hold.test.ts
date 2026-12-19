import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { GIFT_BALANCE_MESSAGES } from '../lib/gift-balance';
import { GIFT_CODE_MESSAGES, GiftCodeAlreadyRedeemedError } from '../lib/gift-code';
import {
  GIFT_HOLD_MESSAGES,
  cancelPendingOrder,
  giftCodeAvailability,
  giftCodeHoldOf,
  giftCodeSettlement,
  giftHoldTransfersOf,
  giftHoldUnavailableMessage,
  isHoldableCode,
  releaseGiftHold,
  settleGiftCodeOnPayment,
  withoutGiftCodeHold,
} from '../lib/gift-hold';
import { acceptsPayment, paymentHoldOf } from '../lib/payment-hold';
import { FakeDb, NOW } from './helpers/fake-db';

// Códigos de prueba (formato válido, no existen en la tienda).
const SALDO = 'SALDO-BCDFG-HJKLM-23456';
const TARJETA = 'TARJETA-BCDFG-HJKLM-23456';
const LATER = new Date('2027-01-12T18:00:00.000Z');

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  db.addCode(SALDO);
  db.addCode(TARJETA, { value: '100.00' });
});

const settle = (id: string, opts: { paymentId?: string; now?: Date } = {}) =>
  db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order(id), { now: NOW, ...opts }));

// ───────────────────────────────────────────────────────────────

describe('apartado al crear el pedido', () => {
  for (const code of [SALDO, TARJETA]) {
    it(`aparta un código libre (${code.split('-')[0]}): lo consume y deja la marca en el pedido`, async () => {
      const held = await db.checkout('a', { code, email: 'ana@example.com' });
      assert.equal(held.status, 'held');
      assert.equal(db.codes.get(code)!.timesRedeemed, 1);
      assert.deepEqual(giftCodeHoldOf(db.order('a').metadata), { code, heldAt: NOW.toISOString() });
      // Un solo UPDATE condicionado: activo, sin vencer y con usos disponibles.
      const consume = db.queries.find((q) => q.sql.includes('"times_redeemed" < coalesce'));
      assert.ok(consume);
      assert.match(consume.sql, /"is_active" = \$\d/);
      assert.match(consume.sql, /"expires_at" is null or "discount_codes"\."expires_at" > \$\d/);
    });
  }

  it('normaliza el código que escribe el cliente', async () => {
    const held = await db.checkout('a', { code: ` ${SALDO.toLowerCase()} `, email: 'ana@example.com' });
    assert.equal(held.status === 'held' && held.hold.code, SALDO);
  });

  it('un segundo pedido de otro cliente se rechaza: el código está apartado', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    const second = await db.checkout('b', { code: SALDO, email: 'beto@example.com' });
    assert.deepEqual(second, { status: 'unavailable', heldElsewhere: true });
    assert.equal(db.orders.has('b'), false);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    assert.equal(giftHoldUnavailableMessage(SALDO, true), GIFT_HOLD_MESSAGES.held);
  });

  it('pasa igual con la tarjeta de la agenda', async () => {
    await db.checkout('a', { code: TARJETA, email: 'ana@example.com' });
    const second = await db.checkout('b', { code: TARJETA, email: 'beto@example.com' });
    assert.deepEqual(second, { status: 'unavailable', heldElsewhere: true });
  });

  it('si ya se usó en un pedido pagado, el rechazo dice que ya se usó', async () => {
    db.addCode(SALDO, { timesRedeemed: 1 });
    db.addOrder('pagado', { status: 'paid', discountCode: SALDO, metadata: {} });
    const result = await db.checkout('b', { code: SALDO, email: 'beto@example.com' });
    assert.deepEqual(result, { status: 'unavailable', heldElsewhere: false });
    assert.equal(giftHoldUnavailableMessage(SALDO, false), GIFT_BALANCE_MESSAGES.used);
    assert.equal(giftHoldUnavailableMessage(TARJETA, false), GIFT_CODE_MESSAGES.used);
  });

  it('un código desactivado o vencido no se aparta', async () => {
    db.addCode(SALDO, { isActive: false });
    assert.equal((await db.checkout('a', { code: SALDO, email: 'ana@example.com' })).status, 'unavailable');
    db.addCode(SALDO, { expiresAt: new Date('2027-01-01T00:00:00.000Z') });
    assert.equal((await db.checkout('a', { code: SALDO, email: 'ana@example.com' })).status, 'unavailable');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 0);
  });

  it('el mismo cliente que reintenta se lleva el apartado y el traspaso queda en los dos pedidos', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    const retry = await db.checkout('b', { code: SALDO, email: ' ANA@example.com ' });
    assert.equal(retry.status, 'held');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    assert.equal(giftCodeHoldOf(db.order('a').metadata), null);
    assert.equal((db.order('a').metadata as { paymentMode?: string }).paymentMode, 'production');
    assert.ok(giftCodeHoldOf(db.order('b').metadata));
    assert.ok(db.locks > 0, 'el pedido anterior se bloquea antes de quitarle la marca');

    const expected = {
      code: SALDO,
      at: NOW.toISOString(),
      reason: 'retry',
      from: { id: 'a', number: 'NUME-a' },
      to: { id: 'b', number: 'NUME-b' },
    };
    assert.deepEqual(giftHoldTransfersOf(db.order('a').metadata), [expected]);
    assert.deepEqual(giftHoldTransfersOf(db.order('b').metadata), [expected]);

    // Si el pedido anterior se cancela después, no devuelve nada: ya no tiene la marca.
    assert.equal(await cancelPendingOrder(db, 'a', LATER), true);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('el mismo cliente no se lleva un apartado si el código ya se desactivó', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    db.codes.get(SALDO)!.isActive = false;
    const retry = await db.checkout('b', { code: SALDO, email: 'ana@example.com' });
    assert.deepEqual(retry, { status: 'unavailable', heldElsewhere: false });
    assert.ok(giftCodeHoldOf(db.order('a').metadata), 'el primer pedido conserva su apartado');
  });

  it('solo se apartan las tarjetas de regalo, no los cupones normales', () => {
    assert.equal(isHoldableCode(SALDO), true);
    assert.equal(isHoldableCode(TARJETA), true);
    assert.equal(isHoldableCode('NAVIDAD15'), false);
    assert.equal(isHoldableCode(null), false);
  });
});

describe('liberación al cancelar', () => {
  it('cancelar un pedido pendiente devuelve el apartado y borra la marca', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    assert.equal(await cancelPendingOrder(db, 'a', LATER), true);
    const order = db.order('a');
    assert.equal(order.status, 'cancelled');
    assert.equal(order.cancelledAt?.toISOString(), LATER.toISOString());
    assert.equal(giftCodeHoldOf(order.metadata), null);
    assert.equal((order.metadata as { paymentMode?: string }).paymentMode, 'production');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 0);
  });

  it('es idempotente: liberar o cancelar otra vez no devuelve un segundo uso', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    assert.equal(await cancelPendingOrder(db, 'a', LATER), true);
    assert.equal(await cancelPendingOrder(db, 'a', LATER), false);
    assert.equal(await db.transaction((tx) => releaseGiftHold(tx, 'a')), false);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 0);
  });

  it('bloquea el pedido antes de leer la marca: dos liberaciones a la vez no cuentan doble', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    const before = db.locks;
    await db.transaction((tx) => releaseGiftHold(tx, 'a'));
    assert.equal(db.locks, before + 1);
    assert.match(db.lockedQueries.at(-1)!.sql, /"orders"\."id" = \$1/);
  });

  it('nunca deja los usos por debajo de cero', async () => {
    db.addOrder('a', { discountCode: SALDO, metadata: { giftCodeHold: { code: SALDO, heldAt: NOW.toISOString() } } });
    assert.equal(await cancelPendingOrder(db, 'a', LATER), true);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 0);
    assert.ok(db.queries.some((q) => /"times_redeemed" > \$\d/.test(q.sql)));
  });

  it('no cancela un pedido que ya se pagó ni toca su código', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    db.order('a').status = 'paid';
    assert.equal(await cancelPendingOrder(db, 'a', LATER), false);
    assert.equal(db.order('a').status, 'paid');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('un pedido viejo sin apartado se cancela sin tocar el código', async () => {
    db.addCode(SALDO, { timesRedeemed: 1 });
    db.addOrder('viejo', { discountCode: SALDO, metadata: {} });
    assert.equal(await cancelPendingOrder(db, 'viejo', LATER), true);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    assert.equal(db.codeWrites, 0);
  });

  it('una vez liberado, otro cliente ya lo puede apartar', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await cancelPendingOrder(db, 'a', LATER);
    const other = await db.checkout('b', { code: SALDO, email: 'beto@example.com' });
    assert.equal(other.status, 'held');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });
});

describe('al confirmarse el pago', () => {
  it('pedido con apartado: no consume otra vez y devuelve el saldo para el remanente', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    const writes = db.codeWrites;
    const outcome = await settle('a', { paymentId: 'mp-1' });
    assert.equal(outcome.kind, 'deliver');
    assert.equal(outcome.kind === 'deliver' && outcome.code, SALDO);
    assert.equal(outcome.kind === 'deliver' && outcome.row?.value, '1150.00');
    assert.equal(outcome.kind === 'deliver' && outcome.transfer, null);
    assert.equal(db.codeWrites, writes);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    assert.equal(giftCodeSettlement(db.order('a')), 'reserved');
  });

  it('pedido con apartado cuya tarjeta se desactivó (reembolso): retenido y apartado devuelto', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    db.codes.get(SALDO)!.isActive = false;
    const outcome = await settle('a', { paymentId: 'mp-1' });
    assert.equal(outcome.kind, 'held');
    const hold = paymentHoldOf(db.order('a').metadata)!;
    assert.equal(hold.reason, 'gift-code-unavailable');
    assert.equal(hold.codeProblem, 'inactive');
    assert.equal(giftCodeHoldOf(db.order('a').metadata), null);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 0);
  });

  it('pedido viejo sin apartado: consume el código si sigue libre', async () => {
    db.addOrder('viejo', { discountCode: SALDO, metadata: {} });
    assert.equal(giftCodeSettlement(db.order('viejo')), 'consume');
    const outcome = await settle('viejo');
    assert.equal(outcome.kind, 'deliver');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('pedido viejo con cobro y el código gastado por un pedido pagado: retenido, con el rival', async () => {
    db.addCode(SALDO, { timesRedeemed: 1 });
    db.addOrder('rival', { status: 'paid', discountCode: SALDO, metadata: {} });
    db.addOrder('viejo', { discountCode: SALDO, metadata: { paymentMode: 'production' } });
    const outcome = await settle('viejo', { paymentId: 'mp-9', now: LATER });
    assert.equal(outcome.kind, 'held');
    const order = db.order('viejo');
    assert.equal(order.status, 'cancelled');
    assert.equal(order.externalPaymentIntentId, 'mp-9');
    assert.deepEqual(paymentHoldOf(order.metadata), {
      reason: 'gift-code-unavailable',
      code: SALDO,
      codeProblem: 'used',
      rivalOrder: { id: 'rival', number: 'NUME-rival' },
      paymentId: 'mp-9',
      amount: '550.00',
      at: LATER.toISOString(),
      late: false,
      cancelledAt: null,
    });
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    // Un segundo aviso del mismo pago ya no lo procesa.
    assert.equal(acceptsPayment(order, { latePayment: true }), false);
  });

  it('pedido viejo con el código vencido: retenido como vencido', async () => {
    db.addCode(SALDO, { expiresAt: new Date('2027-01-01T00:00:00.000Z') });
    db.addOrder('viejo', { discountCode: SALDO, metadata: {} });
    const outcome = await settle('viejo');
    assert.equal(outcome.kind, 'held');
    assert.equal(paymentHoldOf(db.order('viejo').metadata)?.codeProblem, 'expired');
  });

  it('pedido viejo en $0 con el código ya usado: se rechaza y no deja rastro', async () => {
    db.addCode(TARJETA, { timesRedeemed: 1 });
    db.addOrder('cero', { discountCode: TARJETA, totalAmount: '0.00', metadata: {} });
    await assert.rejects(
      settle('cero'),
      (err: unknown) => err instanceof GiftCodeAlreadyRedeemedError && err.message === GIFT_CODE_MESSAGES.used,
    );
    assert.equal(db.order('cero').status, 'pending');
  });

  it('un pago gana contra un apartado sin pagar: el cliente reintentó y pagó el primer pedido', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await db.checkout('b', { code: SALDO, email: 'ana@example.com' });
    // Ana paga A con su ficha vigente; B nunca se paga.
    const outcome = await settle('a', { paymentId: 'oxxo-1' });
    assert.equal(outcome.kind, 'deliver');
    assert.equal(outcome.kind === 'deliver' && outcome.row?.value, '1150.00');
    // El uso ya estaba contado: no se consume otra vez.
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    // B pierde el apartado y queda anotado el traspaso; el registro de A lo agrega fulfillOrder.
    assert.equal(giftCodeHoldOf(db.order('b').metadata), null);
    const transfers = giftHoldTransfersOf(db.order('b').metadata);
    assert.equal(transfers.length, 2);
    assert.deepEqual(transfers[1], {
      code: SALDO,
      at: NOW.toISOString(),
      reason: 'paid-first',
      from: { id: 'b', number: 'NUME-b' },
      to: { id: 'a', number: 'NUME-a' },
    });
    assert.deepEqual(outcome.kind === 'deliver' && outcome.transfer, transfers[1]);
    // Si B se pagara después, quedaría retenido con A como rival.
    db.order('a').status = 'paid';
    const late = await settle('b', { paymentId: 'mp-2' });
    assert.equal(late.kind, 'held');
    assert.deepEqual(paymentHoldOf(db.order('b').metadata)?.rivalOrder, { id: 'a', number: 'NUME-a' });
  });

  it('un pago también gana contra el apartado sin pagar de otro cliente', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await cancelPendingOrder(db, 'a', LATER);
    await db.checkout('b', { code: SALDO, email: 'beto@example.com', now: LATER });
    const outcome = await settle('a', { paymentId: 'oxxo-1', now: LATER });
    assert.equal(outcome.kind, 'deliver');
    assert.equal(giftCodeHoldOf(db.order('b').metadata), null);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('pago tardío dentro de 7 días con el código libre: lo vuelve a apartar y se entrega', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await cancelPendingOrder(db, 'a', NOW);
    const order = db.order('a');
    assert.equal(acceptsPayment(order), false, 'sin latePayment un cancelado se ignora');
    assert.equal(acceptsPayment(order, { latePayment: true }), true);
    assert.equal(giftCodeSettlement(order), 'consume');
    const outcome = await settle('a', { paymentId: 'oxxo-1', now: new Date('2027-01-17T17:00:00.000Z') });
    assert.equal(outcome.kind, 'deliver');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('pago tardío de más de 7 días: retenido por pago tardío, sin tocar la tarjeta', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await cancelPendingOrder(db, 'a', NOW);
    const paidAt = new Date('2027-01-17T18:00:01.000Z');
    const outcome = await settle('a', { paymentId: 'oxxo-1', now: paidAt });
    assert.equal(outcome.kind, 'held');
    const hold = paymentHoldOf(db.order('a').metadata)!;
    assert.equal(hold.reason, 'late-payment');
    assert.equal(hold.late, true);
    assert.equal(hold.cancelledAt, NOW.toISOString());
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 0);
  });

  it('también retiene un pago muy tardío de un pedido sin tarjeta de regalo', async () => {
    db.addOrder('normal', { status: 'cancelled', cancelledAt: NOW, discountCode: null, metadata: {} });
    const outcome = await settle('normal', { now: new Date('2027-02-10T18:00:00.000Z') });
    assert.equal(outcome.kind, 'held');
    assert.equal(paymentHoldOf(db.order('normal').metadata)?.reason, 'late-payment');
  });

  it('pago tardío con el código ya gastado por otro pedido pagado: retenido y marcado como tardío', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await cancelPendingOrder(db, 'a', NOW);
    await db.checkout('b', { code: SALDO, email: 'beto@example.com' });
    db.order('b').status = 'paid';
    const outcome = await settle('a', { paymentId: 'oxxo-1', now: LATER });
    assert.equal(outcome.kind, 'held');
    const hold = paymentHoldOf(db.order('a').metadata)!;
    assert.equal(hold.late, true);
    assert.equal(hold.codeProblem, 'used');
    assert.deepEqual(hold.rivalOrder, { id: 'b', number: 'NUME-b' });
    assert.equal(acceptsPayment(db.order('a'), { latePayment: true }), false);
  });

  it('un pedido sin tarjeta de regalo no toca ningún código', async () => {
    db.addOrder('normal', { discountCode: 'NAVIDAD15', metadata: {} });
    assert.equal(giftCodeSettlement(db.order('normal')), 'none');
    const outcome = await settle('normal');
    assert.deepEqual(outcome, { kind: 'deliver', code: null, row: null, transfer: null });
    assert.equal(db.codeWrites, 0);
  });

  it('una marca de otro código no cuenta como apartado', () => {
    const order = { discountCode: SALDO, metadata: { giftCodeHold: { code: TARJETA, heldAt: NOW.toISOString() } } };
    assert.equal(giftCodeSettlement(order), 'consume');
  });
});

describe('qué avisos de pago se procesan', () => {
  it('pendiente siempre; cancelado solo con un pago confirmado y si no quedó retenido', () => {
    assert.equal(acceptsPayment({ status: 'pending', metadata: {} }), true);
    assert.equal(acceptsPayment({ status: 'cancelled', metadata: {} }), false);
    assert.equal(acceptsPayment({ status: 'cancelled', metadata: {} }, { latePayment: true }), true);
    const held = { paymentHold: { reason: 'gift-code-unavailable', code: SALDO, at: NOW.toISOString() } };
    assert.equal(acceptsPayment({ status: 'cancelled', metadata: held }, { latePayment: true }), false);
    const late = { paymentHold: { reason: 'late-payment', code: null, at: NOW.toISOString() } };
    assert.equal(acceptsPayment({ status: 'cancelled', metadata: late }, { latePayment: true }), false);
    assert.equal(acceptsPayment({ status: 'paid', metadata: {} }, { latePayment: true }), false);
    assert.equal(acceptsPayment({ status: 'refunded', metadata: {} }, { latePayment: true }), false);
  });
});

describe('validación del cupón con apartados', () => {
  const row = { isActive: true, expiresAt: new Date('2027-12-31T06:00:00.000Z'), maxRedemptions: 1, timesRedeemed: 0 };
  const used = { ...row, timesRedeemed: 1 };

  it('libre: vale', () => {
    assert.equal(giftCodeAvailability(row, null, 'ana@example.com', NOW), null);
  });

  it('usado sin pedido pendiente: ya se usó', () => {
    assert.equal(giftCodeAvailability(used, null, 'ana@example.com', NOW), 'used');
  });

  it('apartado por otro cliente (o sin correo todavía): avisa que está apartado', () => {
    assert.equal(giftCodeAvailability(used, 'beto@example.com', 'ana@example.com', NOW), 'held');
    assert.equal(giftCodeAvailability(used, 'beto@example.com', null, NOW), 'held');
  });

  it('apartado por el mismo cliente: vale (el checkout le pasa el apartado)', () => {
    assert.equal(giftCodeAvailability(used, 'Ana@Example.com', 'ana@example.com', NOW), null);
  });

  it('desactivado o vencido gana sobre el apartado', () => {
    assert.equal(giftCodeAvailability({ ...used, isActive: false }, 'beto@example.com', 'ana@example.com', NOW), 'invalid');
    assert.equal(
      giftCodeAvailability({ ...used, expiresAt: new Date('2027-01-01T00:00:00.000Z') }, 'ana@example.com', 'ana@example.com', NOW),
      'expired',
    );
  });

  it('el aviso dice cuándo se libera: una o dos horas, más con OXXO o transferencia', () => {
    assert.match(GIFT_HOLD_MESSAGES.held, /apartada en otro pedido/);
    assert.match(GIFT_HOLD_MESSAGES.held, /una o dos horas/);
    assert.match(GIFT_HOLD_MESSAGES.held, /OXXO o por transferencia, hasta dos días después de que venza la ficha/);
    assert.doesNotMatch(GIFT_HOLD_MESSAGES.held, /en una hora/);
  });
});

describe('marcas en el pedido', () => {
  it('lee y quita la marca de apartado sin tocar lo demás', () => {
    const metadata = { paymentMode: 'production', giftCodeHold: { code: SALDO, heldAt: NOW.toISOString() } };
    assert.deepEqual(giftCodeHoldOf(metadata), { code: SALDO, heldAt: NOW.toISOString() });
    assert.deepEqual(withoutGiftCodeHold(metadata), { paymentMode: 'production' });
    assert.equal(giftCodeHoldOf({ giftCodeHold: { code: 5 } }), null);
    assert.equal(giftCodeHoldOf(null), null);
  });

  it('ignora marcas mal formadas', () => {
    assert.equal(paymentHoldOf({ paymentHold: { reason: 'otra', code: SALDO, at: 'x' } }), null);
    assert.equal(paymentHoldOf({}), null);
    assert.deepEqual(giftHoldTransfersOf({ giftHoldTransfers: [{ code: SALDO }] }), []);
  });
});
