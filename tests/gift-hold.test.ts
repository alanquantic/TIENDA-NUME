import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { is, SQL } from 'drizzle-orm';
import { discountCodes, orders, type Order } from '../lib/db/schema';
import { GIFT_BALANCE_MESSAGES } from '../lib/gift-balance';
import { GIFT_CODE_MESSAGES, GiftCodeAlreadyRedeemedError } from '../lib/gift-code';
import {
  GIFT_HOLD_MESSAGES,
  acceptsPayment,
  cancelPendingOrder,
  giftCodeAvailability,
  giftCodeHoldOf,
  giftCodeSettlement,
  giftHoldUnavailableMessage,
  holdGiftCodeForCheckout,
  isHoldableCode,
  paymentHoldOf,
  releaseGiftHold,
  settleGiftCodeOnPayment,
  withoutGiftCodeHold,
  type Tx,
} from '../lib/gift-hold';

// Códigos de prueba (formato válido, no existen en la tienda).
const SALDO = 'SALDO-BCDFG-HJKLM-23456';
const TARJETA = 'TARJETA-BCDFG-HJKLM-23456';
const NOW = new Date('2027-01-10T18:00:00.000Z');
const LATER = new Date('2027-01-12T18:00:00.000Z');

// ───────────────────────────────────────────────────────────────
// Base falsa: discount_codes y orders en memoria. Las condiciones reales de
// Drizzle se traducen a SQL y se aplican igual que en Postgres (solo las que
// el código de verdad escribió), para que una condición que falte se note.
// ───────────────────────────────────────────────────────────────

const dialect = new PgDialect();

type CodeRow = {
  code: string;
  value: string;
  isActive: boolean;
  expiresAt: Date | null;
  maxRedemptions: number | null;
  timesRedeemed: number;
};

type Query = { sql: string; params: unknown[] };

function render(condition: SQL | undefined): Query {
  return condition ? dialect.sqlToQuery(condition) : { sql: '', params: [] };
}

function pick<T extends Record<string, unknown>>(row: T, fields?: Record<string, unknown>) {
  if (!fields) return { ...row };
  return Object.fromEntries(Object.keys(fields).map((key) => [key, row[key]]));
}

class FakeDb {
  codes = new Map<string, CodeRow>();
  orders = new Map<string, Order>();
  /** SQL de cada WHERE, en orden. */
  queries: Query[] = [];
  /** Cuántas veces se sumó o restó un uso a un código. */
  codeWrites = 0;
  locks = 0;
  lockedQueries: Query[] = [];

  addCode(code: string, over: Partial<CodeRow> = {}) {
    this.codes.set(code, {
      code,
      value: '1150.00',
      isActive: true,
      expiresAt: new Date('2027-12-31T06:00:00.000Z'),
      maxRedemptions: 1,
      timesRedeemed: 0,
      ...over,
    });
  }

  addOrder(id: string, over: Partial<Order> = {}): Order {
    const row = {
      id,
      number: `NUME-${id}`,
      customerEmail: 'ana@example.com',
      customerFirstName: 'Ana',
      customerLastName: null,
      status: 'pending',
      provider: 'mercadopago',
      currency: 'MXN',
      subtotalAmount: '1000.00',
      discountAmount: '450.00',
      totalAmount: '550.00',
      discountCode: SALDO,
      metadata: { paymentMode: 'production' },
      externalPaymentIntentId: null,
      cancelledAt: null,
      paidAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...over,
    } as unknown as Order;
    this.orders.set(id, row);
    return row;
  }

  /** Crea un pedido como lo hace el checkout: aparta el código en la misma transacción. */
  async checkout(id: string, input: { code: string; email: string; total?: string }) {
    return this.transaction(async (tx) => {
      const held = await holdGiftCodeForCheckout(tx, { code: input.code, email: input.email, now: NOW });
      if (held.status === 'held') {
        this.addOrder(id, {
          customerEmail: input.email,
          discountCode: input.code.toUpperCase(),
          totalAmount: input.total ?? '550.00',
          metadata: { paymentMode: 'production', giftCodeHold: held.hold },
        });
      }
      return held;
    });
  }

  order(id: string): Order {
    return this.orders.get(id)!;
  }

  transaction = async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const snapshot = structuredClone({ codes: [...this.codes], orders: [...this.orders] });
    try {
      return await fn(this.tx);
    } catch (err) {
      // Se revierte, como Postgres.
      this.codes = new Map(snapshot.codes);
      this.orders = new Map(snapshot.orders);
      throw err;
    }
  };

  private codeParam(query: Query): string | undefined {
    return query.params.find((p): p is string => typeof p === 'string' && this.codes.has(p));
  }

  private orderParam(query: Query): string | undefined {
    return query.params.find((p): p is string => typeof p === 'string' && this.orders.has(p));
  }

  private selectRows(table: unknown, query: Query, fields?: Record<string, unknown>) {
    if (table === discountCodes) {
      const row = this.codes.get(this.codeParam(query) ?? '');
      return row ? [pick(row, fields)] : [];
    }
    if (table === orders) {
      if (query.sql.includes(`'giftCodeHold'`)) {
        const code = query.params.at(-1);
        const holder = [...this.orders.values()].find(
          (o) =>
            (!query.sql.includes('"status" =') || o.status === query.params[0]) &&
            giftCodeHoldOf(o.metadata)?.code === code,
        );
        return holder ? [pick(holder as unknown as Record<string, unknown>, fields)] : [];
      }
      const row = this.orders.get(this.orderParam(query) ?? '');
      return row ? [pick(row as unknown as Record<string, unknown>, fields)] : [];
    }
    throw new Error('tabla inesperada');
  }

  private updateRows(table: unknown, values: Record<string, unknown>, query: Query) {
    if (table === discountCodes) {
      const row = this.codes.get(this.codeParam(query) ?? '');
      if (!row) return [];
      const change = values.timesRedeemed;
      if (!is(change, SQL)) throw new Error('se esperaba times_redeemed ± 1');
      const delta = render(change).sql.trim().endsWith('+ 1') ? 1 : -1;
      const sql = query.sql;
      const now = query.params.find((p): p is string => typeof p === 'string' && /^\d{4}-\d\d-\d\dT/.test(p));
      if (sql.includes('"is_active" =') && !row.isActive) return [];
      if (sql.includes('"expires_at" >') && row.expiresAt && row.expiresAt.getTime() <= new Date(now!).getTime()) return [];
      if (sql.includes('"times_redeemed" < coalesce') && row.timesRedeemed >= (row.maxRedemptions ?? 1)) return [];
      if (sql.includes('"times_redeemed" >') && row.timesRedeemed <= 0) return [];
      row.timesRedeemed += delta;
      this.codeWrites++;
      return [{ ...row }];
    }
    if (table === orders) {
      const row = this.orders.get(this.orderParam(query) ?? '');
      if (!row) return [];
      Object.assign(row, values);
      return [{ ...row }];
    }
    throw new Error('tabla inesperada');
  }

  get tx(): Tx {
    const self = this;
    const lazy = <R>(run: () => R) => ({
      then: (ok: (value: R) => unknown, fail?: (err: unknown) => unknown) =>
        Promise.resolve().then(run).then(ok, fail),
    });
    return {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: unknown) => ({
          where: (condition: SQL) => {
            const query = render(condition);
            self.queries.push(query);
            const run = () => self.selectRows(table, query, fields);
            const limited = {
              ...lazy(run),
              for: (mode: string) => {
                assert.equal(mode, 'update');
                self.locks++;
                self.lockedQueries.push(query);
                return lazy(run);
              },
            };
            return { ...limited, limit: () => limited };
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: (condition: SQL) => {
            const query = render(condition);
            self.queries.push(query);
            const run = () => self.updateRows(table, values, query);
            return {
              ...lazy(() => void run()),
              returning: async (fields?: Record<string, unknown>) =>
                run().map((row) => pick(row as Record<string, unknown>, fields)),
            };
          },
        }),
      }),
    } as unknown as Tx;
  }
}

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  db.addCode(SALDO);
  db.addCode(TARJETA, { value: '100.00' });
});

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
    assert.equal(held.status, 'held');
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
    db.addOrder('pagado', { status: 'paid', metadata: {} });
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

  it('el mismo cliente que reintenta se lleva el apartado al pedido nuevo, sin consumir otra vez', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    const retry = await db.checkout('b', { code: SALDO, email: ' ANA@example.com ' });
    assert.equal(retry.status, 'held');
    assert.equal(retry.status === 'held' && retry.transferredFrom, 'a');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    assert.equal(giftCodeHoldOf(db.order('a').metadata), null);
    assert.equal((db.order('a').metadata as { paymentMode?: string }).paymentMode, 'production');
    assert.ok(giftCodeHoldOf(db.order('b').metadata));
    assert.ok(db.locks > 0, 'el pedido anterior se bloquea antes de quitarle la marca');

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
    // La lectura bloqueada es la del pedido (FOR UPDATE), antes de restar el uso.
    const lockedRead = db.lockedQueries.at(-1)!;
    assert.match(lockedRead.sql, /"orders"\."id" = \$1/);
  });

  it('nunca deja los usos por debajo de cero', async () => {
    db.addOrder('a', { metadata: { giftCodeHold: { code: SALDO, heldAt: NOW.toISOString() } } });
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
    db.addOrder('viejo', { metadata: {} });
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
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('a'), { paymentId: 'mp-1', now: NOW }));
    assert.equal(outcome.kind, 'deliver');
    assert.equal(outcome.kind === 'deliver' && outcome.code, SALDO);
    assert.deepEqual(outcome.kind === 'deliver' && outcome.row, {
      value: '1150.00',
      expiresAt: new Date('2027-12-31T06:00:00.000Z'),
    });
    assert.equal(db.codeWrites, writes);
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    assert.equal(giftCodeSettlement(db.order('a')), 'reserved');
  });

  it('pedido viejo sin apartado: consume el código si sigue libre', async () => {
    db.addOrder('viejo', { metadata: {} });
    assert.equal(giftCodeSettlement(db.order('viejo')), 'consume');
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('viejo'), { now: NOW }));
    assert.equal(outcome.kind, 'deliver');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('pedido viejo con cobro y el código ya usado: queda retenido, sin entregar', async () => {
    db.addCode(SALDO, { timesRedeemed: 1 });
    db.addOrder('viejo', { metadata: { paymentMode: 'production' } });
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('viejo'), { paymentId: 'mp-9', now: LATER }));
    assert.equal(outcome.kind, 'held');
    const order = db.order('viejo');
    assert.equal(order.status, 'cancelled');
    assert.equal(order.externalPaymentIntentId, 'mp-9');
    assert.deepEqual(paymentHoldOf(order.metadata), {
      reason: 'gift-code-unavailable',
      code: SALDO,
      paymentId: 'mp-9',
      amount: '550.00',
      at: LATER.toISOString(),
      late: false,
    });
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
    // Un segundo aviso del mismo pago ya no lo procesa.
    assert.equal(acceptsPayment(order, { latePayment: true }), false);
  });

  it('pedido viejo en $0 con el código ya usado: se rechaza y no deja rastro', async () => {
    db.addCode(TARJETA, { timesRedeemed: 1 });
    db.addOrder('cero', { discountCode: TARJETA, totalAmount: '0.00', metadata: {} });
    await assert.rejects(
      db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('cero'), { now: NOW })),
      (err: unknown) => err instanceof GiftCodeAlreadyRedeemedError && err.message === GIFT_CODE_MESSAGES.used,
    );
    assert.equal(db.order('cero').status, 'pending');
  });

  it('pago tardío con el código libre: lo vuelve a apartar y se entrega', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await cancelPendingOrder(db, 'a', LATER);
    const order = db.order('a');
    assert.equal(acceptsPayment(order), false, 'sin latePayment un cancelado se ignora');
    assert.equal(acceptsPayment(order, { latePayment: true }), true);
    assert.equal(giftCodeSettlement(order), 'consume');
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, order, { paymentId: 'oxxo-1', now: LATER }));
    assert.equal(outcome.kind, 'deliver');
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('pago tardío con el código ya apartado por otro: queda retenido y avisa que llegó tarde', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com', total: '550.00' });
    await cancelPendingOrder(db, 'a', LATER);
    await db.checkout('b', { code: SALDO, email: 'beto@example.com' });
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('a'), { paymentId: 'oxxo-1', now: LATER }));
    assert.equal(outcome.kind, 'held');
    const order = db.order('a');
    assert.equal(order.status, 'cancelled');
    assert.equal(paymentHoldOf(order.metadata)?.late, true);
    assert.equal(paymentHoldOf(order.metadata)?.paymentId, 'oxxo-1');
    assert.equal(acceptsPayment(order, { latePayment: true }), false);
    // El pedido de Beto conserva su apartado.
    assert.ok(giftCodeHoldOf(db.order('b').metadata));
    assert.equal(db.codes.get(SALDO)!.timesRedeemed, 1);
  });

  it('el pedido que perdió el apartado (mismo cliente) y se paga después queda retenido', async () => {
    await db.checkout('a', { code: SALDO, email: 'ana@example.com' });
    await db.checkout('b', { code: SALDO, email: 'ana@example.com' });
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('a'), { paymentId: 'mp-2', now: NOW }));
    assert.equal(outcome.kind, 'held');
    assert.equal(paymentHoldOf(db.order('a').metadata)?.late, false);
  });

  it('un pedido sin tarjeta de regalo no toca ningún código', async () => {
    db.addOrder('normal', { discountCode: 'NAVIDAD15', metadata: {} });
    assert.equal(giftCodeSettlement(db.order('normal')), 'none');
    const outcome = await db.transaction((tx) => settleGiftCodeOnPayment(tx, db.order('normal'), { now: NOW }));
    assert.deepEqual(outcome, { kind: 'deliver', code: null, row: null });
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

  it('el aviso explica que se libera solo si no se paga', () => {
    assert.match(GIFT_HOLD_MESSAGES.held, /apartada en otro pedido/);
    assert.match(GIFT_HOLD_MESSAGES.held, /se libera sola en una hora/);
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

  it('ignora una marca de retención mal formada', () => {
    assert.equal(paymentHoldOf({ paymentHold: { reason: 'otra', code: SALDO, at: 'x' } }), null);
    assert.equal(paymentHoldOf({}), null);
  });
});

describe('aviso interno del pedido retenido', () => {
  it('dice que se cobró sin entregar, por qué y qué hacer', async () => {
    const { renderOrderHeldNotification } = await import('../lib/email-templates');
    const { subject, html } = renderOrderHeldNotification({
      number: 'NUME-EJEMPLO01',
      customerName: 'Ana',
      customerEmail: 'ana@example.com',
      customerPhone: null,
      currency: 'MXN',
      items: [{ name: 'Reporte', variantName: null, quantity: 1, totalAmount: '1000.00', type: 'digital' }],
      subtotalAmount: '1000.00',
      discountAmount: '450.00',
      discountCode: SALDO,
      shippingAmount: '0.00',
      taxAmount: '0.00',
      totalAmount: '550.00',
      requiresShipping: false,
      shippingMethod: null,
      shippingAddress: null,
      downloads: [],
      adminUrl: 'https://example.com/pedido',
      provider: 'mercadopago',
      isTest: false,
      requiresInvoice: false,
      paymentId: 'mp-123',
      latePayment: true,
    });
    assert.match(subject, /Pedido retenido NUME-EJEMPLO01/);
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(text, /se cobró \(\$550\.00 MXN\) pero no se entregó/);
    assert.match(text, /ya estaba cancelado/);
    assert.match(text, /reembolsar lo cobrado desde Mercado Pago \(pago mp-123 \) o entregar a mano/);
  });
});
