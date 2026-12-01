import { createHash } from 'node:crypto';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from './db';
import { digitalAssets, downloadGrants, orderItems, orders, products } from './db/schema';
import { encryptPdf, PdfEncryptError } from './pdf-encrypt';
import { stampPdf, stampText } from './pdf-stamp';
import {
  attachmentHeader,
  isProtectedUrl,
  orderCanDownload,
  pdfPasswordFor,
  protectedKey,
  protectedUrl,
  type DownloadEvent,
} from './protected-files';
import {
  deleteObject,
  deliveryKey,
  fileKeyFromUrl,
  getObjectBytes,
  isProtectedOriginal,
  newProtectedKey,
  objectExists,
  putPrivatePdf,
  signedDownloadUrl,
} from './r2';

// Entrega de archivos protegidos: copia con contraseña por comprador, límite de
// descargas y bitácora. Las reglas puras están en ./protected-files.

export class ProtectedFileError extends Error {}

// Cambiarla rehace todas las copias ya entregadas en su siguiente descarga.
const COPY_VERSION = 'marca-1';

/** Copia personal: marca de correo y pedido en cada página y contraseña. */
async function personalCopy(pdf: Uint8Array, email: string, orderNumber: string): Promise<Uint8Array> {
  const password = pdfPasswordFor(email);
  return encryptPdf(await stampPdf(pdf, stampText(password, orderNumber)), password);
}

/**
 * Convierte el PDF recién subido desde el admin en un original privado y
 * devuelve su `protegido://…`. Se prueba a cifrarlo antes de guardarlo: si el
 * archivo no sirve, se avisa al guardar y no cuando alguien ya pagó.
 */
export async function protectUploadedPdf(fileUrl: string): Promise<{ url: string; discardUpload: () => Promise<void> }> {
  const uploadedKey = fileKeyFromUrl(fileUrl);
  if (!uploadedKey) throw new ProtectedFileError('Para proteger el PDF, súbelo desde este formulario.');

  const pdf = await getObjectBytes(uploadedKey);
  try {
    // Primero sin marca: da el motivo exacto (no es PDF, ya tiene contraseña…).
    await encryptPdf(pdf, 'prueba@numerologia-cotidiana.com');
    await personalCopy(pdf, 'prueba@numerologia-cotidiana.com', 'PRUEBA');
  } catch (error) {
    if (error instanceof PdfEncryptError) throw new ProtectedFileError(error.message);
    console.error('[archivos] no se pudo preparar el PDF protegido', error);
    throw new ProtectedFileError('No se pudo preparar el PDF. Guárdalo de nuevo desde tu programa de diseño e inténtalo otra vez.');
  }

  const key = newProtectedKey();
  await putPrivatePdf(key, pdf);
  return {
    url: protectedUrl(key),
    // Se llama cuando el producto ya quedó guardado: borra la copia pública.
    discardUpload: async () => {
      const [used] = await db
        .select({ id: digitalAssets.id })
        .from(digitalAssets)
        .where(eq(digitalAssets.fileUrl, fileUrl))
        .limit(1);
      if (!used) await deleteObject(uploadedKey);
    },
  };
}

/** `protegido://…` que de verdad apunta a un original de esta tienda. */
export function isValidProtectedUrl(fileUrl: string): boolean {
  const key = protectedKey(fileUrl);
  return !!key && isProtectedOriginal(key);
}

/** Borra un original que ya no usa ningún producto (al reemplazarlo). */
export async function discardProtectedOriginal(fileUrl: string): Promise<void> {
  if (!isValidProtectedUrl(fileUrl)) return;
  const [used] = await db
    .select({ id: digitalAssets.id })
    .from(digitalAssets)
    .where(eq(digitalAssets.fileUrl, fileUrl))
    .limit(1);
  if (!used) await deleteObject(protectedKey(fileUrl)!);
}

export type Grant = {
  id: string;
  orderItemId: string;
  downloadsUsed: number;
  downloadLimit: number | null;
  expiresAt: Date | null;
  fileUrl: string;
  fileName: string;
  orderNumber: string;
  orderStatus: string;
  customerEmail: string;
  productName: string | null;
};

export async function findGrant(token: string): Promise<Grant | null> {
  const [grant] = await db
    .select({
      id: downloadGrants.id,
      orderItemId: downloadGrants.orderItemId,
      downloadsUsed: downloadGrants.downloadsUsed,
      downloadLimit: downloadGrants.downloadLimit,
      expiresAt: downloadGrants.expiresAt,
      fileUrl: digitalAssets.fileUrl,
      fileName: digitalAssets.fileName,
      orderNumber: orders.number,
      orderStatus: orders.status,
      customerEmail: orders.customerEmail,
      productName: orderItems.name,
    })
    .from(downloadGrants)
    .innerJoin(digitalAssets, eq(downloadGrants.digitalAssetId, digitalAssets.id))
    .innerJoin(orders, eq(downloadGrants.orderId, orders.id))
    .innerJoin(orderItems, eq(downloadGrants.orderItemId, orderItems.id))
    .where(eq(downloadGrants.token, token))
    .limit(1);
  return grant ?? null;
}

export type GrantBlock = { status: 410 | 429 | 403; message: string };

/** Motivo por el que un permiso ya no puede descargar; null si puede. */
export function grantBlock(grant: Grant, now = new Date()): GrantBlock | null {
  if (grant.expiresAt && grant.expiresAt.getTime() < now.getTime()) {
    return { status: 410, message: 'El enlace de descarga expiró.' };
  }
  if (isProtectedUrl(grant.fileUrl) && !orderCanDownload(grant.orderStatus)) {
    return { status: 403, message: 'Este pedido ya no tiene descargas disponibles.' };
  }
  if (grant.downloadLimit != null && grant.downloadsUsed >= grant.downloadLimit) {
    return { status: 429, message: 'Se alcanzó el máximo de descargas.' };
  }
  return null;
}

/** Incremento atómico: con clics simultáneos solo pasan los que caben en el límite. */
export async function consumeDownload(grantId: string): Promise<boolean> {
  const consumed = await db
    .update(downloadGrants)
    .set({ downloadsUsed: sql`${downloadGrants.downloadsUsed} + 1` })
    .where(
      and(
        eq(downloadGrants.id, grantId),
        or(
          isNull(downloadGrants.downloadLimit),
          lt(downloadGrants.downloadsUsed, downloadGrants.downloadLimit),
        ),
      ),
    )
    .returning({ id: downloadGrants.id });
  return consumed.length > 0;
}

/** Deja constancia de la descarga en la línea del pedido (se agrega sin leer antes). */
export async function recordDownload(grant: Pick<Grant, 'id' | 'orderItemId'>, event: Omit<DownloadEvent, 'grant'>) {
  const entry = JSON.stringify([{ grant: grant.id, ...event }]);
  await db
    .update(orderItems)
    .set({
      metadata: sql`jsonb_set(
        coalesce(${orderItems.metadata}, '{}'::jsonb),
        '{downloads}',
        coalesce(${orderItems.metadata}->'downloads', '[]'::jsonb) || ${entry}::jsonb
      )`,
    })
    .where(eq(orderItems.id, grant.orderItemId));
}

/**
 * Enlace temporal a la copia del comprador. La copia se crea una vez por
 * permiso, correo y versión del archivo: si se sube un PDF corregido o se
 * corrige el correo del pedido, la siguiente descarga ya trae la nueva.
 */
export async function protectedDownloadUrl(grant: Grant): Promise<string> {
  if (!isValidProtectedUrl(grant.fileUrl)) throw new ProtectedFileError('Archivo protegido inválido.');
  const originalKey = protectedKey(grant.fileUrl)!;
  const password = pdfPasswordFor(grant.customerEmail);
  const id = createHash('sha256')
    .update(`${COPY_VERSION}|${grant.id}|${password}|${originalKey}`)
    .digest('hex');
  const key = deliveryKey(id);

  if (!(await objectExists(key))) {
    await putPrivatePdf(key, await personalCopy(await getObjectBytes(originalKey), password, grant.orderNumber));
  }
  return signedDownloadUrl(key, attachmentHeader(grant.fileName));
}

/** Descargas de archivos protegidos para el panel, con su pedido y bitácora. */
export async function protectedGrants(orderIds?: string[]) {
  return db
    .select({
      id: downloadGrants.id,
      used: downloadGrants.downloadsUsed,
      limit: downloadGrants.downloadLimit,
      createdAt: downloadGrants.createdAt,
      fileName: digitalAssets.fileName,
      productId: products.id,
      productName: products.name,
      orderId: orders.id,
      orderNumber: orders.number,
      orderStatus: orders.status,
      email: orders.customerEmail,
      firstName: orders.customerFirstName,
      lastName: orders.customerLastName,
      itemMetadata: orderItems.metadata,
    })
    .from(downloadGrants)
    .innerJoin(digitalAssets, eq(downloadGrants.digitalAssetId, digitalAssets.id))
    .innerJoin(products, eq(digitalAssets.productId, products.id))
    .innerJoin(orders, eq(downloadGrants.orderId, orders.id))
    .innerJoin(orderItems, eq(downloadGrants.orderItemId, orderItems.id))
    .where(
      and(
        sql`${digitalAssets.fileUrl} like 'protegido://%'`,
        orderIds ? inArray(downloadGrants.orderId, orderIds) : undefined,
      ),
    )
    .orderBy(sql`${downloadGrants.createdAt} desc`);
}
