import { and, eq, isNull } from 'drizzle-orm';
import { db } from './db';
import { digitalAssets, products } from './db/schema';
import {
  discardProtectedOriginal,
  isValidProtectedUrl,
  ProtectedFileError,
  protectUploadedPdf,
} from './protected-downloads';
import { isProtectedUrl } from './protected-files';

type AssetInput = {
  type: 'digital' | 'physical';
  fileUrl?: string | null;
  fileName?: string | null;
  downloadLimit?: number | null;
  protectFile: boolean;
};

export type PreparedAsset = {
  fileUrl: string;
  fileName: string;
  contentType: string;
  downloadLimit: number | null;
  /** Limpieza posterior al guardado (borra la subida pública). */
  afterSave: () => Promise<void>;
} | null;

/**
 * Archivo que se va a guardar. Con `protectFile`, la subida pública se convierte
 * en un original privado ANTES de tocar la BD: si el PDF no sirve, no se guarda nada.
 */
export async function prepareDigitalAsset(input: AssetInput): Promise<PreparedAsset> {
  if (input.type !== 'digital' || !input.fileUrl || !input.fileName) return null;
  const base = { fileName: input.fileName, downloadLimit: input.downloadLimit ?? null };

  if (isProtectedUrl(input.fileUrl)) {
    if (!isValidProtectedUrl(input.fileUrl)) throw new ProtectedFileError('El archivo protegido no es válido.');
    if (!input.protectFile) {
      throw new ProtectedFileError('Para quitar la protección, cambia el archivo por uno nuevo.');
    }
    return { ...base, fileUrl: input.fileUrl, contentType: 'application/pdf', afterSave: async () => {} };
  }

  if (!input.protectFile) {
    return { ...base, fileUrl: input.fileUrl, contentType: 'application/octet-stream', afterSave: async () => {} };
  }

  const { url, discardUpload } = await protectUploadedPdf(input.fileUrl);
  return { ...base, fileUrl: url, contentType: 'application/pdf', afterSave: discardUpload };
}

/** Guarda el archivo (uno por producto) conservando los permisos ya vendidos. */
export async function saveDigitalAsset(productId: string, asset: PreparedAsset): Promise<void> {
  const [existing] = await db
    .select()
    .from(digitalAssets)
    .where(eq(digitalAssets.productId, productId))
    .limit(1);

  if (!asset) {
    if (existing) await db.delete(digitalAssets).where(eq(digitalAssets.productId, productId));
    return;
  }

  const { afterSave, ...values } = asset;
  if (existing) {
    await db.update(digitalAssets).set(values).where(eq(digitalAssets.id, existing.id));
  } else {
    await db.insert(digitalAssets).values({ productId, ...values });
  }

  // Una compra entrega una copia personal: pedir dos cobraría doble por lo mismo.
  if (isProtectedUrl(values.fileUrl)) {
    await db
      .update(products)
      .set({ maxPerOrder: 1 })
      .where(and(eq(products.id, productId), isNull(products.maxPerOrder)));
  }

  // Limpieza: si falla solo queda un archivo de más en R2, nunca un producto a medias.
  try {
    await afterSave();
    if (existing && existing.fileUrl !== values.fileUrl) await discardProtectedOriginal(existing.fileUrl);
  } catch (error) {
    console.error('[archivos] no se pudo limpiar el archivo anterior', productId, error);
  }
}
