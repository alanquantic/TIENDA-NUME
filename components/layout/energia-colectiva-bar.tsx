'use client';

import { useEffect, useState } from 'react';

import { fechaEn, fechaLarga, mismaFecha, type Fecha } from '@/lib/hoy';
import Universal from '@/lib/numerology';

// Numerathum explica qué significa cada vibración universal (día, semana y mes).
const UNIVERSAL_URL = 'https://numerathum.numerologia-cotidiana.com/universal';

type CollectiveEnergy = {
  id: string;
  label: string;
  /** Nombre completo para lectores de pantalla ("Sem" → "Semana universal"). */
  title: string;
  value: number;
  valueClassName: string;
};

/**
 * Fecha del visitante. Empieza con la que calculó el servidor según su ubicación
 * (así no hay brinco ni error al hidratar), se ajusta a la del aparato y cambia
 * sola a medianoche.
 */
function useFechaLocal(inicial: Fecha): Fecha {
  const [fecha, setFecha] = useState(inicial);

  useEffect(() => {
    const actualizar = () => {
      const local = fechaEn();
      setFecha((actual) => (mismaFecha(actual, local) ? actual : local));
    };
    actualizar();
    const timer = window.setInterval(actualizar, 30_000);
    document.addEventListener('visibilitychange', actualizar);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', actualizar);
    };
  }, []);

  return fecha;
}

function getCollectiveEnergy(fecha: Fecha): readonly CollectiveEnergy[] {
  const universal = new Universal();

  return [
    {
      id: 'dia',
      label: 'Día',
      title: 'Día universal',
      value: universal.calcUniversalDay(fecha),
      valueClassName: 'text-[hsl(var(--fuchsia))]',
    },
    {
      id: 'semana',
      label: 'Sem',
      title: 'Semana universal',
      value: universal.calcCurrentUniversalWeek(fecha),
      valueClassName: 'text-[hsl(var(--fuchsia))]',
    },
    {
      id: 'mes',
      label: 'Mes',
      title: 'Mes universal',
      value: universal.calcUniversalMonth(fecha),
      valueClassName: 'text-[hsl(var(--fuchsia))]',
    },
  ];
}

/** `fechaInicial`: hoy según la ubicación que ve el servidor. */
export function EnergiaColectivaBar({ fechaInicial }: { fechaInicial: Fecha }) {
  const fecha = useFechaLocal(fechaInicial);
  const collectiveEnergy = getCollectiveEnergy(fecha);

  return (
    <div className="bg-topbar text-white">
      <div className="mx-auto flex max-w-7xl flex-col items-center gap-3 px-4 py-3 text-center sm:flex-row sm:justify-between sm:gap-4 sm:px-6 sm:py-2 sm:text-left">
        <h2 className="text-2xl font-medium tracking-wide text-white/85 sm:text-3xl">
          <a
            href={UNIVERSAL_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="Ver su significado en Numerathum"
            className="rounded-lg underline-offset-8 outline-none transition-colors hover:text-white hover:underline focus-visible:ring-2 focus-visible:ring-white"
          >
            Energía Colectiva
          </a>
        </h2>

        <div className="flex items-center gap-2 sm:gap-3">
          {collectiveEnergy.map((energy) => (
            <a
              key={energy.id}
              href={UNIVERSAL_URL}
              target="_blank"
              rel="noopener noreferrer"
              title="Ver su significado en Numerathum"
              aria-label={`${energy.title} ${energy.value}: ver su significado en Numerathum`}
              className="group flex flex-col items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white font-display text-base font-semibold ring-2 ring-navbar shadow-[0_3px_6px_rgb(0_0_0/0.35)] transition duration-200 group-hover:-translate-y-0.5 group-hover:scale-110 group-hover:ring-white group-hover:shadow-[0_6px_14px_rgb(0_0_0/0.45)]">
                <span className={energy.valueClassName}>{energy.value}</span>
              </span>
              <span className="mt-0.5 text-[0.6rem] font-semibold uppercase tracking-[0.18em] text-white/70 transition-colors group-hover:text-white">
                {energy.label}
              </span>
            </a>
          ))}
        </div>

        <h2 className="text-2xl font-medium text-white/85 sm:text-3xl">{fechaLarga(fecha)}</h2>
      </div>
    </div>
  );
}
