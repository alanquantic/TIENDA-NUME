// Datos de reporte que se guardan en orderItems.metadata.reports (los lee el
// fulfillment para mandar a generar). Compartido por el checkout en línea y las
// ventas de oficina del admin, para que ambos armen exactamente lo mismo.

import {
  reportsForSlug,
  AGENDA_2025_COLORS,
  type ReportEngine,
  type ReportKey,
} from './report-catalog';

/** Lo que se guarda en orderItems.metadata.reports (lo lee el fulfillment). */
export type ReportMetaOut = {
  key: ReportKey;
  kind: 'static' | 'generated';
  engine?: ReportEngine;
  label: string;
  variant?: string;
  person?: { name: string; birthDate: string };
  partner?: { name: string; birthDate: string } | null;
};

export type ReportPersonInput = { name: string; birthDate: string };

export type ReportInput = {
  variantId: string;
  reportKey: string;
  person: ReportPersonInput;
  partner?: ReportPersonInput | null;
};

/** Reporte generado al que le faltan datos (persona o pareja). */
export type MissingReportInput = { reportKey: ReportKey; label: string; field: 'person' | 'partner' };

/**
 * Deriva el color (variant) de un estático con versiones a partir de la variante
 * comprada. Preferimos `attributes.color`; si falta, se infiere del nombre.
 */
export function variantColor(
  attributes: Record<string, unknown>,
  variantName: string | null,
): string | undefined {
  const colors = AGENDA_2025_COLORS as readonly string[];
  const attr = attributes?.color;
  if (typeof attr === 'string' && colors.includes(attr)) return attr;
  const n = (variantName ?? '').toLowerCase();
  if (n.startsWith('mora')) return 'morado'; // "Morada" (sitio) → código "morado"
  if (colors.includes(n)) return n;
  return undefined;
}

/**
 * Reportes que entrega una línea del pedido. Un producto puede entregar varios
 * (membresías, kits, bundles). Los generados usan los datos capturados para
 * ESA variante + reporte; si faltan, se omiten y se informan en `missing`.
 */
export function buildReportMetas(
  line: {
    slug: string;
    variantId: string;
    variantName: string | null;
    variantAttributes: Record<string, unknown>;
  },
  reportInputs: ReportInput[],
): { metas: ReportMetaOut[]; missing: MissingReportInput[] } {
  const byKey = new Map(
    reportInputs
      .filter((r) => r.variantId === line.variantId)
      .map((r) => [r.reportKey, r]),
  );
  const missing: MissingReportInput[] = [];

  const metas = reportsForSlug(line.slug).flatMap((m): ReportMetaOut[] => {
    if (m.kind === 'static') {
      // PDF pre-hecho: sin person/partner. Agenda 2025 lleva `variant` (color).
      return [
        {
          key: m.report,
          kind: 'static' as const,
          engine: m.engine,
          label: m.label,
          ...(m.needsVariant
            ? { variant: variantColor(line.variantAttributes, line.variantName) }
            : {}),
        },
      ];
    }
    const reportInput = byKey.get(m.report);
    if (!reportInput) {
      missing.push({ reportKey: m.report, label: m.label, field: 'person' });
      return [];
    }
    if (m.needsPartner && !reportInput.partner) {
      missing.push({ reportKey: m.report, label: m.label, field: 'partner' });
    }
    return [
      {
        key: m.report,
        kind: 'generated' as const,
        engine: m.engine,
        label: m.label,
        person: reportInput.person,
        // Solo los que lo piden reciben pareja (los demás darían 422).
        partner: m.needsPartner ? (reportInput.partner ?? null) : null,
      },
    ];
  });

  return { metas, missing };
}
