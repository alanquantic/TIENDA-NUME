import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { variantImage } from '../lib/variant-image';
import { buildMetaCatalogItems, type CatalogProduct } from '../lib/meta-catalog';

const CDN = 'https://cdn.tienda.numerologia-cotidiana.com/tienda/images';
const SLUG = 'agenda-numerologica-2027';

// Galería tal como quedó tras la migración (con sufijo en cada nombre).
const migrated = [
  `${CDN}/migrados/whatsapp-image-2026-10-12-at-11-40-19-am-1791835143-a03903e8.jpg`,
  `${CDN}/migrados/whatsapp-image-2026-10-12-at-11-40-20-am-1-1791835150-4dc1cb75.jpg`,
  `${CDN}/migrados/whatsapp-image-2026-10-12-at-11-40-20-am-1791835167-7041e188.jpg`,
];

// Galería de Navidad: foto de temporada primero y las fotos en WebP subidas desde el panel.
const webp = [
  `${CDN}/navidad-2027-dos-agendas-1797700000000.webp`,
  `${CDN}/navidad-2027-agenda-amarilla-1797700000001.webp`,
  `${CDN}/agenda-2027-dos-portadas-1797700000002.webp`,
  `${CDN}/agenda-2027-amarilla-1797700000003.webp`,
  `${CDN}/agenda-2027-morada-1797700000004.webp`,
];

describe('foto de cada color de la agenda', () => {
  it('encuentra la foto migrada aunque traiga sufijo', () => {
    assert.equal(variantImage(SLUG, migrated, { color: 'Amarilla' }), migrated[1]);
    assert.equal(variantImage(SLUG, migrated, { color: 'morada' }), migrated[2]);
  });

  it('encuentra la versión WebP y no confunde la foto navideña con la del color', () => {
    assert.equal(variantImage(SLUG, webp, { color: 'Amarilla' }), webp[3]);
    assert.equal(variantImage(SLUG, webp, { color: 'Morada' }), webp[4]);
  });

  it('prefiere la WebP si la galería trae las dos versiones', () => {
    assert.equal(variantImage(SLUG, [...migrated, ...webp], { color: 'Amarilla' }), webp[3]);
  });

  it('ignora la query de la URL', () => {
    const withQuery = [`${webp[4]}?v=2`];
    assert.equal(variantImage(SLUG, withQuery, { color: 'Morada' }), withQuery[0]);
  });

  it('sin color, otro producto o una foto que ya no está: null', () => {
    assert.equal(variantImage(SLUG, webp, {}), null);
    assert.equal(variantImage(SLUG, webp, { color: 'Verde' }), null);
    assert.equal(variantImage('paquete-2-agendas-2027', webp, { color: 'Morada' }), null);
    assert.equal(variantImage(SLUG, [webp[0]], { color: 'Morada' }), null);
  });

  it('el catálogo de Meta pone la foto del color primero y en JPG', () => {
    const product = {
      id: 'agenda',
      slug: SLUG,
      name: 'Agenda Numerológica 2027',
      shortDescription: 'Agenda',
      description: null,
      type: 'physical',
      currency: 'MXN',
      images: webp,
      categoryName: 'Agendas',
      variants: [
        {
          id: 'v-amarilla',
          name: 'Amarilla',
          sku: null,
          stock: 0,
          trackInventory: false,
          priceAmount: '999.00',
          salePriceAmount: null,
          saleStartsAt: null,
          saleEndsAt: null,
          attributes: { color: 'Amarilla' },
          isDefault: true,
        },
      ],
    } as unknown as CatalogProduct;
    const [item] = buildMetaCatalogItems([product], { appUrl: 'https://tienda.numerologia-cotidiana.com' });
    assert.ok(item, 'el artículo existe');
    assert.match(item.image_link, /^https:\/\/tienda\.numerologia-cotidiana\.com\/feeds\/imagen\.jpg\?src=/);
    assert.ok(decodeURIComponent(item.image_link).endsWith(webp[3]));
  });
});
