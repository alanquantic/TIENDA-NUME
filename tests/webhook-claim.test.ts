import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { STALE_WEBHOOK_MS, claimWebhookEvent } from '../lib/payments/webhook-claim';

const NOW = new Date('2027-01-10T18:00:00.000Z');
const dialect = new PgDialect();

type Row = { id: string; eventId: string; status: 'pending' | 'processed' | 'failed'; receivedAt: Date; error: string | null };

/** `webhook_events` en memoria: inserta con id único y aplica el UPDATE condicionado como Postgres. */
function fakeWebhookDb() {
  const rows = new Map<string, Row>();
  let next = 1;
  const database = {
    insert: () => ({
      values: (values: { eventId: string }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (rows.has(values.eventId)) return [];
            const row: Row = { id: `row-${next++}`, eventId: values.eventId, status: 'pending', receivedAt: NOW, error: null };
            rows.set(values.eventId, row);
            return [{ id: row.id }];
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: Partial<Row>) => ({
        where: (condition: SQL) => ({
          returning: async () => {
            const query = dialect.sqlToQuery(condition);
            assert.match(query.sql, /"webhook_events"\."status" = \$\d or \("webhook_events"\."status" = \$\d and "webhook_events"\."received_at" < \$\d\)/);
            const eventId = query.params.find((p) => typeof p === 'string' && rows.has(p)) as string | undefined;
            const row = eventId ? rows.get(eventId) : undefined;
            const staleBefore = Date.parse(query.params.at(-1) as string);
            if (!row) return [];
            const reclaimable = row.status === 'failed' || (row.status === 'pending' && row.receivedAt.getTime() < staleBefore);
            if (!reclaimable) return [];
            Object.assign(row, values);
            return [{ id: row.id }];
          },
        }),
      }),
    }),
  };
  return { rows, database: database as unknown as Parameters<typeof claimWebhookEvent>[0] };
}

let fake: ReturnType<typeof fakeWebhookDb>;
beforeEach(() => {
  fake = fakeWebhookDb();
});

const claim = (eventId: string, now = NOW) =>
  claimWebhookEvent(fake.database, { provider: 'mercadopago', eventId, eventType: 'payment.approved', payload: {}, now });

describe('reintentos de avisos de pago', () => {
  it('un aviso nuevo se procesa; uno ya procesado es duplicado', async () => {
    const id = await claim('123:approved');
    assert.ok(id);
    fake.rows.get('123:approved')!.status = 'processed';
    assert.equal(await claim('123:approved'), null);
  });

  it('un aviso que terminó con error (500) se vuelve a procesar cuando Mercado Pago lo reintenta', async () => {
    const id = await claim('123:approved');
    Object.assign(fake.rows.get('123:approved')!, { status: 'failed', error: 'se cayó la base' });
    assert.equal(await claim('123:approved'), id);
    assert.equal(fake.rows.get('123:approved')!.status, 'pending');
    assert.equal(fake.rows.get('123:approved')!.error, null);
    // Mientras ese reintento lo procesa, otro igual es duplicado.
    assert.equal(await claim('123:approved'), null);
  });

  it('uno que se quedó a medias se retoma después de 10 minutos, no antes', async () => {
    const id = await claim('123:approved');
    assert.equal(STALE_WEBHOOK_MS, 10 * 60 * 1000);
    assert.equal(await claim('123:approved', new Date(NOW.getTime() + 5 * 60 * 1000)), null);
    assert.equal(await claim('123:approved', new Date(NOW.getTime() + 11 * 60 * 1000)), id);
  });
});
