// Foto de cada color, comprobada visualmente. Se reconoce por el inicio del
// nombre del archivo: al subirse (panel o migración) se le agrega un sufijo
// ("-1797…", "-a03903e8"), así que el nombre completo no sirve. Se prueban en
// orden: primero la versión WebP, luego la foto migrada original.
const COLOR_PHOTOS: Record<string, Record<string, readonly string[]>> = {
  'agenda-numerologica-2027': {
    amarilla: ['agenda-2027-amarilla-', 'whatsapp-image-2026-10-12-at-11-40-20-am-1-1791835150'],
    morada: ['agenda-2027-morada-', 'whatsapp-image-2026-10-12-at-11-40-20-am-1791835167'],
  },
};

function fileName(url: string): string {
  return url.split(/[?#]/)[0].split('/').pop() ?? '';
}

export function variantImage(slug: string, images: string[], attributes: Record<string, string>) {
  const color = attributes.color?.trim().toLowerCase();
  const stems = color ? COLOR_PHOTOS[slug]?.[color] : undefined;
  if (!stems) return null;
  for (const stem of stems) {
    const found = images.find((image) => fileName(image).startsWith(stem));
    if (found) return found;
  }
  return null;
}
