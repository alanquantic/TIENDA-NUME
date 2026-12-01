import { downloadEvents, type DownloadEvent } from '../protected-files';

// Resumen y filtros de la página "Descargas" del panel. Sin BD, para probarlos.

export type ProtectedGrantRow = {
  id: string;
  used: number;
  limit: number | null;
  createdAt: Date;
  fileName: string;
  productId: string;
  productName: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  itemMetadata: unknown;
};

export type GrantState = 'sin-descargar' | 'con-descargas' | 'en-el-limite';

export const GRANT_STATE_LABEL: Record<GrantState, string> = {
  'sin-descargar': 'Sin descargar',
  'con-descargas': 'Ya descargó',
  'en-el-limite': 'En el límite',
};

export function grantState(row: Pick<ProtectedGrantRow, 'used' | 'limit'>): GrantState {
  if (row.used === 0) return 'sin-descargar';
  return row.limit != null && row.used >= row.limit ? 'en-el-limite' : 'con-descargas';
}

export function customerName(row: Pick<ProtectedGrantRow, 'firstName' | 'lastName'>): string {
  return `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim();
}

/** Países distintos desde los que se bajó: varios puede significar que se compartió. */
export function grantCountries(events: DownloadEvent[]): string[] {
  return Array.from(new Set(events.map((event) => event.country).filter((c): c is string => !!c)));
}

export function eventsOf(row: ProtectedGrantRow): DownloadEvent[] {
  return downloadEvents(row.itemMetadata, row.id);
}

const normalize = (value: string) =>
  value.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}+/gu, '');

export function filterGrants(
  rows: ProtectedGrantRow[],
  filters: { q?: string; producto?: string; estado?: string },
): ProtectedGrantRow[] {
  const q = normalize(filters.q ?? '');
  return rows.filter(
    (row) =>
      (!filters.producto || row.productId === filters.producto) &&
      (!filters.estado || grantState(row) === filters.estado) &&
      (!q || normalize(`${row.email} ${row.orderNumber} ${customerName(row)}`).includes(q)),
  );
}

export function summarizeGrants(rows: ProtectedGrantRow[]) {
  return {
    copies: rows.length,
    downloads: rows.reduce((sum, row) => sum + row.used, 0),
    never: rows.filter((row) => grantState(row) === 'sin-descargar').length,
    atLimit: rows.filter((row) => grantState(row) === 'en-el-limite').length,
  };
}
