// Sistemas externos que reciben las ventas de oficina, y sus rutas. Puro (sin
// red ni BD) para poder testearlo; el transporte vive en `access-api.ts`.
//
// Cada sistema expone tres rutas bajo una URL base:
//   <base>/purchase        → alta o renovación (mismo payload que la compra en línea)
//   <base>/resend-access   → reenviar accesos
//   <base>/account-lookup  → consultar la cuenta
//
//   ARITHMAX_OFFICE_API_URL=https://arithmax-backend-production.up.railway.app/webhooks/store/office
//   NUMERATHUM_OFFICE_API_URL=https://numerathum.numerologia-cotidiana.com/api/webhooks/store-office
//   MEMBERSHIP_OFFICE_API_URL=https://api-nume-production.up.railway.app/api/v1/webhooks/store/office
//
// Se firman con el mismo STORE_WEBHOOK_SECRET que la compra en línea.

import type { ExternalHookKind } from '../external-purchase';

export type OfficeSystem = 'arithmax' | 'numerathum' | 'membresias';
// trial-discount: la tienda pregunta si el código de una prueba de Numerathum vale (lib/numerathum-trial-discount.ts).
export type OfficeOperation = 'purchase' | 'resend-access' | 'account-lookup' | 'trial-discount';

export const OFFICE_SYSTEMS: OfficeSystem[] = ['arithmax', 'numerathum', 'membresias'];

export const OFFICE_SYSTEM_LABEL: Record<OfficeSystem, string> = {
  arithmax: 'Arithmax (licencias)',
  numerathum: 'Numerathum',
  membresias: 'Membresías',
};

export const OFFICE_SYSTEM_ENV: Record<OfficeSystem, string> = {
  arithmax: 'ARITHMAX_OFFICE_API_URL',
  numerathum: 'NUMERATHUM_OFFICE_API_URL',
  membresias: 'MEMBERSHIP_OFFICE_API_URL',
};

/** `kind` que se manda en reenvío/consulta (el que el receptor espera). */
export const OFFICE_SYSTEM_KIND: Record<OfficeSystem, ExternalHookKind> = {
  arithmax: 'license',
  numerathum: 'numerathum',
  membresias: 'membership',
};

/** Qué sistema recibe cada grupo (Kit Primavera y Agenda física van a Numerathum). */
export function officeSystemFor(kind: ExternalHookKind): OfficeSystem {
  switch (kind) {
    case 'license':
      return 'arithmax';
    case 'membership':
      return 'membresias';
    case 'numerathum':
    case 'kit-primavera':
    case 'agenda-fisica-2026':
      return 'numerathum';
  }
}

export function isOfficeSystem(value: unknown): value is OfficeSystem {
  return typeof value === 'string' && (OFFICE_SYSTEMS as string[]).includes(value);
}

/** URL completa de una operación, o null si el sistema no está configurado. */
export function officeUrl(
  system: OfficeSystem,
  operation: OfficeOperation,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const base = env[OFFICE_SYSTEM_ENV[system]]?.trim().replace(/\/+$/, '');
  return base ? `${base}/${operation}` : null;
}
