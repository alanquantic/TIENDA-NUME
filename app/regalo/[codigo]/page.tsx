import Link from 'next/link';
import type { Metadata } from 'next';
import { GiftRedeem } from '@/components/gift-redeem';
import { GIFT_CODE_EXPIRES_LABEL, GIFT_CODE_MESSAGES } from '@/lib/gift-code';
import { loadGiftRedemption } from '@/lib/gift-redeem';

export const dynamic = 'force-dynamic';
// El código es al portador: la página no se indexa ni se guarda en caché.
export const metadata: Metadata = {
  title: 'Canjea tu regalo',
  robots: { index: false, follow: false },
  // La dirección lleva el código: no se manda como página de origen.
  referrer: 'no-referrer',
};

const PROBLEMS = {
  invalid: {
    icon: '🔎',
    title: GIFT_CODE_MESSAGES.invalid,
    body: 'Abre de nuevo el enlace completo de tu postal o pídele a quien te lo regaló que te lo vuelva a compartir.',
  },
  used: {
    icon: '✓',
    title: GIFT_CODE_MESSAGES.used,
    body: 'Cada tarjeta se usa una sola vez. Si tú la canjeaste, busca en tu correo la confirmación de tu pedido. Si no fuiste tú, pídele a quien te la regaló que nos escriba respondiendo al correo de su compra.',
  },
  expired: {
    icon: '⌛',
    title: GIFT_CODE_MESSAGES.expired,
    body: `Las tarjetas de regalo de la Agenda Numerológica 2027 se podían canjear hasta el ${GIFT_CODE_EXPIRES_LABEL}.`,
  },
  unavailable: {
    icon: '📦',
    title: 'Tu regalo sigue guardado, pero por ahora no podemos surtir la agenda.',
    body: 'Tu código no se ha usado. Vuelve a abrir este enlace más tarde o pídele a quien te lo regaló que nos escriba respondiendo al correo de su compra.',
  },
} as const;

export default async function GiftRedeemPage({ params }: { params: { codigo: string } }) {
  const redemption = await loadGiftRedemption(params.codigo ?? '');

  if (redemption.status !== 'ready') {
    const problem = PROBLEMS[redemption.status];
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <div
          aria-hidden="true"
          className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[hsl(var(--muted))] text-3xl"
        >
          {problem.icon}
        </div>
        <h1 className="mt-5 text-2xl font-bold tracking-tight sm:text-3xl">{problem.title}</h1>
        <p className="mt-3 leading-relaxed text-[hsl(var(--muted-foreground))]">{problem.body}</p>
        <Link
          href="/"
          className="mt-8 inline-block rounded-lg bg-[hsl(var(--primary))] px-5 py-2.5 font-medium text-[hsl(var(--primary-foreground))]"
        >
          Ir a la tienda
        </Link>
      </div>
    );
  }

  return (
    // data-clarity-mask: el código no debe quedar en las grabaciones de la visita.
    <div data-clarity-mask="true" className="mx-auto max-w-2xl px-4 py-12">
      <p className="text-sm font-bold uppercase tracking-[0.2em] text-[hsl(var(--primary))]">
        🎁 Tarjeta de regalo
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
        Te regalaron una Agenda Numerológica 2027
      </h1>
      <p className="mt-3 text-lg leading-relaxed">
        Elige tu color y dinos a dónde te la enviamos. La agenda y su envío estándar a México ya
        están pagados: <strong>tú no pagas nada</strong>.
      </p>

      <GiftRedeem code={redemption.code} options={redemption.options} />

      <ul className="mt-8 space-y-1 text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">
        <li>Código de regalo: <span className="font-mono">{redemption.code}</span></li>
        <li>Se usa una sola vez y se puede canjear hasta el {GIFT_CODE_EXPIRES_LABEL}.</li>
        <li>Por ahora solo enviamos dentro de México.</li>
      </ul>
    </div>
  );
}
