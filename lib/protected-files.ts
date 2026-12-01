// Reglas de los archivos digitales protegidos (sin red ni BD, para probarlas).
//
// Un archivo protegido no tiene URL pública: `digital_assets.file_url` guarda
// `protegido://<llave de R2>`. Cada comprador recibe su propia copia del PDF,
// que solo abre con el correo de su compra.

export const PROTECTED_SCHEME = 'protegido://';
export const DEFAULT_DOWNLOAD_LIMIT = 5;

export function isProtectedUrl(fileUrl: string | null | undefined): boolean {
  return !!fileUrl && fileUrl.startsWith(PROTECTED_SCHEME);
}

export function protectedUrl(key: string): string {
  return `${PROTECTED_SCHEME}${key}`;
}

export function protectedKey(fileUrl: string): string | null {
  return isProtectedUrl(fileUrl) ? fileUrl.slice(PROTECTED_SCHEME.length) : null;
}

/** La contraseña es el correo de la compra, siempre en minúsculas y sin espacios. */
export function pdfPasswordFor(email: string): string {
  return email.trim().toLowerCase();
}

/** "maria.lopez@gmail.com" → "m•••z@gmail.com": se reconoce sin revelarlo. */
export function maskEmail(email: string): string {
  const [name, domain] = pdfPasswordFor(email).split('@');
  if (!name || !domain) return '•••';
  return name.length <= 2 ? `${name[0]}•••@${domain}` : `${name[0]}•••${name[name.length - 1]}@${domain}`;
}

/** Pedidos que pueden descargar: cobrados y no devueltos por completo. */
export function orderCanDownload(status: string): boolean {
  return status === 'paid' || status === 'fulfilled' || status === 'partially_refunded';
}

export function remainingDownloads(used: number, limit: number | null): number | null {
  return limit == null ? null : Math.max(limit - used, 0);
}

export type DownloadEvent = {
  /** Permiso de descarga al que pertenece (un pedido puede tener varios). */
  grant: string;
  at: string;
  country: string | null;
  device: string;
};

/** Descargas registradas en `order_items.metadata.downloads`, de la más reciente a la más antigua. */
export function downloadEvents(metadata: unknown, grantId: string): DownloadEvent[] {
  const list = (metadata as { downloads?: unknown } | null)?.downloads;
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (event): event is DownloadEvent =>
        !!event && typeof event === 'object' && event.grant === grantId && typeof event.at === 'string',
    )
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** Tipo de aparato a grandes rasgos; no se guarda la IP ni el navegador exacto. */
export function deviceFrom(userAgent: string | null): string {
  const ua = userAgent ?? '';
  if (/iPad|Tablet/i.test(ua)) return 'Tableta';
  if (/iPhone|iPod/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android' : 'Tableta';
  if (/Macintosh|Windows|X11|CrOS|Linux/i.test(ua)) return 'Computadora';
  return 'Otro';
}

/** Nombre con el que se guarda el PDF: siempre .pdf y sin caracteres raros. */
export function downloadFileName(fileName: string): string {
  const base = fileName
    .replace(/\.pdf$/i, '')
    .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${base || 'archivo'}.pdf`;
}

/** Content-Disposition con respaldo ASCII para navegadores que no leen UTF-8. */
export function attachmentHeader(fileName: string): string {
  const name = downloadFileName(fileName);
  const ascii = name.normalize('NFD').replace(/[^\x20-\x7e]/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
