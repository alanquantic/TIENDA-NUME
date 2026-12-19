import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  getAgendaUpsellTarget,
  getProductBySlug,
  listProducts,
  listCategories,
} from '@/lib/queries';
import { isPreviousAgenda } from '@/lib/agenda-upsell';
import { AddToCart, type VariantOption } from '@/components/add-to-cart';
import { ProductViewTracker } from '@/components/analytics/product-view-tracker';
import { ProductGallery } from '@/components/product-gallery';
import { ProductImageSelection } from '@/components/product-image-selection';
import { variantImage } from '@/lib/variant-image';
import { ProductTrust } from '@/components/product-trust';
import { SaleCountdown } from '@/components/sale-countdown';
import { getAvailablePaymentMethods } from '@/lib/payments/settings';
import { ProductDescription } from '@/components/product-description';
import { ArithmaxLicenseDetails } from '@/components/arithmax-license-details';
import { ProductRecommendations } from '@/components/product-recommendations';
import { discountPercent, effectivePrice } from '@/lib/sale-price';
import { effectiveMaxPerOrder } from '@/lib/order-limits';
import { GIFT_AGENDA_SLUG, GIFT_CODE_EXPIRES_LABEL } from '@/lib/gift-code';
import {
  GIFT_BALANCE_BONUS_PCT,
  GIFT_BALANCE_BONUS_UNTIL_LABEL,
  GIFT_BALANCE_SLUG,
  GIFT_BALANCE_VALID_MONTHS,
  giftBalanceBonusActive,
  giftCardsMaxPerOrder,
} from '@/lib/gift-balance';
import { giftPairOffer } from '@/lib/navidad';
import { formatDecimal, formatMoney } from '@/lib/money';
import { readVariationAttributes } from '@/lib/variations';
import { PriceWithSale, SaleBadge, formatSaleEnd } from '@/components/sale-price';
import { isAdminAuthed } from '@/lib/admin-auth';
import { adminHref } from '@/lib/admin-path';
import { NUMERATHUM_PLANS, NUMERATHUM_SCREENSHOTS } from '@/lib/numerathum-plans';
import { config } from '@/lib/config';
import { catalogImages, metaImageUrl, productMetaTags } from '@/lib/meta-catalog';
import {
  jsonLdString,
  metaDescription,
  productBreadcrumbJsonLd,
  productJsonLd,
} from '@/lib/seo';

export const dynamic = 'force-dynamic';

const DESCRIPTION_HIGHLIGHTS_BY_SLUG: Record<string, readonly string[]> = {
  'reporte-la-herida-que-sano-con-mi-pareja': [
    '¡todos los números de su Pináculo de Pareja!',
  ],
  'reporte-nuestro-antidoto-de-pareja': [
    '¡todos los números de su Pináculo de Pareja!',
  ],
  'reporte-nuestra-personalidad-de-pareja': [
    '¡todos los números de su Pináculo de Pareja!',
  ],
  'reporte-numerologia-de-pareja': [
    '¡todos los números de su Pináculo de Pareja!',
  ],
  'reporte-ano-personal-de-la-pareja-2026': [
    '¡todos los números de su Pináculo de Pareja!',
  ],
  'reporte-el-amor-segun-tu-ano-personal': [
    'Numerología Cotidiana.',
    'Conoce las claves y las tendencias futuras en el amor.',
  ],
  'libro-numerologia-cotidiana': [
    'Numerología Cotidiana',
    'de Laura L. Rodríguez.',
    'los números no determinan, sino que orientan',
  ],
  'agenda-numerologica-2026-digital-pdf': [
    'La Agenda Numerológica 2026 Digital PDF',
    'brújula diaria',
    'Numerología del Tiempo',
    'planear con conciencia.',
    'Año Universal 1',
    'línea energética',
    'tránsitos numerológicos',
    'Número Personal',
    'Año Personal',
    'horóscopos por Año Personal',
    'enero a diciembre',
    'cada mes',
    'Pináculo Mensual, Energía Semanal y Mensajes Diarios',
  ],
  'planeador-numerologico-2026-digital-pdf': [
    'Planeador Numerológico 2026 Digital PDF',
    'cada día del 2026',
    'Año Universal 1',
    'cada mes, semana y día',
  ],
  'numerathum-oraculo-365-agenda-numerologica-2026-digital-pdf': [
    'Numerathum',
    '4 dimensiones:',
    'calendario con mensajes diarios plenamente personalizados,',
    'Ve como funciona aquí -->',
    'ADEMÁS INCLUYE LA AGENDA NUMEROLÓGICA 2026 DIGITAL PDF',
    'La Agenda Numerológica 2026 Digital PDF',
    'brújula diaria',
    'Numerología del Tiempo',
    'planear con conciencia.',
    'Año Universal 1',
    'línea energética',
    'tránsitos numerológicos',
    'Número Personal',
    'Año Personal',
    'horóscopos por Año Personal',
    'enero a diciembre',
    'cada mes',
    'Pináculo Mensual, Energía Semanal y Mensajes Diarios',
  ],
  'kit-primavera': [
    'Alinea tu energía y planifica tu 2026 con el exclusivo Kit Primavera.',
    '$799',
  ],
  'agenda-numerologica-2026-fisica': [
    'La Agenda Numerológica 2026',
    'brújula diaria',
    'Numerología del Tiempo',
    'planear con conciencia',
    'Año Universal 1',
    'línea energética',
    'tránsitos numerológicos',
    'Número Personal',
    'Año Personal',
    'horóscopos por Año Personal',
    'enero a diciembre',
    'cada mes',
    'Pináculo Mensual, Energía Semanal y Mensajes Diarios',
  ],
};

const DESCRIPTION_SUBTITLES_BY_SLUG: Record<string, readonly string[]> = {
  'libro-numerologia-cotidiana': [
    '¿Qué encontrarás en este libro?',
  ],
  'kit-primavera': ['¿Qué incluye?'],
  'reporte-semestral-2026': [
    '¿Qué incluye?',
    '¿Cómo se entrega?',
    '¿Tienes dudas?',
  ],
};

const DESCRIPTION_ITALICS_BY_SLUG: Record<string, readonly string[]> = {
  'libro-numerologia-cotidiana': [
    'Numerología Cotidiana',
  ],
  'agenda-numerologica-2026-digital-pdf': [
    'Numerología Cotidiana',
    'No hay devoluciones en este artículo al tratarse de contenido digital descargable',
  ],
  'planeador-numerologico-2026-digital-pdf': [
    'un calendario con mensajes escritos',
    'No hay devoluciones en este artículo al tratarse de contenido digital descargable',
  ],
  'numerathum-oraculo-365-agenda-numerologica-2026-digital-pdf': [
    'Numerología Cotidiana',
    'no “genérica”.',
    'No hay devoluciones en este artículo al tratarse de contenido digital descargable',
  ],
};

function getDisplayDescription(slug: string, description: string) {
  if (slug === 'agenda-numerologica-2026-fisica') {
    return description.replace(
      /^[^\S\n]*(?:[•\-*✅]\s*)?RECIBE\s+EN\s+LA\s+COMPRA\s+DE\s+LA\s+AGENDA\s+1\s+MES\s+GRATIS\s+DE\s+NUMERATHUM[^\n]*(?:\n|$)/gim,
      '',
    );
  }

  if (slug === 'certificacion-completa-numerologia') {
    return description
      .replace(/^Incluye:\s*/m, '🎁 ¿Qué incluye?\n')
      .replace(/^(MÓDULO\s+[1-6](?:\s+.*)?)$/gm, '§ $1');
  }

  if (slug === 'libro-numerologia-cotidiana') {
    const nestedItems = [
      'Pináculos',
      'Número de destino',
      'Esencia',
      'Karma',
      'Misión',
      'Personalidad y Sombra',
      'Etapas de realización',
    ];

    return nestedItems.reduce(
      (text, item) => text.replace(`• ${item}`, `◦ ${item}`),
      description,
    );
  }

  if (slug === 'reporte-semestral-2026') {
    return description
      .replace(/^¿Qué incluye\?$/m, '📋 ¿Qué incluye?')
      .replace(/^\?\s+¿Cómo se entrega\?$/m, '📥 ¿Cómo se entrega?')
      .replace(/^\?\s+¿Tienes dudas\?$/m, '💬 ¿Tienes dudas?');
  }

  if (slug === 'reporte-numerologia-de-pareja') {
    return description
      .replace(/^• La herida que sanas/m, '1. La herida que sanas')
      .replace(/^• Número de la Pareja/m, '2. Número de la Pareja')
      .replace(/^• El Número de Vida Pasada/m, '3. El Número de Vida Pasada')
      .replace(/^• El Número de la Personalidad/m, '4. El Número de la Personalidad')
      .replace(/^•\s+/gm, '◦ ');
  }

  if (slug === 'kit-primavera') {
    return description.replace(/Kit Primavera\.\s+\?\s+/, 'Kit Primavera. ');
  }

  if (slug === 'numerathum-oraculo-365-agenda-numerologica-2026-digital-pdf') {
    return description.replace(/\bEl\s+La Agenda/, 'La Agenda');
  }

  if (slug === 'taller-numerologia-de-parejas') {
    return description
      .replace(/^\?\s+¿Qué tipo de relación/m, '💞 ¿Qué tipo de relación')
      .replace(/^\?\s+¿Qué incluye este taller\?/m, '🎁 ¿Qué incluye este taller?')
      .replace(/^\?\s+Temario:/m, '📚 Temario:')
      .replace(/^\?\s+(¿Quién es mi maestro\?)/m, '🔹 $1')
      .replace(/^\?\s+(¿Qué vengo a sanar a través de esta relación\?)/m, '🔹 $1')
      .replace(/^\?\s+(¿Cuál es nuestro antídoto\?)/m, '🔹 $1')
      .replace(/^\?\s+(¿Cómo nos perciben los demás\?)/m, '🔹 $1')
      .replace(/^\?\ufe0f?\s+Formato:/m, '💻 Formato:')
      .replace(/^\?\s+Impartido por:/m, '👩‍🏫 Impartido por:')
      .replace(/\s+\?✨$/m, ' ❤️✨');
  }

  if (slug === 'taller-numerologia-de-las-casas-y-los-espacios') {
    return description
      .replace(/casa\?\s+\?\?\s+Descubre/, 'casa? 🏡✨ Descubre')
      .replace(/Taller de Numerología de Casas y los Espacios\.\s+\?$/m, 'Taller de Numerología de Casas y los Espacios. 🌿')
      .replace(/Maestra de los Números!\s+\?\?$/m, 'Maestra de los Números! 👩‍🏫🔢')
      .replace(/^Que Incluye:/m, '🎁 ¿Qué incluye?')
      .replace(/^\?MANUAL DEL TALLER/m, '📘 MANUAL DEL TALLER')
      .replace(/^\?FORMATOS DE TRABAJO/m, '📝 FORMATOS DE TRABAJO')
      .replace(/^\?ACCESO A LA PRESENTACIÓN DEL MÓDULO/m, '📊 ACCESO A LA PRESENTACIÓN DEL MÓDULO')
      .replace(/^\?ACTIVIDADES RECOMENDADAS/m, '✅ ACTIVIDADES RECOMENDADAS')
      .replace(/^\?CLASES PREGRABADAS/m, '🎥 CLASES PREGRABADAS')
      .replace(/^\?\s*ACCESO AL TALLER/m, '🔐 ACCESO AL TALLER')
      .replace(/^\?NO INCLUYE ACOMPAÑAMIENTO/m, '⚠️ NO INCLUYE ACOMPAÑAMIENTO')
      .replace(/^\?\s+/gm, '🔹 ');
  }

  if (slug === 'diseno-de-nombres-con-numerologia') {
    return description
      .replace(/^\?Requisitos:/m, '📋 Requisitos:')
      .replace(/^-\s*/gm, '• ')
      .replace(/^Este curso es pregrabado\./m, '🎥 Este curso es pregrabado.')
      .replace(/^Impartido por:/m, '👩‍🏫 Impartido por:')
      .replace(/^Incluye:/m, '🎁 Incluye:')
      .replace(/^\?MANUAL DEL TALLER/m, '📘 MANUAL DEL TALLER')
      .replace(/^\?FORMATOS DE TRABAJO/m, '📝 FORMATOS DE TRABAJO')
      .replace(/^\?ACCESO A LA PRESENTACIÓN DEL MÓDULO/m, '📊 ACCESO A LA PRESENTACIÓN DEL MÓDULO')
      .replace(/^\?ACTIVIDADES RECOMENDADAS/m, '✅ ACTIVIDADES RECOMENDADAS')
      .replace(/^\?CLASES PREGRABADAS/m, '🎥 CLASES PREGRABADAS')
      .replace(/^\?MÁS DE 30 HORAS DE CONTENIDO/m, '⏱️ MÁS DE 30 HORAS DE CONTENIDO')
      .replace(/^\?\s*ACCESO AL TALLER/m, '🔐 ACCESO AL TALLER')
      .replace(/^\?NO INCLUYE ACOMPAÑAMIENTO/m, '⚠️ NO INCLUYE ACOMPAÑAMIENTO');
  }

  if (slug === 'combo-niveles-1-2-3-y-4-pregrabados') {
    return description
      .replace(/^\?+\u200d?\?*\s+Imparte:/m, '👩‍🏫 Imparte:')
      .replace(/^\?\s+Actividades,/m, '📝 Actividades,')
      .replace(/^Que incluye$/m, '🎁 ¿Qué incluye?');
  }

  if (slug.startsWith('modulo-')) {
    return description
      .replace(/^\?+\u200d?\?*\s+Imparte:/m, '👩‍🏫 Imparte:')
      .replace(/^\?\s+Actividades,/m, '📝 Actividades,')
      .replace(/^Requisitos:/m, '📋 Requisitos:')
      .replace(/^(?:Incluye:|Qu[eé] incluye:?)$/mi, '🎁 ¿Qué incluye?');
  }

  return description;
}

const STATUS_LABEL = { draft: 'borrador', archived: 'archivado', active: 'activo' } as const;

/**
 * Producto publicado, o —solo para administradores con sesión y 2FA— uno en
 * borrador/archivado como vista previa. La sesión se revisa únicamente cuando
 * el producto no está activo, así la página pública no paga esa consulta.
 */
async function loadProduct(slug: string) {
  const data = await getProductBySlug(slug);
  if (data) return { ...data, preview: false };
  if (!(await isAdminAuthed())) return null;
  const unpublished = await getProductBySlug(slug, { includeUnpublished: true });
  return unpublished ? { ...unpublished, preview: true } : null;
}

export async function generateMetadata({
  params,
}: {
  params: { slug: string };
}): Promise<Metadata> {
  const data = await loadProduct(params.slug);
  if (!data) return { title: 'Producto no encontrado' };
  if (data.preview) {
    return { title: `Vista previa: ${data.product.name}`, robots: { index: false, follow: false } };
  }
  const { product } = data;
  // Descripción corta (~155 caracteres) para Google y redes; antes se mandaba
  // el texto completo con la lista de beneficios.
  const description =
    metaDescription(product.shortDescription) ||
    metaDescription(product.description ? getDisplayDescription(product.slug, product.description) : null) ||
    undefined;
  const path = `/productos/${product.slug}`;
  // WhatsApp y Facebook no siempre muestran WebP al compartir: se mandan en JPG
  // con el mismo convertidor del catálogo de Meta (JPG/PNG pasan tal cual).
  const images = catalogImages(product, config.appUrl)
    .slice(0, 4)
    .map((url) => metaImageUrl(url, config.appUrl));
  return {
    title: product.name,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      url: path,
      title: product.name,
      ...(description ? { description } : {}),
      ...(images.length > 0 ? { images: images.map((url) => ({ url, alt: product.name })) } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title: product.name,
      ...(description ? { description } : {}),
      ...(images.length > 0 ? { images: [images[0]] } : {}),
    },
  };
}

export default async function ProductPage({ params }: { params: { slug: string } }) {
  const data = await loadProduct(params.slug);
  if (!data) notFound();

  const { product, variants, preview } = data;
  const isNumerathumPlan = NUMERATHUM_PLANS.some((plan) => plan.slug === product.slug);
  const images = [...new Set([
    ...((product.images as string[]) ?? []),
    ...(isNumerathumPlan ? NUMERATHUM_SCREENSHOTS : []),
  ])];
  // Precio vigente de cada variante (oferta si está dentro de sus fechas).
  const pricedVariants = variants.map((v) => ({ variant: v, price: effectivePrice(v) }));
  const fromPrice = pricedVariants.reduce<(typeof pricedVariants)[number]['price'] | null>(
    (min, { price }) =>
      !min || parseFloat(price.priceAmount) < parseFloat(min.priceAmount) ? price : min,
    null,
  );

  const variationAttributes = readVariationAttributes(product.metadata, variants);
  const pricesDiffer = new Set(pricedVariants.map(({ price }) => price.priceAmount)).size > 1;

  const variantOptions: VariantOption[] = pricedVariants.map(({ variant: v, price }) => ({
    id: v.id,
    image: variantImage(product.slug, images, (v.attributes as Record<string, string>) ?? {}),
    name: v.name,
    attributes: (v.attributes as Record<string, string>) ?? {},
    priceAmount: price.priceAmount,
    regularPriceAmount: price.regularPriceAmount,
    stock: v.stock,
    trackInventory: v.trackInventory,
  }));

  const [related, categories, upsellTarget, paymentMethods] = await Promise.all([
    listProducts(),
    listCategories(),
    getAgendaUpsellTarget(),
    getAvailablePaymentMethods(),
  ]);
  const category = categories.find((c) => c.id === product.categoryId) ?? null;
  const categorySlug = category?.slug ?? null;
  // Datos estructurados (resultados enriquecidos de Google: precio, disponibilidad, imagen).
  const structuredData = preview
    ? null
    : jsonLdString([
        productJsonLd(
          {
            slug: product.slug,
            name: product.name,
            description: product.description ? getDisplayDescription(product.slug, product.description) : null,
            shortDescription: product.shortDescription,
            type: product.type,
            currency: product.currency,
            images: product.images,
            categoryName: category?.name ?? null,
          },
          variants,
          { appUrl: config.appUrl },
        ),
        productBreadcrumbJsonLd(product, config.appUrl),
      ]);
  // Microdatos de Meta (product:*): precio regular + oferta de la variante que
  // el pixel reporta en ViewContent (la primera), igual que el feed.
  const metaProductTags = preview || !variants[0] ? [] : productMetaTags(product, variants[0]);
  const annualVariant = categorySlug === 'planes-numerathum'
    ? pricedVariants.find(({ variant }) => {
        const attributes = (variant.attributes ?? {}) as Record<string, unknown>;
        const period = String(attributes.vigencia ?? variant.name ?? '')
          .normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
        return /\b(anual|12 meses|1 ano)\b/.test(period);
      })
    : undefined;
  const displayPrice = annualVariant?.price ?? fromPrice;
  const saleEndText = displayPrice?.onSale ? formatSaleEnd(displayPrice.saleEndsAt) : null;
  // Solo las agendas anteriores invitan a la 2027 al agregarlas al carrito.
  const upsell = isPreviousAgenda(product.slug, categorySlug) ? upsellTarget : null;
  // "¿Otra para regalar?": la Agenda 2027 sugiere el paquete de 2 mientras esté a la venta.
  const giftPair = preview ? null : giftPairOffer(product.id, related);
  const defaultVariant = variantOptions[0];
  const gaItem = defaultVariant
    ? {
        item_id: defaultVariant.id,
        item_name: product.name,
        item_variant: variantOptions.length > 1 ? defaultVariant.name : undefined,
        item_category: product.type === 'digital' ? 'digital' : 'physical',
        price: parseFloat(defaultVariant.priceAmount) || 0,
        quantity: 1,
        currency: product.currency,
      }
    : null;

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 pt-10 pb-[calc(8rem+env(safe-area-inset-bottom))]">
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      {metaProductTags.map(([property, content]) => (
        <meta key={property} property={property} content={content} />
      ))}
      {preview && (
        <div
          role="status"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--primary)/0.25)] bg-[hsl(var(--primary-soft))] px-4 py-3 text-sm text-[hsl(var(--primary))]"
        >
          <p>
            <strong>Vista previa</strong> · Este producto está en {STATUS_LABEL[product.status]}. Solo
            lo ven los administradores y no se puede comprar.
          </p>
          <Link href={adminHref(`/productos/${product.id}/editar`)} className="font-medium underline underline-offset-4">
            Editar producto
          </Link>
        </div>
      )}
      {gaItem && !preview ? (
        <ProductViewTracker
          item={gaItem}
          currency={product.currency}
          value={gaItem.price ?? 0}
        />
      ) : null}
      {/* Abre con la portada de la galería (p. ej. la foto de temporada); al
          elegir un color se muestra la foto de ese color. */}
      <ProductImageSelection key={product.id} initialImage={images[0] ?? variantOptions[0]?.image ?? null}>
      <div className="grid gap-10 md:grid-cols-2">
        <ProductGallery images={images} name={product.name} fit={categorySlug === 'planes-numerathum' ? 'contain' : 'cover'} />

        <div>
          <span className="text-xs uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
            {product.slug === GIFT_AGENDA_SLUG || product.slug === GIFT_BALANCE_SLUG
              ? 'Tarjeta de regalo'
              : product.type === 'digital'
                ? 'Producto digital'
                : 'Producto físico'}
          </span>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">{product.name}</h1>
          {displayPrice?.onSale && (
            <SaleBadge percent={discountPercent(displayPrice)} className="mt-3" />
          )}
          <p className="mt-3 text-2xl font-semibold">
            {pricesDiffer && !annualVariant && (
              <span className="mr-2 text-base font-normal text-[hsl(var(--muted-foreground))]">
                Desde
              </span>
            )}
            <PriceWithSale
              shippingExtra={product.type === 'physical'}
              priceAmount={displayPrice?.priceAmount ?? '0'}
              regularPriceAmount={displayPrice?.regularPriceAmount ?? null}
              currency={product.currency}
            />
          </p>
          {saleEndText && displayPrice?.saleEndsAt && (
            <div>
              <SaleCountdown
                endsAt={displayPrice.saleEndsAt}
                className="mt-3 inline-flex flex-col gap-3 rounded-lg border border-[hsl(var(--primary)/0.2)] bg-[hsl(var(--primary-soft))] px-3 py-3"
              >
                <p className="text-sm font-bold text-[hsl(var(--primary))]">{saleEndText}</p>
              </SaleCountdown>
            </div>
          )}

          {product.shortDescription?.trim() && (
            <p className="mt-5 whitespace-pre-line text-[hsl(var(--muted-foreground))]">
              {product.shortDescription.trim()}
            </p>
          )}

          {categorySlug === 'planes-numerathum' && (
            <div className="mt-5 space-y-3">
              {product.description && (
                <p className="text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
                  {getDisplayDescription(product.slug, product.description).split(/\n\s*\n|\n/)[0]}
                </p>
              )}
              <a
                href="https://numerathum.numerologia-cotidiana.com/universal"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block rounded-sm text-lg font-bold text-navbar underline decoration-2 underline-offset-4 hover:decoration-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-navbar"
              >
                Conoce Numerathum Universal
              </a>
            </div>
          )}

          <div className="mt-8">
            <AddToCart
              key={product.id}
              productId={product.id}
              slug={product.slug}
              name={product.name}
              type={product.type}
              image={images[0] ?? null}
              currency={product.currency}
              variants={variantOptions}
              maxPerOrder={giftCardsMaxPerOrder(
                product.slug,
                effectiveMaxPerOrder(product.type, product.maxPerOrder, product.id),
              )}
              attributes={variationAttributes}
              upsell={upsell}
              previewOnly={preview}
            />
          </div>

          {giftPair && (
            <aside
              aria-label="Paquete de 2 agendas"
              className="mt-5 rounded-xl border border-[hsl(var(--primary))]/30 bg-[hsl(var(--primary-soft))]/60 p-4"
            >
              <p className="text-base font-bold text-[hsl(var(--primary))]">¿Otra para regalar?</p>
              <p className="mt-1 text-base leading-relaxed text-[hsl(var(--foreground))]/85">
                Llévate dos agendas por{' '}
                <strong>{formatDecimal(giftPair.priceAmount, giftPair.currency)}</strong> (
                {formatMoney(giftPair.eachMinor, giftPair.currency)} cada una), con un solo envío.
                Tú eliges el color de cada una.
              </p>
              <Link
                href={giftPair.href}
                className="mt-2 inline-block font-semibold text-[hsl(var(--primary))] underline decoration-2 underline-offset-4 hover:decoration-4"
              >
                Ver el paquete de 2 agendas →
              </Link>
            </aside>
          )}

          <ProductTrust type={product.type} paymentMethods={paymentMethods.map(({ method, label }) => ({ method, label }))} />

          {product.slug === GIFT_AGENDA_SLUG && (
            <div className="mt-6 space-y-2 text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
              <p>
                Al pagar verás en pantalla y recibirás por correo tu <strong>código de regalo</strong>,
                el enlace para canjearlo y el enlace para crear una postal con tu mensaje.
              </p>
              <p>
                Quien reciba el regalo elige el color de su agenda y escribe su domicilio: la agenda y
                su envío estándar a México ya van incluidos. Cada código se usa una sola vez y se
                puede canjear hasta el {GIFT_CODE_EXPIRES_LABEL}. No aplican cupones.
              </p>
            </div>
          )}

          {product.slug === GIFT_BALANCE_SLUG && (
            <div className="mt-6 space-y-2 text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
              {giftBalanceBonusActive() && (
                <p className="text-base text-[hsl(var(--foreground))]">
                  🎁 <strong>Te bonificamos un {GIFT_BALANCE_BONUS_PCT} % más de saldo</strong> en
                  compras hasta el {GIFT_BALANCE_BONUS_UNTIL_LABEL}: por $1,000 recibes $1,150 para
                  gastar en la tienda.
                </p>
              )}
              <p>
                Al pagar verás en pantalla y recibirás por correo un <strong>código de saldo</strong>{' '}
                por cada tarjeta. Quien lo reciba lo escribe en el campo de cupón al pagar.
              </p>
              <p>
                Sirve para cualquier producto excepto la Agenda 2027 (física o digital), los
                paquetes, el libro y otras tarjetas de regalo; el envío se paga aparte. Cada código se
                usa una sola vez: si la compra usa menos que el saldo, lo que sobra llega en un código
                nuevo. Vigencia de {GIFT_BALANCE_VALID_MONTHS} meses desde la compra. No aplican
                cupones.
              </p>
            </div>
          )}

          {product.type === 'digital' &&
            product.slug !== GIFT_AGENDA_SLUG &&
            product.slug !== GIFT_BALANCE_SLUG &&
            (['licencia-software-arithmax-3-anos', 'licencia-software-arithmax-1-ano'].includes(
              product.slug,
            ) ? (
              <div className="mt-6 space-y-1 text-base leading-relaxed text-[hsl(var(--foreground))]/85">
                <p>
                  ARITHMAX 3.0 — Evolución mayor del software numerológico (ahora en la nube)
                </p>
                <p>
                  Tras completar más de 40 mejoras y refactorizaciones, presentamos{' '}
                  <strong className="font-bold text-[hsl(var(--primary))]">ARITHMAX 3.0:</strong>{' '}
                  una versión renovada de punta a punta, enfocada en{' '}
                  <strong className="font-bold text-[hsl(var(--primary))]">velocidad,</strong>{' '}
                  <strong className="font-bold text-[hsl(var(--primary))]">
                    seguridad, facilidad de uso y nuevas capacidades de análisis y archivo.
                  </strong>
                </p>
              </div>
            ) : (
              <p className="mt-6 text-sm text-[hsl(var(--muted-foreground))]">
                Recibirás un enlace de descarga por correo tras la compra.
              </p>
            ))}
        </div>
      </div>

      </ProductImageSelection>

      {product.description && (
        <div className="mt-12 max-w-3xl">
          <div className="mb-6 flex items-center gap-3 border-b border-[hsl(var(--primary)/0.18)] pb-3">
            <span
              aria-hidden="true"
              className="h-8 w-1.5 rounded-full bg-gradient-brand"
            />
            <h2 className="text-2xl font-bold tracking-tight text-[hsl(var(--primary))]">
              Descripción
            </h2>
          </div>
          <ProductDescription
            text={getDisplayDescription(product.slug, product.description)}
            highlightTerms={DESCRIPTION_HIGHLIGHTS_BY_SLUG[product.slug]}
            italicTerms={DESCRIPTION_ITALICS_BY_SLUG[product.slug]}
            subtitleTerms={DESCRIPTION_SUBTITLES_BY_SLUG[product.slug]}
          />
          {['licencia-software-arithmax-3-anos', 'licencia-software-arithmax-1-ano'].includes(
            product.slug,
          ) && <ArithmaxLicenseDetails />}
        </div>
      )}

      <ProductRecommendations
        catalog={related}
        currentSlug={product.slug}
        currentCategory={categorySlug}
        upsell={upsellTarget}
      />
    </div>
  );
}
