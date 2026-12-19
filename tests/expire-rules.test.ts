import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  CASH_GRACE_MS,
  abandonedOrdersOrderBy,
  abandonedOrdersWhere,
  expireCheckOf,
  mpPaymentsVerdict,
} from '../lib/payments/expire-rules';
import type { MpPaymentSummary } from '../lib/payments/mercadopago';

const NOW = new Date('2027-01-10T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

const payment = (over: Partial<MpPaymentSummary>): MpPaymentSummary => ({
  id: 1,
  status: 'pending',
  external_reference: 'pedido',
  transaction_amount: 550,
  currency_id: 'MXN',
  date_of_expiration: null,
  ...over,
});

describe('qué hacer con un pedido sin pago (Mercado Pago)', () => {
  it('pagado: se completa', () => {
    const approved = payment({ status: 'approved' });
    assert.deepEqual(mpPaymentsVerdict([payment({ status: 'rejected' }), approved], NOW), { verdict: 'paid', payment: approved });
  });

  it('sin pagos, o solo rechazados: abandonado', () => {
    assert.deepEqual(mpPaymentsVerdict([], NOW), { verdict: 'abandoned' });
    assert.deepEqual(mpPaymentsVerdict([payment({ status: 'rejected' })], NOW), { verdict: 'abandoned' });
  });

  it('ficha de OXXO vigente: espera hasta 48 horas después de que vence', () => {
    const expires = at(2 * HOUR);
    const result = mpPaymentsVerdict([payment({ payment_type_id: 'ticket', date_of_expiration: expires })], NOW);
    assert.equal(CASH_GRACE_MS, 48 * HOUR);
    assert.deepEqual(result, { verdict: 'waiting', until: new Date(Date.parse(expires) + CASH_GRACE_MS) });
  });

  it('ficha de OXXO vencida hace menos de 48 horas: todavía espera (aunque Mercado Pago ya la canceló)', () => {
    const vencida = payment({ status: 'cancelled', status_detail: 'expired', payment_type_id: 'ticket', date_of_expiration: at(-47 * HOUR) });
    assert.equal(mpPaymentsVerdict([vencida], NOW).verdict, 'waiting');
    const pending = payment({ payment_type_id: 'bank_transfer', date_of_expiration: at(-47 * HOUR) });
    assert.equal(mpPaymentsVerdict([pending], NOW).verdict, 'waiting');
  });

  it('ficha vencida hace más de 48 horas: abandonado', () => {
    const vieja = payment({ status: 'cancelled', status_detail: 'expired', payment_type_id: 'atm', date_of_expiration: at(-49 * HOUR) });
    assert.deepEqual(mpPaymentsVerdict([vieja], NOW), { verdict: 'abandoned' });
  });

  it('una tarjeta en revisión espera hasta su vencimiento, sin margen extra', () => {
    const review = payment({ status: 'in_process', payment_type_id: 'credit_card', date_of_expiration: at(-HOUR) });
    assert.deepEqual(mpPaymentsVerdict([review], NOW), { verdict: 'abandoned' });
    const open = payment({ status: 'in_process', payment_type_id: 'credit_card', date_of_expiration: null });
    assert.deepEqual(mpPaymentsVerdict([open], NOW), { verdict: 'waiting', until: null });
  });

  it('una tarjeta cancelada (no una ficha) no hace esperar', () => {
    const cancelled = payment({ status: 'cancelled', status_detail: 'expired', payment_type_id: 'credit_card', date_of_expiration: at(HOUR) });
    assert.deepEqual(mpPaymentsVerdict([cancelled], NOW), { verdict: 'abandoned' });
  });
});

describe('qué pedidos revisa el cron', () => {
  const dialect = new PgDialect();

  it('se salta los que esperan un pago y revisa primero los que llevan más tiempo sin revisarse', () => {
    const where = dialect.sqlToQuery(abandonedOrdersWhere(NOW));
    assert.match(where.sql, /"orders"\."status" = \$1/);
    assert.match(where.sql, /"orders"\."created_at" < \$2/);
    assert.match(where.sql, /IS DISTINCT FROM 'office'/);
    assert.match(where.sql, /coalesce\(\("orders"\."metadata"->'expireCheck'->>'waitUntil'\)::timestamptz, '-infinity'::timestamptz\) <= \$3::timestamptz/);
    assert.equal(where.params[0], 'pending');
    assert.equal(where.params[1], new Date(NOW.getTime() - HOUR).toISOString());
    assert.equal(where.params[2], NOW.toISOString());

    const order = dialect.sqlToQuery(abandonedOrdersOrderBy);
    assert.match(order.sql, /coalesce\(\("orders"\."metadata"->'expireCheck'->>'checkedAt'\)::timestamptz, "orders"\."created_at"\) asc/);
  });

  it('lee la última revisión guardada en el pedido', () => {
    assert.deepEqual(expireCheckOf({ expireCheck: { checkedAt: NOW.toISOString(), waitUntil: null } }), {
      checkedAt: NOW.toISOString(),
      waitUntil: null,
    });
    assert.equal(expireCheckOf({}), null);
    assert.equal(expireCheckOf(null), null);
  });
});
