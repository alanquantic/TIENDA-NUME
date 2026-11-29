import { isSha256 } from './analytics/meta-ids';

/** Campos del comprador que se recuerdan, siempre en SHA-256. */
export const IDENTITY_KEYS = ['em', 'ph', 'fn', 'ln', 'ct', 'st', 'zp', 'country'] as const;
export type HashedIdentity = Partial<Record<(typeof IDENTITY_KEYS)[number], string>>;

/** Formato de la cookie: em.<sha256>~ph.<sha256>… Lo que no sea SHA-256 se descarta. */
export function parseIdentity(raw: string | null | undefined): HashedIdentity {
  const out: HashedIdentity = {};
  for (const part of (raw ?? '').split('~')) {
    const [key, value] = part.split('.');
    const known = IDENTITY_KEYS.find((k) => k === key);
    if (known && isSha256(value)) out[known] = value;
  }
  return out;
}

/**
 * Completa los datos de ahora con los recordados, solo si son de la misma
 * persona (mismo correo) o si ahora no hay ninguno. Nunca mezcla dos personas.
 */
export function mergeIdentity(current: HashedIdentity, remembered: HashedIdentity): HashedIdentity {
  const hasPersonal = IDENTITY_KEYS.some((key) => key !== 'country' && current[key]);
  if (hasPersonal && (!current.em || current.em !== remembered.em)) return current;
  return { ...remembered, ...current };
}
