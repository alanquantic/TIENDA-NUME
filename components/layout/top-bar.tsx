import { headers } from 'next/headers';

import { EnergiaColectivaBar } from '@/components/layout/energia-colectiva-bar';
import { fechaEn, zonaValida } from '@/lib/hoy';

// Día y números según dónde está la persona (Vercel deduce su zona horaria de la IP).
export function TopBar() {
  const zona = zonaValida(headers().get('x-vercel-ip-timezone'));
  return <EnergiaColectivaBar fechaInicial={fechaEn(zona)} />;
}
