import { NextResponse } from 'next/server';
import { z } from 'zod';
import { rejectCrossSite } from '@/lib/request-guard';
import { currentAdminActor } from '@/lib/admin-auth';
import { lookupAccount, resendAccess } from '@/lib/office/access-api';
import { logAdminAction } from '@/lib/office/audit';
import { OFFICE_SYSTEMS, OFFICE_SYSTEM_ENV } from '@/lib/office/systems';

export const runtime = 'nodejs';

const schema = z.object({
  action: z.enum(['lookup', 'resend']),
  system: z.enum(OFFICE_SYSTEMS as [string, ...string[]]).transform((v) => v as (typeof OFFICE_SYSTEMS)[number]),
  email: z.string().trim().email('Correo inválido.'),
});

/** Consulta la cuenta de un cliente o le reenvía sus accesos (el correo lo manda cada sistema). */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req, { requireJson: true });
  if (blocked) return blocked;

  const actor = await currentAdminActor();
  if (!actor) return NextResponse.json({ error: 'Sesión de admin requerida.' }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos.' }, { status: 400 });
  }
  const { action, system, email } = parsed.data;

  const result = action === 'lookup' ? await lookupAccount(system, email) : await resendAccess(system, email, actor);
  const auditAction = action === 'lookup' ? 'access.lookup' : 'access.resend';

  if (!result.configured) {
    await logAdminAction({ actor, action: auditAction, status: 'not_configured', system, customerEmail: email });
    return NextResponse.json(
      { ok: false, error: `Este sistema aún no está conectado (falta ${OFFICE_SYSTEM_ENV[system]}).` },
      { status: 503 },
    );
  }

  await logAdminAction({
    actor,
    action: auditAction,
    // Consultar una cuenta que no existe no es un error.
    status: result.ok || (action === 'lookup' && result.httpStatus === 404) ? 'ok' : 'error',
    system,
    customerEmail: email,
    detail: {
      requestId: result.requestId,
      url: result.url,
      httpStatus: result.httpStatus,
      response: result.body,
      error: result.error,
    },
  });

  return NextResponse.json({
    ok: result.ok,
    httpStatus: result.httpStatus,
    response: result.body,
    error: result.error,
  });
}
