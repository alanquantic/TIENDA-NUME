import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  giftRevocationsOf,
  isRevokingPaymentStatus,
  revokeGiftCardsForPayment,
} from '../lib/gift-revoke';
import { renderGiftRevocationNotification } from '../lib/email-templates';
import { FakeDb, NOW } from './helpers/fake-db';

// Códigos de prueba (formato válido, no existen en la tienda).
const SALDO_A = 'SALDO-BCDFG-HJKLM-23456';
const SALDO_B = 'SALDO-CDFGH-JKLMN-34567';
const RESTO_1 = 'SALDO-DFGHJ-KLMNP-45678';
const RESTO_2 = 'SALDO-FGHJK-LMNPQ-56789';
const TARJETA = 'TARJETA-BCDFG-HJKLM-23456';

const issued = (code: string, amount: string) => ({
  code,
  amount,
  paid: amount,
  expiresAt: '2027-12-31T06:00:00.000Z',
  issuedAt: NOW.toISOString(),
});

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  db.addCode(SALDO_A, { value: '1150.00' });
  db.addCode(SALDO_B, { value: '287.50' });
  db.addCode(TARJETA, { value: '777.00' });
  db.addOrder('compra', {
    status: 'fulfilled',
    externalPaymentIntentId: 'mp-1',
    metadata: {
      paymentMode: 'production',
      giftBalances: [issued(SALDO_A, '1150.00'), issued(SALDO_B, '287.50')],
      giftCards: [{ code: TARJETA, issuedAt: NOW.toISOString() }],
    },
  });
});

const revoke = (status = 'refunded', over: { paymentId?: string; mode?: string; orderId?: string } = {}) =>
  revokeGiftCardsForPayment(db, {
    orderId: over.orderId ?? 'compra',
    paymentId: over.paymentId ?? 'mp-1',
    status,
    mode: over.mode ?? 'production',
    now: NOW,
  });

describe('desactivación de tarjetas por reembolso o contracargo', () => {
  it('solo actúa en reembolso, contracargo o disputa', () => {
    for (const status of ['refunded', 'charged_back', 'in_mediation']) assert.equal(isRevokingPaymentStatus(status), true);
    for (const status of ['approved', 'pending', 'cancelled', 'rejected']) assert.equal(isRevokingPaymentStatus(status), false);
  });

  it('desactiva los códigos sin usar (saldo y agenda) y lo deja anotado en el pedido', async () => {
    const result = await revoke();
    assert.equal(result.status, 'revoked');
    for (const code of [SALDO_A, SALDO_B, TARJETA]) assert.equal(db.codes.get(code)!.isActive, false);
    const [entry] = giftRevocationsOf(db.order('compra').metadata);
    assert.equal(entry.key, 'mp-1:refunded');
    assert.deepEqual(entry.deactivated, [
      { code: SALDO_A, amount: '1150.00' },
      { code: SALDO_B, amount: '287.50' },
      { code: TARJETA, amount: null },
    ]);
    assert.deepEqual(entry.spent, []);
    assert.equal((db.order('compra').metadata as { paymentMode?: string }).paymentMode, 'production');
    assert.ok(db.locks > 0, 'bloquea el pedido');
  });

  it('un código ya gastado se reporta y se sigue la cadena de remanentes', async () => {
    // A se usó en "uno" y dejó RESTO_1; RESTO_1 se usó en "dos" y dejó RESTO_2, que sigue sin usar.
    db.codes.get(SALDO_A)!.timesRedeemed = 1;
    db.addCode(RESTO_1, { value: '700.00', timesRedeemed: 1 });
    db.addCode(RESTO_2, { value: '200.00' });
    db.addOrder('uno', {
      status: 'paid',
      discountCode: SALDO_A,
      discountAmount: '450.00',
      metadata: { giftBalanceRemainder: { ...issued(RESTO_1, '700.00'), paid: null, from: SALDO_A } },
    });
    db.addOrder('dos', {
      status: 'fulfilled',
      discountCode: RESTO_1,
      discountAmount: '500.00',
      metadata: { giftBalanceRemainder: { ...issued(RESTO_2, '200.00'), paid: null, from: RESTO_1 } },
    });

    const result = await revoke('charged_back');
    assert.equal(result.status, 'revoked');
    const entry = result.status === 'revoked' ? result.revocation : null;
    assert.deepEqual(entry?.spent, [
      { code: SALDO_A, orderId: 'uno', orderNumber: 'NUME-uno', amount: '450.00' },
      { code: RESTO_1, orderId: 'dos', orderNumber: 'NUME-dos', amount: '500.00' },
    ]);
    assert.deepEqual(entry?.deactivated.map((d) => d.code), [RESTO_2, SALDO_B, TARJETA]);
    assert.equal(db.codes.get(SALDO_A)!.isActive, true, 'lo ya gastado no se toca');
    assert.equal(db.codes.get(RESTO_1)!.isActive, true);
    assert.equal(db.codes.get(RESTO_2)!.isActive, false);
  });

  it('un código apartado por un pedido sin pagar se desactiva (ese pedido quedará retenido)', async () => {
    db.codes.get(SALDO_B)!.timesRedeemed = 1;
    db.addOrder('apartado', {
      discountCode: SALDO_B,
      metadata: { giftCodeHold: { code: SALDO_B, heldAt: NOW.toISOString() } },
    });
    await revoke();
    assert.equal(db.codes.get(SALDO_B)!.isActive, false);
  });

  it('es idempotente: el mismo aviso no se aplica dos veces; otro estado sí se anota', async () => {
    await revoke();
    const writes = db.codeWrites;
    assert.deepEqual(await revoke(), { status: 'skipped', reason: 'already-done' });
    assert.equal(db.codeWrites, writes);
    assert.equal(giftRevocationsOf(db.order('compra').metadata).length, 1);

    const dispute = await revoke('in_mediation');
    assert.equal(dispute.status, 'revoked');
    const entry = dispute.status === 'revoked' ? dispute.revocation : null;
    assert.deepEqual(entry?.deactivated, []);
    assert.deepEqual(entry?.alreadyInactive, [SALDO_A, SALDO_B, TARJETA]);
    assert.equal(giftRevocationsOf(db.order('compra').metadata).length, 2);
  });

  it('ignora el aviso de otro pago, de otro modo, o de un pedido sin tarjetas', async () => {
    assert.deepEqual(await revoke('refunded', { paymentId: 'mp-otro' }), { status: 'skipped', reason: 'other-payment' });
    assert.deepEqual(await revoke('refunded', { mode: 'sandbox' }), { status: 'skipped', reason: 'other-mode' });
    db.addOrder('normal', { status: 'fulfilled', externalPaymentIntentId: 'mp-1', metadata: { paymentMode: 'production' } });
    assert.deepEqual(await revoke('refunded', { orderId: 'normal' }), { status: 'skipped', reason: 'no-gift-cards' });
    assert.deepEqual(await revoke('refunded', { orderId: 'no-existe' }), { status: 'skipped', reason: 'no-order' });
    assert.equal(db.codeWrites, 0);
  });
});

describe('aviso interno de tarjetas desactivadas', () => {
  it('lista lo desactivado y lo ya gastado con los códigos enmascarados', () => {
    const { subject, html } = renderGiftRevocationNotification({
      number: 'NUME-compra',
      customerName: 'Ana',
      customerEmail: 'ana@example.com',
      currency: 'MXN',
      adminUrl: 'https://example.com/pedido',
      paymentStatus: 'charged_back',
      paymentId: 'mp-1',
      deactivated: [
        { code: SALDO_B, amount: '287.50' },
        { code: TARJETA, amount: null },
      ],
      spent: [{ code: SALDO_A, orderNumber: 'NUME-uno', amount: '450.00' }],
    });
    assert.match(subject, /NUME-compra tuvo un contracargo/);
    for (const code of [SALDO_A, SALDO_B, TARJETA]) assert.equal(html.includes(code), false, `${code} aparece completo`);
    assert.ok(html.includes('SALDO-•••••-•••••-•4567'));
    assert.ok(html.includes('TARJETA-•••••-•••••-•3456'));
    assert.match(html, /Se desactivaron \(2\)/);
    assert.match(html, /Ya se habían gastado \(1\)/);
    assert.match(html, /NUME-uno/);
  });
});
