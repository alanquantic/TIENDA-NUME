import { NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { downloadGrants } from '@/lib/db/schema';

export const runtime = 'nodejs';

const bodySchema = z.object({ action: z.literal('extra') });

/** Da una descarga más a un comprador (p. ej. si se le cortó o cambió de aparato). */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !z.string().uuid().safeParse(params.id).success) {
    return NextResponse.json({ error: 'Datos inválidos.' }, { status: 400 });
  }
  const [grant] = await db
    .update(downloadGrants)
    .set({ downloadLimit: sql`${downloadGrants.downloadLimit} + 1` })
    .where(eq(downloadGrants.id, params.id))
    .returning({ used: downloadGrants.downloadsUsed, limit: downloadGrants.downloadLimit });
  if (!grant) return NextResponse.json({ error: 'Descarga no encontrada.' }, { status: 404 });
  return NextResponse.json(grant);
}
