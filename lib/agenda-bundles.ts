/**
 * Paquetes de la Agenda 2027 física (diciembre de 2026):
 *  - Agenda + libro ........ $1,149 (por separado $1,448)
 *  - 2 agendas ............. $1,590 (por separado $1,998)
 *  - 3 agendas ............. $2,190 (por separado $2,997)
 *
 * Cada paquete es un producto propio (por ID: el slug se puede editar en el
 * admin). El color de cada agenda sale de la opción elegida ("2 moradas",
 * "1 morada + 1 amarilla", "Morada"…), y así llegan a los tableros de Monday
 * de la Agenda 2027 y del Libro como si se hubieran comprado sueltos.
 *
 * Reglas acordadas con Alan el 10 dic 2026: no aceptan cupones, pagan el mismo
 * envío que una agenda y se venden hasta el 31 de diciembre de 2026.
 */

export const AGENDA_LIBRO_BUNDLE_ID = '53f8e982-824f-4497-ad63-ecf839525406';
export const AGENDAS_2_BUNDLE_ID = '409466ab-ae8f-45e2-8d74-90a488100193';
export const AGENDAS_3_BUNDLE_ID = 'bffd796d-dd16-4874-9908-899b60e242ed';

export type AgendaBundle = { agendas: number; libros: number };

export const AGENDA_BUNDLES: Readonly<Record<string, AgendaBundle>> = {
  [AGENDA_LIBRO_BUNDLE_ID]: { agendas: 1, libros: 1 },
  [AGENDAS_2_BUNDLE_ID]: { agendas: 2, libros: 0 },
  [AGENDAS_3_BUNDLE_ID]: { agendas: 3, libros: 0 },
};

export const AGENDA_BUNDLE_IDS: readonly string[] = Object.keys(AGENDA_BUNDLES);

/** Fin de la venta: 00:00 del 1 de enero de 2027, hora de la Ciudad de México. */
export const AGENDA_BUNDLES_END_AT = '2027-01-01T00:00:00-06:00';

/**
 * El cron que los pasa a borrador solo actúa en la primera semana después del
 * fin: si alguien vuelve a activarlos para otra campaña, el 1 de enero de 2028
 * no los apaga.
 */
const CLOSE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function shouldCloseAgendaBundles(now: Date = new Date()): boolean {
  const end = Date.parse(AGENDA_BUNDLES_END_AT);
  return now.getTime() >= end && now.getTime() < end + CLOSE_WINDOW_MS;
}

/**
 * Precios regulares con los que se reparte lo cobrado por "Agenda + libro"
 * entre el tablero de la agenda y el del libro (proporcional, en centavos).
 */
export const AGENDA_LIST_PRICE_MINOR = 99_900;
export const LIBRO_LIST_PRICE_MINOR = 44_900;

export function bundleFor(productId: string | null | undefined): AgendaBundle | null {
  return (productId && AGENDA_BUNDLES[productId]) || null;
}

export type AgendaColors = { morada: number; amarilla: number };

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function countColor(text: string, stem: string): number {
  let total = 0;
  for (const match of text.matchAll(new RegExp(`(?:(\\d+)\\s*)?${stem}[ao]s?\\b`, 'g'))) {
    total += match[1] ? Number(match[1]) : 1;
  }
  return total;
}

/**
 * Colores de las agendas de UNA unidad del paquete, según la opción comprada.
 * Si la opción no cuadra con el número de agendas del paquete, falla: el envío
 * a Monday queda en reintento en vez de anotar una cantidad equivocada.
 */
export function bundleAgendaColors(productId: string, variantName: string | null | undefined): AgendaColors {
  const bundle = bundleFor(productId);
  if (!bundle) throw new Error('not-an-agenda-bundle');
  const text = normalize(variantName ?? '');
  const colors = { morada: countColor(text, 'morad'), amarilla: countColor(text, 'amarill') };
  if (colors.morada + colors.amarilla !== bundle.agendas) throw new Error('unknown-bundle-colors');
  return colors;
}

/**
 * Parte de lo cobrado por una línea de paquete que corresponde a las agendas;
 * el resto es del libro. Suma exacta: agendas + libro = lo cobrado.
 */
export function bundleAgendaShareMinor(productId: string, paidMinor: number): number {
  const bundle = bundleFor(productId);
  if (!bundle) throw new Error('not-an-agenda-bundle');
  const agendaWeight = bundle.agendas * AGENDA_LIST_PRICE_MINOR;
  const total = agendaWeight + bundle.libros * LIBRO_LIST_PRICE_MINOR;
  return Number((BigInt(paidMinor) * BigInt(agendaWeight)) / BigInt(total));
}
