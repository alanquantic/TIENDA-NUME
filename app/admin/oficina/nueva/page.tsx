import Link from 'next/link';
import { and, asc, eq } from 'drizzle-orm';
import { adminHref } from '@/lib/admin-path';
import { db } from '@/lib/db';
import { categories, products, productVariants } from '@/lib/db/schema';
import { effectivePrice } from '@/lib/sale-price';
import { reportsForSlug } from '@/lib/report-catalog';
import { groupForProduct } from '@/lib/product-groups';
import { OfficeOrderForm, type OfficeProductOption } from '@/components/admin/office-order-form';

export const dynamic = 'force-dynamic';

const GROUP_LABEL: Record<string, string> = {
  membership: 'Membresía',
  license: 'Licencia Arithmax',
  numerathum: 'Numerathum',
  'kit-primavera': 'Numerathum',
  'agenda-fisica-2026': 'Numerathum',
  certification: 'Certificación',
};

export default async function NewOfficeSale() {
  // Solo digitales: las ventas de oficina no generan envío.
  const rows = await db
    .select({
      productId: products.id,
      name: products.name,
      slug: products.slug,
      currency: products.currency,
      categorySlug: categories.slug,
      variantId: productVariants.id,
      variantName: productVariants.name,
      priceAmount: productVariants.priceAmount,
      salePriceAmount: productVariants.salePriceAmount,
      saleStartsAt: productVariants.saleStartsAt,
      saleEndsAt: productVariants.saleEndsAt,
      isDefault: productVariants.isDefault,
    })
    .from(products)
    .innerJoin(productVariants, eq(productVariants.productId, products.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .where(and(eq(products.status, 'active'), eq(products.type, 'digital')))
    .orderBy(asc(products.name), asc(productVariants.priceAmount));

  const byProduct = new Map<string, OfficeProductOption>();
  for (const row of rows) {
    let product = byProduct.get(row.productId);
    if (!product) {
      const group = groupForProduct(row.slug, row.categorySlug);
      const reports = reportsForSlug(row.slug);
      product = {
        id: row.productId,
        name: row.name,
        currency: row.currency,
        groupLabel: group ? GROUP_LABEL[group] ?? null : reports.length ? 'Reporte' : null,
        reports: reports
          .filter((r) => r.kind === 'generated')
          .map((r) => ({ key: r.report, label: r.label, needsPartner: r.needsPartner })),
        staticReports: reports.filter((r) => r.kind === 'static').map((r) => r.label),
        variants: [],
      };
      byProduct.set(row.productId, product);
    }
    product.variants.push({
      id: row.variantId,
      name: row.variantName,
      price: effectivePrice(row).priceAmount,
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Nueva venta de oficina</h1>
        <Link href={adminHref('/oficina')} className="text-sm hover:underline">
          ← Ventas de oficina
        </Link>
      </div>
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        La venta se registra como un pedido pagado: activa licencias, planes y membresías en su
        sistema, genera los reportes, se sube a Monday y cuenta en métricas. Cada sistema le manda al
        cliente sus accesos.
      </p>
      <OfficeOrderForm products={[...byProduct.values()]} />
    </div>
  );
}
