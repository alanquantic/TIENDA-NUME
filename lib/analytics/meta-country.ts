// País y teléfono en el formato de Meta. Archivo sin dependencias: el navegador
// y el servidor deben normalizar igual o el mismo teléfono daría dos SHA-256.

/** País de la IP (cabecera de Vercel) en ISO de dos letras, o null si no se sabe. */
export function ipCountry(value: string | null | undefined): string | null {
  const code = value?.trim().toLowerCase() ?? ''
  return /^[a-z]{2}$/.test(code) && code !== 'xx' ? code : null
}

/** Lada y largo del número nacional. Los países de donde compran en la tienda. */
const PHONE_PLANS: Record<string, { code: string; national: RegExp }> = {
  mx: { code: '52', national: /^\d{10}$/ },
  us: { code: '1', national: /^\d{10}$/ },
  ca: { code: '1', national: /^\d{10}$/ },
  pr: { code: '1', national: /^\d{10}$/ },
  do: { code: '1', national: /^\d{10}$/ },
  co: { code: '57', national: /^\d{10}$/ },
  es: { code: '34', national: /^\d{9}$/ },
  // Celular escrito con o sin el 9 inicial.
  ar: { code: '54', national: /^(\d{10}|9\d{10})$/ },
  cl: { code: '56', national: /^\d{9}$/ },
  pe: { code: '51', national: /^\d{9}$/ },
  ve: { code: '58', national: /^\d{10}$/ },
  ec: { code: '593', national: /^\d{9}$/ },
  bo: { code: '591', national: /^\d{8}$/ },
  py: { code: '595', national: /^\d{9}$/ },
  uy: { code: '598', national: /^\d{8}$/ },
  gt: { code: '502', national: /^\d{8}$/ },
  sv: { code: '503', national: /^\d{8}$/ },
  hn: { code: '504', national: /^\d{8}$/ },
  ni: { code: '505', national: /^\d{8}$/ },
  cr: { code: '506', national: /^\d{8}$/ },
  pa: { code: '507', national: /^\d{8}$/ },
}

/**
 * Teléfono solo con dígitos y con lada de país. El número nacional toma la lada
 * del país del comprador (México si no se sabe). Si no se puede saber la lada no
 * se manda: sin ella, o con la de otro país, Meta buscaría a otra persona.
 */
export function normalizePhone(
  value: string | null | undefined,
  country: string | null | undefined = 'mx',
): string | null {
  const raw = value?.trim() ?? ''
  let digits = raw.replace(/\D/g, '')
  if (!digits) return null

  const international = raw.startsWith('+') || digits.startsWith('00')
  if (international) digits = digits.replace(/^00/, '')
  else {
    const iso = country?.trim().toLowerCase() || 'mx'
    // Prefijo de larga distancia: 01, 044 y 045 en México; 0 en los demás.
    const local = digits.replace(iso === 'mx' ? /^(01|044|045)(?=\d{10}$)/ : /^0/, '')
    const plan = PHONE_PLANS[iso]
    if (plan?.national.test(local)) digits = plan.code + local
    // Más de 10 dígitos: ya trae su lada. Menos, no hay forma de saberla.
    else if (digits.length <= 10 || digits.startsWith('0')) return null
  }

  // 52 1 XXXXXXXXXX (formato viejo de celulares) → 52 XXXXXXXXXX
  if (digits.length === 13 && digits.startsWith('521')) digits = `52${digits.slice(3)}`
  return digits.length >= 8 && digits.length <= 15 ? digits : null
}
