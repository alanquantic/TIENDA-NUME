import { NextResponse } from 'next/server';
import { and, desc, eq, gte, inArray, isNotNull, not, sql } from 'drizzle-orm';

import { testOrderSql } from '@/lib/admin/order-kinds';
import { bestSellersOnSale, parseLimit, SALES_WINDOW_DAYS } from '@/lib/best-sellers';
import { db } from '@/lib/db';
import { orderItems, orders, productVariants, products } from '@/lib/db/schema';

export const runtime = 'nodejs';
// El precio depende de la hora exacta en que empieza y termina la oferta.
export const dynamic = 'force-dynamic';

/**
 * Productos más vendidos de los últimos 30 días que hoy están en oferta, con su
 * precio vigente. Cuentan los mismos pedidos que Métricas (cobrados y reales),
 * pero ordena por unidades: por importe ganarían siempre los cursos más caros.
 */
export async function GET(req: Request) {
  const limit = parseLimit(new URL(req.url).searchParams.get('limit'));
  const since = new Date(Date.now() - SALES_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  const sold = await db
    .select({ id: orderItems.productId })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        gte(orders.createdAt, since),
        inArray(orders.status, ['paid', 'fulfilled', 'partially_refunded']),
        not(testOrderSql),
        isNotNull(orderItems.productId),
      ),
    )
    .groupBy(orderItems.productId)
    .orderBy(
      desc(sql`sum(${orderItems.quantity})`),
      desc(sql`sum(${orderItems.totalAmount})`),
      orderItems.productId,
    );
  const ranking = sold.map((row) => row.id).filter((id): id is string => id !== null);

  const rows =
    ranking.length === 0
      ? []
      : await db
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
            stock: productVariants.stock,
            trackInventory: productVariants.trackInventory,
          })
          .from(products)
          .innerJoin(productVariants, eq(productVariants.productId, products.id))
          .where(and(eq(products.status, 'active'), inArray(products.id, ranking)));

  return NextResponse.json(
    { data: bestSellersOnSale(ranking, rows, limit) },
    { headers: { 'Cache-Control': 'public, s-maxage=60' } },
  );
}
