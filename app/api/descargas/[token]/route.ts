import { NextResponse } from 'next/server';
import { emailConfig } from '@/lib/config';
import { renderDownloadPage } from '@/lib/download-page';
import {
  consumeDownload,
  findGrant,
  grantBlock,
  protectedDownloadUrl,
  recordDownload,
  type Grant,
  type GrantBlock,
} from '@/lib/protected-downloads';
import { deviceFrom, isProtectedUrl, maskEmail, remainingDownloads } from '@/lib/protected-files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// La primera descarga de cada comprador prepara su copia con contraseña.
export const maxDuration = 60;

type Context = { params: { token: string } };

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
};

function page(grant: Grant, block: GrantBlock | null, status = block?.status ?? 200) {
  const html = renderDownloadPage({
    productName: grant.productName ?? grant.fileName,
    orderNumber: grant.orderNumber,
    maskedEmail: maskEmail(grant.customerEmail),
    remaining: remainingDownloads(grant.downloadsUsed, grant.downloadLimit),
    limit: grant.downloadLimit,
    blocked: block?.message,
    supportEmail: emailConfig.replyTo ?? null,
  });
  return new NextResponse(html, {
    status,
    headers: { ...PRIVATE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

const notFound = () => NextResponse.json({ error: 'Enlace de descarga inválido.' }, { status: 404 });

export async function GET(_req: Request, { params }: Context) {
  const grant = await findGrant(params.token);
  if (!grant) return notFound();
  const block = grantBlock(grant);

  // Protegido: abrir el enlace solo muestra la página; descarga el botón (POST).
  if (isProtectedUrl(grant.fileUrl)) return page(grant, block);

  if (block) return NextResponse.json({ error: block.message }, { status: block.status });
  if (!(await consumeDownload(grant.id))) {
    return NextResponse.json({ error: 'Se alcanzó el máximo de descargas.' }, { status: 429 });
  }
  // MVP: redirige a la URL del archivo (idealmente una URL firmada de S3/R2).
  return NextResponse.redirect(grant.fileUrl, { status: 302 });
}

export async function POST(req: Request, { params }: Context) {
  const grant = await findGrant(params.token);
  if (!grant || !isProtectedUrl(grant.fileUrl)) return notFound();
  const block = grantBlock(grant);
  if (block) return page(grant, block);

  // Primero la copia y después el conteo: un error nuestro no gasta descargas.
  let url: string;
  try {
    url = await protectedDownloadUrl(grant);
  } catch (error) {
    console.error('[descargas] no se pudo preparar el archivo del pedido', grant.orderNumber, error);
    return page(
      grant,
      { status: 403, message: 'No pudimos preparar tu archivo. Intenta de nuevo en unos minutos; no se descontó ninguna descarga.' },
      500,
    );
  }

  if (!(await consumeDownload(grant.id))) {
    return page(grant, { status: 429, message: 'Se alcanzó el máximo de descargas.' });
  }
  await recordDownload(grant, {
    at: new Date().toISOString(),
    country: req.headers.get('x-vercel-ip-country'),
    device: deviceFrom(req.headers.get('user-agent')),
  }).catch((error) => console.error('[descargas] no se pudo anotar la descarga', grant.orderNumber, error));

  return new NextResponse(null, { status: 303, headers: { ...PRIVATE_HEADERS, Location: url } });
}
