/**
 * Un producto sin variaciones tiene una sola variante llamada "Default"
 * (ver lib/admin-product-variants.ts). Ese nombre es interno: no se guarda en
 * los pedidos ni se le muestra a nadie.
 */
export const DEFAULT_VARIANT_NAME = 'Default';

/** Nombre de la variante para pedidos y pantallas: null si es la variante única. */
export function visibleVariantName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  return trimmed && trimmed !== DEFAULT_VARIANT_NAME ? trimmed : null;
}
