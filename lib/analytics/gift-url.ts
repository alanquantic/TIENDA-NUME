/**
 * El código de una tarjeta de regalo es al portador y viaja en la dirección:
 * /regalo/<código> al abrir el regalo y /checkout?regalo=<código> al canjearlo.
 * Esas direcciones no deben llegar a GA, Meta ni Clarity.
 *
 * Sin dependencias: lo usan el cliente y las pruebas.
 */
const GIFT_PATH = /^\/regalo\/.+/

/** La página de canje, sin el código: a la medición le basta saber que se abrió. */
export const GIFT_PATH_MASK = '/regalo/codigo'

export function maskGiftPath(pathname: string): string {
  return GIFT_PATH.test(pathname) ? GIFT_PATH_MASK : pathname
}

/** true si la dirección actual trae un código de regalo (en la ruta o en ?regalo=). */
export function carriesGiftCode(pathname: string, search = ''): boolean {
  return GIFT_PATH.test(pathname) || new URLSearchParams(search).has('regalo')
}
