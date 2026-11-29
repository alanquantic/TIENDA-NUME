import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { rejectCrossSite } from '@/lib/request-guard';
import { clearedAdminMfaCookie } from '@/lib/admin-mfa-cookie';
import { clearedIdentityCookies } from '@/lib/meta-identity';
import { ACCESS_COOKIE, numeLogout, REFRESH_COOKIE } from '@/lib/nume-auth';

export const runtime = 'nodejs';

/** Cierra la sesión: invalida el refresh token en la API y borra las cookies. */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;

  const accessToken = cookies().get(ACCESS_COOKIE)?.value;
  if (accessToken) {
    await numeLogout(accessToken);
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set({ name: ACCESS_COOKIE, value: '', maxAge: 0, path: '/' });
  res.cookies.set({ name: REFRESH_COOKIE, value: '', maxAge: 0, path: '/' });
  // Misma sesión que el admin: salir también cierra su verificación en dos pasos.
  res.cookies.set(clearedAdminMfaCookie);
  // En un equipo compartido, la siguiente persona no hereda sus datos para anuncios.
  for (const cookie of clearedIdentityCookies()) res.cookies.set(cookie);
  return res;
}
