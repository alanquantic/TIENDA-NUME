import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';

import { db } from '@/lib/db';
import { productVariants, products } from '@/lib/db/schema';
import { livePrices, parseIds } from '@/lib/live-prices';

export const runtime = 'nodejs';
// Sin caché de CDN: una oferta empieza y termina a una hora exacta. Quien lo
// consume (la API de nume) guarda la respuesta un minuto.
export const dynamic = 'force-dynamic';

/** Precio vigente de los productos publicados. Los que no existen o no están a la venta no vienen. */
export async function GET(req: Request) {
  const ids = parseIds(new URL(req.url).searchParams.getAll('ids'));
  if (ids.length === 0) {
    return NextResponse.json({ error: 'Falta ids.' }, { status: 400 });
  }

  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      name: products.name,
      currency: products.currency,
      priceAmount: productVariants.priceAmount,
      salePriceAmount: productVariants.salePriceAmount,
      saleStartsAt: productVariants.saleStartsAt,
      saleEndsAt: productVariants.saleEndsAt,
      isDefault: productVariants.isDefault,
    })
    .from(products)
    .innerJoin(productVariants, eq(productVariants.productId, products.id))
    .where(and(eq(products.status, 'active'), inArray(products.id, ids)));

  return NextResponse.json({ data: livePrices(rows) }, { headers: { 'Cache-Control': 'no-store' } });
}
