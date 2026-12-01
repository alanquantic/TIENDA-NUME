import { NextResponse } from 'next/server';
import { rejectCrossSite } from '@/lib/request-guard';
import { requestContext } from '@/lib/meta-capi';
import { clearedIdentityCookies } from '@/lib/meta-identity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Datos recordados del comprador (solo SHA-256) para la coincidencia avanzada del Pixel. */
export async function GET(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  return NextResponse.json(
    { user: requestContext(req).identity },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}

/** El visitante rechazó la publicidad: se olvidan sus datos. */
export async function DELETE(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const res = new NextResponse(null, { status: 204 });
  for (const cookie of clearedIdentityCookies()) res.cookies.set(cookie);
  return res;
}
