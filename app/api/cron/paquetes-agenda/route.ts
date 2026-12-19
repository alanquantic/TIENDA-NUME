import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { products } from '@/lib/db/schema';
import { AGENDA_BUNDLE_IDS, shouldCloseAgendaBundles } from '@/lib/agenda-bundles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Corrida única (Vercel Cron, ver vercel.json): a las 00:00 del 1 de enero de
 * 2027 (Ciudad de México) pasa a borrador los paquetes de la Agenda 2027. Su
 * precio de paquete ya vence a esa hora; así además dejan de mostrarse. Fuera
 * de la primera semana de 2027 no hace nada, y repetirla no cambia nada.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret && process.env.VERCEL_ENV) {
    console.error('[cron] CRON_SECRET no está configurado; se rechaza la corrida.');
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }
  if (secret && !safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }

  if (!shouldCloseAgendaBundles()) {
    return NextResponse.json({ ok: true, actualizado: 0, nota: 'fuera de la fecha de cierre' });
  }

  const closed = await db
    .update(products)
    .set({ status: 'draft', updatedAt: new Date() })
    .where(and(inArray(products.id, [...AGENDA_BUNDLE_IDS]), eq(products.status, 'active')))
    .returning({ slug: products.slug });
  console.log(`[cron] Paquetes de la Agenda 2027 pasados a borrador: ${closed.length}.`);
  return NextResponse.json({ ok: true, actualizado: closed.length, paquetes: closed.map((p) => p.slug) });
}
