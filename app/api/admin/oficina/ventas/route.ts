import { NextResponse } from 'next/server';
import { rejectCrossSite } from '@/lib/request-guard';
import { currentAdminActor } from '@/lib/admin-auth';
import { PricingError } from '@/lib/pricing';
import { createOfficeOrder } from '@/lib/office/create-order';
import { OfficeOrderError, officeOrderSchema } from '@/lib/office/order-input';

export const runtime = 'nodejs';

/** Registra una venta de oficina (cuenta como venta y pasa por el fulfillment normal). */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req, { requireJson: true });
  if (blocked) return blocked;

  const actor = await currentAdminActor();
  if (!actor) return NextResponse.json({ error: 'Sesión de admin requerida.' }, { status: 401 });

  const parsed = officeOrderSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json(
      { error: first?.message ?? 'Datos inválidos.', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await createOfficeOrder(parsed.data, actor);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof OfficeOrderError || err instanceof PricingError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error('[oficina] no se pudo registrar la venta', err);
    return NextResponse.json(
      { error: 'No se pudo completar la venta. Revisa la bitácora y el pedido en Pedidos.' },
      { status: 500 },
    );
  }
}
