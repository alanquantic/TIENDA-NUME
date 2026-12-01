import { NextResponse, type NextRequest } from 'next/server';
import { accountIdentityCookies } from '@/lib/meta-account';
import { rejectCrossSite } from '@/lib/request-guard';
import {
  createAccessCookie,
  createRefreshCookie,
  NumeApiError,
  clientIpFrom,
  numeLogin,
} from '@/lib/nume-auth';

export const runtime = 'nodejs';

/** Proxy del login a la API de nume; guarda los JWT en cookies httpOnly. */
export async function POST(req: NextRequest) {
  const blocked = rejectCrossSite(req, { requireJson: true });
  if (blocked) return blocked;

  let body: { email?: unknown; password?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Solicitud inválida.' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) {
    return NextResponse.json({ error: 'Escribe tu correo y tu contraseña.' }, { status: 400 });
  }

  try {
    const session = await numeLogin(email, password, clientIpFrom(req.headers, req.ip));
    const res = NextResponse.json({ ok: true, email: session.user.email });
    res.cookies.set(createAccessCookie(session.access_token));
    res.cookies.set(createRefreshCookie(session.refresh_token));
    for (const cookie of accountIdentityCookies(req, session.user)) res.cookies.set(cookie);
    return res;
  } catch (error) {
    if (error instanceof NumeApiError) {
      if (error.status === 401 || error.status === 400) {
        return NextResponse.json(
          { error: 'Correo o contraseña incorrectos.' },
          { status: 401 },
        );
      }
      if (error.status === 429) {
        return NextResponse.json(
          { error: 'Demasiados intentos. Espera un minuto y vuelve a intentarlo.' },
          { status: 429 },
        );
      }
    }
    console.error('[cuenta/login] error contra la API de nume:', error);
    return NextResponse.json(
      { error: 'No pudimos iniciar sesión en este momento. Inténtalo más tarde.' },
      { status: 502 },
    );
  }
}
