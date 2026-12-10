import { NextResponse } from 'next/server';
import { z } from 'zod';
import { currentAdminActor } from '@/lib/admin-auth';
import { retryOfficeOrder } from '@/lib/fulfillment';
import { rejectCrossSite } from '@/lib/request-guard';

export const runtime = 'nodejs';

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const actor = await currentAdminActor();
  if (!actor) return NextResponse.json({ error: 'Sesión de admin requerida.' }, { status: 401 });
  const id = z.uuid().safeParse(params.id);
  if (!id.success) return NextResponse.json({ error: 'Pedido no válido.' }, { status: 400 });
  try {
    const result = await retryOfficeOrder(id.data, actor);
    if (!result) return NextResponse.json({ error: 'El pedido no se puede reintentar.' }, { status: 409 });
    return NextResponse.json(result);
  } catch (error) {
    console.error('[oficina] falló el reintento del pedido', id.data, error);
    return NextResponse.json({ error: 'No se pudo completar el reintento.' }, { status: 500 });
  }
}
