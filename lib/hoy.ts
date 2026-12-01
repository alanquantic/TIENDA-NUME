// "Hoy" según dónde está la persona. El servidor corre en UTC: si se usa su
// fecha, desde las 6 pm de México ya es "mañana". Igual que WEB-NUME: lib/hoy.ts.

export type Fecha = { year: number; month: number; day: number };

/** Para quien no trae ubicación (bots, desarrollo local). */
export const ZONA_PREDETERMINADA = 'America/Mexico_City';

/** Zona horaria utilizable (p. ej. la que Vercel deduce de la IP) o la de México. */
export function zonaValida(zona: string | null | undefined): string {
  if (!zona) return ZONA_PREDETERMINADA;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zona }).resolvedOptions().timeZone;
  } catch {
    return ZONA_PREDETERMINADA;
  }
}

/** Fecha de calendario en una zona horaria. Sin zona, la del aparato. */
export function fechaEn(zona?: string, now: Date = new Date()): Fecha {
  if (!zona) {
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(now);
  const value = (type: 'year' | 'month' | 'day') =>
    Number(parts.find((part) => part.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day') };
}

export function mismaFecha(a: Fecha, b: Fecha): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/** "30 de noviembre de 2026" */
export function fechaLarga({ year, month, day }: Fecha): string {
  return new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}
