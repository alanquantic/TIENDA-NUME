import { ipCountry } from './analytics/meta-country';
import { identityCookies } from './meta-identity';
import { isEmailVerified, profileOf, type NumeUser } from './nume-auth';

/**
 * Recuerda para Meta a quien tiene sesión iniciada (con consentimiento y en
 * SHA-256). El equipo no cuenta como cliente. Sin correo confirmado solo se usa
 * el correo: el resto del perfil podría ser de otra persona.
 */
export function accountIdentityCookies(req: Request, user: NumeUser) {
  if (user.role === 'admin') return [];
  const profile = isEmailVerified(user) ? profileOf(user) : null;
  return identityCookies(req, {
    email: user.email,
    phone: profile?.phone,
    firstName: profile?.firstName,
    lastName: profile?.lastName,
    country: ipCountry(req.headers.get('x-vercel-ip-country')),
  });
}
