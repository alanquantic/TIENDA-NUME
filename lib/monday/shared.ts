import type { Order, OrderItem } from '../db/schema';
import { toMinor } from '../money';
import { isTestPayment } from '../payments/test-payment';

export type MondayOrder = Pick<Order,
  'id' | 'number' | 'status' | 'paidAt' | 'currency' | 'customerFirstName' |
  'customerLastName' | 'customerEmail' | 'customerPhone' | 'shippingAddress' |
  'totalAmount' | 'shippingAmount' | 'metadata' | 'externalPaymentIntentId' | 'provider'
> & { customerBirthDate?: string | null };
export type MondayItem = Pick<OrderItem, 'productId' | 'variantName' | 'quantity' | 'totalAmount'> & {
  metadata?: unknown;
};
export type MondayColumns = Record<string, string | number | null | { index: number } | { ids: number[] } | { date: string } | { phone: string; countryShortName: string }>;
export type MondayPayload = { name: string; orderNumber: string; columns: MondayColumns };
export type MondayKind = 'agenda-2027' | 'agenda-2026' | 'numerathum' | 'libro' | 'arithmax' | 'course' | 'report';

export type MondayJob = {
  // Optional to keep previously queued Agenda 2027 jobs compatible.
  kind?: MondayKind;
  status: 'pending' | 'processing' | 'sent' | 'failed' | 'skipped';
  boardId: string;
  groupId: string;
  productId: string;
  attempts: number;
  queuedAt: string;
  nextAttemptAt?: string;
  startedAt?: string;
  claimId?: string;
  itemId?: string;
  sentAt?: string;
  error?: string;
  reason?: string;
};

export type MondayJobOptions = {
  boardId?: string; groupId?: string; productId?: string; syncTestOrders?: boolean;
};

export function initialProductJob(order: MondayOrder, items: MondayItem[], settings: {
  boardId: string; groupId: string; productId: string; kind: MondayKind; syncTestOrders?: boolean;
  /** Otras líneas que también van a este tablero (p. ej. paquetes de la agenda). */
  alsoMatches?: (item: MondayItem) => boolean;
}): MondayJob | null {
  const matches = (item: MondayItem) => item.productId === settings.productId || !!settings.alsoMatches?.(item);
  if (!items.some(matches)) return null;
  const isTest = isTestPayment(order);
  return {
    kind: settings.kind,
    status: isTest && !settings.syncTestOrders ? 'skipped' : 'pending',
    boardId: settings.boardId, groupId: settings.groupId, productId: settings.productId,
    attempts: 0, queuedAt: new Date().toISOString(),
    ...(isTest && !settings.syncTestOrders ? { reason: 'test-payment' } : {}),
  };
}

export function purchaseDate(paidAt: Date | string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(paidAt));
}

/** Allocate actual paid merchandise, excluding shipping, once across all items. */
export function productPaidMinor(order: MondayOrder, items: MondayItem[], productId: string): number {
  const shares = itemPaidSharesMinor(order, items);
  return items.reduce((sum, item, index) => sum + (item.productId === productId ? shares[index] : 0), 0);
}

/**
 * What was actually paid for each line (same order as `items`), after coupons
 * and without shipping. The shares add up exactly to the paid merchandise.
 */
export function itemPaidSharesMinor(order: MondayOrder, items: MondayItem[]): number[] {
  const paidMinor = toMinor(order.totalAmount) - toMinor(order.shippingAmount);
  const weights = items.map((item) => toMinor(item.totalAmount));
  const subtotal = weights.reduce((sum, amount) => sum + amount, 0);
  if (paidMinor < 0 || weights.some((amount) => amount < 0)) throw new Error('invalid-order-amounts');
  if (!subtotal) {
    if (paidMinor !== 0) throw new Error('invalid-order-subtotal');
    return items.map(() => 0);
  }
  const shares = weights.map((weight, index) => ({
    index,
    amount: Number(BigInt(paidMinor) * BigInt(weight) / BigInt(subtotal)),
    remainder: BigInt(paidMinor) * BigInt(weight) % BigInt(subtotal),
  }));
  const left = paidMinor - shares.reduce((sum, share) => sum + share.amount, 0);
  const ranked = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (let i = 0; i < left; i++) ranked[i].amount++;
  return shares.map((share) => share.amount);
}
