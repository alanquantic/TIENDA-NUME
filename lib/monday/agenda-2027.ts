import { fromMinorToDecimalString, toMinor } from '../money';
import {
  initialProductJob, itemPaidSharesMinor, purchaseDate,
  type MondayOrder, type MondayItem, type MondayPayload,
  type MondayJobOptions, type MondayJob, type MondayColumns,
} from './shared';
import { AGENDA_2027_PRODUCT_ID } from '../order-limits';
import { bundleAgendaColors, bundleAgendaShareMinor, bundleFor } from '../agenda-bundles';
export type { MondayJob, MondayColumns } from './shared';

// El ID vive en order-limits (lo usa también el carrito, del lado cliente).
export { AGENDA_2027_PRODUCT_ID };
export const AGENDA_2027_BOARD_ID = '18434858318';
export const AGENDA_2027_GROUP_ID = 'new_group'; // PREVENTA
export const AGENDA_2027_PDF_PRODUCT_ID = 'e8adb513-9e93-4fc0-b55d-ece91102dd7d';
export const MONDAY_JOB_KEY = 'mondayAgenda2027';

export type AgendaOrder = MondayOrder;
export type AgendaItem = MondayItem;
export type AgendaPayload = MondayPayload;

export function agendaItems(items: AgendaItem[], productId = AGENDA_2027_PRODUCT_ID) {
  return items.filter((item) => item.productId === productId);
}

/** Paquete con agendas 2027 (2 agendas, 3 agendas, agenda + libro). */
export function hasBundledAgendas(item: AgendaItem): boolean {
  return (bundleFor(item.productId)?.agendas ?? 0) > 0;
}

export function initialAgendaJob(order: AgendaOrder, items: AgendaItem[], options: MondayJobOptions = {}): MondayJob | null {
  return initialProductJob(order, items, {
    productId: options.productId ?? AGENDA_2027_PRODUCT_ID,
    boardId: options.boardId ?? AGENDA_2027_BOARD_ID,
    groupId: options.groupId ?? AGENDA_2027_GROUP_ID,
    kind: 'agenda-2027', syncTestOrders: options.syncTestOrders,
    alsoMatches: (item) => item.productId === AGENDA_2027_PDF_PRODUCT_ID || hasBundledAgendas(item),
  });
}

function text(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === 'string' ? record[key].trim() : '';
}

/** Build exclusively from the paid order and immutable order-item snapshots. */
export function buildAgenda2027Payload(order: AgendaOrder, items: AgendaItem[], options: {
  productId?: string; postalColumnType?: string;
} = {}): AgendaPayload {
  if (!['paid', 'fulfilled'].includes(order.status) || !order.paidAt) throw new Error('order-not-paid');
  if (order.currency.toUpperCase() !== 'MXN') throw new Error('agenda-board-requires-mxn');
  const productId = options.productId ?? AGENDA_2027_PRODUCT_ID;
  const agendas = agendaItems(items, productId);
  const bundles = items.filter(hasBundledAgendas);
  const pdfs = agendaItems(items, AGENDA_2027_PDF_PRODUCT_ID);
  const hasPhysicalAgendas = agendas.length > 0 || bundles.length > 0;
  if (!hasPhysicalAgendas && !pdfs.length) throw new Error('order-has-no-agenda-2027');
  let pdfQuantity = 0;
  for (const item of pdfs) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error('invalid-agenda-quantity');
    pdfQuantity += item.quantity;
  }
  let dark = 0;
  let light = 0;
  for (const item of agendas) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error('invalid-agenda-quantity');
    const color = item.variantName?.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (color === 'morada') dark += item.quantity;
    else if (color === 'amarilla') light += item.quantity;
    else throw new Error('unknown-agenda-color');
  }
  // Paquetes: cada unidad trae sus agendas con los colores de la opción elegida.
  for (const item of bundles) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error('invalid-agenda-quantity');
    const colors = bundleAgendaColors(item.productId!, item.variantName);
    dark += colors.morada * item.quantity;
    light += colors.amarilla * item.quantity;
  }
  // Incluye los PDF y solo la parte de agendas de cada paquete.
  const shares = itemPaidSharesMinor(order, items);
  const agendaPaidMinor = items.reduce((sum, item, index) => {
    if (item.productId === productId || item.productId === AGENDA_2027_PDF_PRODUCT_ID) return sum + shares[index];
    if (hasBundledAgendas(item)) return sum + bundleAgendaShareMinor(item.productId!, shares[index]);
    return sum;
  }, 0);
  const address = (hasPhysicalAgendas ? order.shippingAddress ?? {} : {}) as Record<string, unknown>;
  const country = text(address, 'country').toUpperCase() || 'MX';
  const postalCode = text(address, 'postalCode');
  const neighborhood = text(address, 'neighborhood');
  const exteriorNumber = text(address, 'exteriorNumber');
  let street = text(address, 'line1');
  const columns: MondayColumns = {
    forma_compra2: { index: 16 },
    text7: order.customerEmail,
    due_date: { date: purchaseDate(order.paidAt) },
    numbers: fromMinorToDecimalString(agendaPaidMinor),
    // El tablero cuenta ejemplares físicos en CANTIDAD y en sus columnas de color.
    ...(hasPhysicalAgendas ? {
      pago: fromMinorToDecimalString(toMinor(order.shippingAmount)),
      numbers9: dark + light,
      numbers_2: dark,
      numbers_3: light,
    } : {}),
    texto: order.number,
    // Explicitly empty; never mark a new purchase as shipped or delivered.
    status3: null,
  };
  if (postalCode) {
    if (options.postalColumnType === 'text') columns.dup__of_municipio_delegaci_n = postalCode;
    else street = [street, `CP: ${postalCode}`].filter(Boolean).join(' · ');
  }
  if (street) columns.calle = street;
  // Older orders stored neighborhood and interior together in line2.
  const colonia = neighborhood || (exteriorNumber ? '' : text(address, 'line2'));
  if (colonia) columns.colonia = colonia;
  const numbers = [
    exteriorNumber,
    (exteriorNumber || neighborhood) ? text(address, 'line2') : '',
  ].filter(Boolean).join(' · ');
  if (numbers) columns.n____n__int = numbers;
  if (text(address, 'crossStreets')) columns.dup__of_estado = text(address, 'crossStreets');
  if (text(address, 'city')) columns.municipio_delegaci_n7 = text(address, 'city');
  if (text(address, 'state')) columns.estado31 = text(address, 'state');
  const phone = order.customerPhone?.trim() || text(address, 'phone');
  if (phone) columns.phone = { phone, countryShortName: country };
  if (order.provider === 'paypal') columns.estado = { index: 7 };
  // Mercado Pago offers several payment methods. Do not falsely label all as cards.
  const customer = [order.customerFirstName, order.customerLastName].filter(Boolean).join(' ').trim() || order.customerEmail;
  return {
    name: pdfQuantity ? `${customer} · Agenda PDF ×${pdfQuantity}` : customer,
    orderNumber: order.number,
    columns,
  };
}
