/**
 * Base falsa para probar el apartado, la retención y la desactivación de
 * tarjetas de regalo sin Postgres: `discount_codes` y `orders` en memoria.
 *
 * Las condiciones reales de Drizzle se traducen a SQL y solo se aplican las
 * que el código de verdad escribió (activo, vigencia, usos, estado del
 * pedido…), así que una condición que falte en el código hace fallar la prueba.
 * No modela bloqueos de fila: los `FOR UPDATE` solo se cuentan.
 */

import assert from 'node:assert/strict';
import { PgDialect } from 'drizzle-orm/pg-core';
import { is, SQL } from 'drizzle-orm';
import { discountCodes, orders, type Order } from '../../lib/db/schema';
import { holdGiftCodeForCheckout, isHoldableCode, type Tx } from '../../lib/gift-hold';

export const NOW = new Date('2027-01-10T18:00:00.000Z');

const dialect = new PgDialect();

export type CodeRow = {
  code: string;
  value: string;
  isActive: boolean;
  expiresAt: Date | null;
  maxRedemptions: number | null;
  timesRedeemed: number;
};

export type Query = { sql: string; params: unknown[] };

function render(condition: SQL | undefined): Query {
  return condition ? dialect.sqlToQuery(condition) : { sql: '', params: [] };
}

function pick<T extends Record<string, unknown>>(row: T, fields?: Record<string, unknown>) {
  if (!fields) return { ...row };
  return Object.fromEntries(Object.keys(fields).map((key) => [key, row[key]]));
}

const ORDER_STATUSES = new Set(['pending', 'paid', 'fulfilled', 'cancelled', 'refunded', 'partially_refunded']);

export class FakeDb {
  codes = new Map<string, CodeRow>();
  orders = new Map<string, Order>();
  /** SQL de cada WHERE, en orden. */
  queries: Query[] = [];
  /** Cuántas veces se cambió un código (usos o activo). */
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
      discountCode: null,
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
  async checkout(id: string, input: { code: string; email: string; total?: string; now?: Date }) {
    return this.transaction(async (tx) => {
      const held = await holdGiftCodeForCheckout(tx, {
        code: input.code,
        email: input.email,
        order: { id, number: `NUME-${id}` },
        now: input.now ?? NOW,
      });
      if (held.status === 'held') {
        this.addOrder(id, {
          customerEmail: input.email,
          discountCode: input.code.trim().toUpperCase(),
          totalAmount: input.total ?? '550.00',
          metadata: {
            paymentMode: 'production',
            giftCodeHold: held.hold,
            ...(held.transfer ? { giftHoldTransfers: [held.transfer] } : {}),
          },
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
    return query.params.find((p): p is string => typeof p === 'string' && this.codes.has(p))
      ?? query.params.find((p): p is string => typeof p === 'string' && isHoldableCode(p));
  }

  private orderParam(query: Query): string | undefined {
    return query.params.find((p): p is string => typeof p === 'string' && this.orders.has(p));
  }

  private excluded(query: Query): string | undefined {
    return query.sql.includes('"id" <>') ? this.orderParam(query) : undefined;
  }

  private selectRows(table: unknown, query: Query, fields?: Record<string, unknown>) {
    if (table === discountCodes) {
      const row = this.codes.get(this.codeParam(query) ?? '');
      return row ? [pick(row, fields)] : [];
    }
    if (table === orders) {
      const all = [...this.orders.values()];
      const exclude = this.excluded(query);
      let found: Order | undefined;
      if (query.sql.includes(`'giftCodeHold'`)) {
        const code = this.codeParam(query);
        assert.match(query.sql, /"orders"\."status" = \$\d/);
        found = all.find(
          (o) =>
            o.status === 'pending' &&
            o.id !== exclude &&
            (o.metadata as { giftCodeHold?: { code?: string } } | null)?.giftCodeHold?.code === code,
        );
      } else if (query.sql.includes('"discount_code" =')) {
        const code = this.codeParam(query);
        const statuses = query.params.filter((p): p is string => typeof p === 'string' && ORDER_STATUSES.has(p));
        found = all.find((o) => o.discountCode === code && statuses.includes(o.status) && o.id !== exclude);
      } else {
        found = this.orders.get(this.orderParam(query) ?? '');
      }
      return found ? [pick(found as unknown as Record<string, unknown>, fields)] : [];
    }
    throw new Error('tabla inesperada');
  }

  private updateRows(table: unknown, values: Record<string, unknown>, query: Query) {
    if (table === discountCodes) {
      const row = this.codes.get(this.codeParam(query) ?? '');
      if (!row) return [];
      const sql = query.sql;
      const now = query.params.find((p): p is string => typeof p === 'string' && /^\d{4}-\d\d-\d\dT/.test(p));
      if (sql.includes('"is_active" =') && !row.isActive) return [];
      if (sql.includes('"expires_at" >') && row.expiresAt && row.expiresAt.getTime() <= new Date(now!).getTime()) return [];
      if (sql.includes('"times_redeemed" < coalesce') && row.timesRedeemed >= (row.maxRedemptions ?? 1)) return [];
      if (sql.includes('"times_redeemed" >') && row.timesRedeemed <= 0) return [];
      if ('timesRedeemed' in values) {
        const change = values.timesRedeemed;
        if (!is(change, SQL)) throw new Error('se esperaba times_redeemed ± 1');
        row.timesRedeemed += render(change).sql.trim().endsWith('+ 1') ? 1 : -1;
      }
      if ('isActive' in values) row.isActive = values.isActive as boolean;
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
