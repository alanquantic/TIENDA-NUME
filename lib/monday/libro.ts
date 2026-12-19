import { fromMinorToDecimalString, toMinor } from '../money';
import {
  initialProductJob, itemPaidSharesMinor, purchaseDate,
  type MondayOrder, type MondayItem, type MondayPayload, type MondayJobOptions,
} from './shared';
import { bundleAgendaShareMinor, bundleFor } from '../agenda-bundles';

export const LIBRO_PRODUCT_ID = '753b6bc0-2e2f-4f9a-a248-4e248dc6fe4f';
export const LIBRO_BOARD_ID = '18314877163';
export const LIBRO_GROUP_ID = 'new_group';
export const LIBRO_JOB_KEY = 'mondayLibro';

/** Paquete que incluye el libro (Agenda 2027 + libro). */
export function hasBundledLibro(item: MondayItem): boolean {
  return (bundleFor(item.productId)?.libros ?? 0) > 0;
}

export function initialLibroJob(order: MondayOrder, items: MondayItem[], options: MondayJobOptions = {}) {
  return initialProductJob(order, items, {
    productId: options.productId ?? LIBRO_PRODUCT_ID,
    boardId: options.boardId ?? LIBRO_BOARD_ID,
    groupId: options.groupId ?? LIBRO_GROUP_ID,
    kind: 'libro', syncTestOrders: options.syncTestOrders,
    alsoMatches: hasBundledLibro,
  });
}

function text(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === 'string' ? record[key].trim() : '';
}

export function buildLibroPayload(order: MondayOrder, items: MondayItem[], options: {
  productId?: string; postalColumnType?: string;
} = {}): MondayPayload {
  if (!['paid', 'fulfilled'].includes(order.status) || !order.paidAt) throw new Error('order-not-paid');
  if (order.currency.toUpperCase() !== 'MXN') throw new Error('libro-board-requires-mxn');
  const productId = options.productId ?? LIBRO_PRODUCT_ID;
  const books = items.filter((item) => item.productId === productId);
  const bundles = items.filter(hasBundledLibro);
  if (!books.length && !bundles.length) throw new Error('order-has-no-libro');
  let quantity = 0;
  for (const item of books) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error('invalid-libro-quantity');
    quantity += item.quantity;
  }
  for (const item of bundles) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error('invalid-libro-quantity');
    quantity += bundleFor(item.productId)!.libros * item.quantity;
  }
  // Lo cobrado por libros: sueltos completos y, del paquete, lo que no es de la agenda.
  const shares = itemPaidSharesMinor(order, items);
  const libroPaidMinor = items.reduce((sum, item, index) => {
    if (item.productId === productId) return sum + shares[index];
    if (hasBundledLibro(item)) return sum + shares[index] - bundleAgendaShareMinor(item.productId!, shares[index]);
    return sum;
  }, 0);
  const address = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const neighborhood = text(address, 'neighborhood');
  const exteriorNumber = text(address, 'exteriorNumber');
  let street = text(address, 'line1');
  const columns: MondayPayload['columns'] = {
    forma_compra2: { index: 16 }, // ALAN.
    text7: order.customerEmail,
    due_date: { date: purchaseDate(order.paidAt) },
    numbers: fromMinorToDecimalString(libroPaidMinor),
    // This board records the order's shipping charge, as does Agenda 2027.
    pago: fromMinorToDecimalString(toMinor(order.shippingAmount)),
    numbers9: quantity,
    texto: order.number,
    status3: null,
  };
  const postalCode = text(address, 'postalCode');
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
  if (phone) columns.phone = { phone, countryShortName: text(address, 'country').toUpperCase() || 'MX' };
  if (order.provider === 'paypal') columns.estado = { index: 7 };
  if (order.provider === 'mercadopago') columns.estado = { index: 8 };
  return {
    name: [order.customerFirstName, order.customerLastName].filter(Boolean).join(' ').trim() || order.customerEmail,
    orderNumber: order.number,
    columns,
  };
}
