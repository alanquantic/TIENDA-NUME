import { NextResponse } from 'next/server';
import { accountIdentityCookies } from '@/lib/meta-account';
import { getSessionUser } from '@/lib/nume-session';

export const dynamic = 'force-dynamic';

/** Middleware renews expired credentials before this route reads the session. */
export async function GET(req: Request) {
  try {
    const user = await getSessionUser();
    const res = NextResponse.json({ authenticated: Boolean(user) }, {
      status: user ? 200 : 401,
      headers: { 'Cache-Control': 'no-store' },
    });
    if (user) for (const cookie of accountIdentityCookies(req, user)) res.cookies.set(cookie);
    return res;
  } catch {
    return NextResponse.json({ error: 'Sesión temporalmente no disponible.' }, { status: 503 });
  }
}
