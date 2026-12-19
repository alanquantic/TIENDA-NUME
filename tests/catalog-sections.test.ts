import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupCatalogSections, isFeaturedSlug } from '../lib/catalog-sections';
import type { CatalogCard } from '../lib/queries';

function card(slug: string, categorySlug: string | null = null, categoryName: string | null = null): CatalogCard {
  return {
    id: slug,
    slug,
    name: slug,
    description: null,
    type: 'digital',
    image: null,
    currency: 'MXN',
    priceAmount: '1.00',
    regularPriceAmount: null,
    saleEndsAt: null,
    priceFrom: false,
    variantCount: 1,
    inStock: true,
    variantId: `${slug}-v`,
    maxStock: null,
    maxPerOrder: null,
    categorySlug,
    categoryName,
  };
}

describe('secciones del home', () => {
  it('la colección 2027 incluye la tarjeta de regalo de saldo', () => {
    assert.equal(isFeaturedSlug('tarjeta-de-regalo-numerologica'), true);
    assert.equal(isFeaturedSlug('tarjeta-de-regalo-agenda-2027'), true);
    assert.equal(isFeaturedSlug('agenda-numerologica-2027-fisica'), true);
    assert.equal(isFeaturedSlug('numerologia-en-el-amor'), false);
  });

  it('la tarjeta de saldo sale arriba y no en "Otros"', () => {
    const sections = groupCatalogSections(
      [
        card('agenda-numerologica-2027-fisica', 'agenda-numerologica', 'Agenda Numerológica'),
        card('tarjeta-de-regalo-agenda-2027', 'agenda-numerologica', 'Agenda Numerológica'),
        card('tarjeta-de-regalo-numerologica'),
        card('numerologia-en-el-amor', 'reportes-numerologicos', 'Reportes Numerológicos'),
        card('producto-sin-categoria'),
      ],
      [{ slug: 'agenda-numerologica' }, { slug: 'reportes-numerologicos' }],
    );
    assert.equal(sections[0].slug, 'coleccion-2027');
    assert.deepEqual(
      sections[0].items.map((item) => item.slug),
      ['agenda-numerologica-2027-fisica', 'tarjeta-de-regalo-agenda-2027', 'tarjeta-de-regalo-numerologica'],
    );
    const otros = sections.find((section) => section.slug === 'otros');
    assert.deepEqual(otros?.items.map((item) => item.slug), ['producto-sin-categoria']);
  });
});
