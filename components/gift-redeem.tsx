'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useCart, type CartItem } from '@/lib/cart-store';
import type { GiftAgendaOption } from '@/lib/gift-redeem';

/**
 * Canje de una tarjeta de regalo: se elige el color de la agenda y se pasa al
 * checkout con el código ya puesto. Deja en el carrito UNA agenda (la elegida);
 * lo demás que hubiera se conserva y se paga aparte.
 */
export function GiftRedeem({ code, options }: { code: string; options: GiftAgendaOption[] }) {
  const router = useRouter();
  const items = useCart((s) => s.items);
  const restore = useCart((s) => s.restore);
  const available = options.filter((option) => option.inStock);
  const [variantId, setVariantId] = useState(available[0]?.variantId ?? '');
  const [going, setGoing] = useState(false);
  // El carrito vive en el navegador: se lee ya montado para no descuadrar el HTML del servidor.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const productId = options[0]?.productId;
  const others = mounted ? items.filter((item) => item.productId !== productId) : [];

  function redeem() {
    const chosen = options.find((option) => option.variantId === variantId && option.inStock);
    if (!chosen) return;
    setGoing(true);
    const item: CartItem = {
      variantId: chosen.variantId,
      productId: chosen.productId,
      slug: chosen.slug,
      name: chosen.name,
      variantName: chosen.variantName,
      priceAmount: chosen.priceAmount,
      currency: chosen.currency,
      image: chosen.image,
      type: chosen.type,
      quantity: 1,
      maxStock: chosen.maxStock,
      maxPerOrder: chosen.maxPerOrder,
    };
    restore([...items.filter((line) => line.productId !== productId), item]);
    router.push(`/checkout?regalo=${encodeURIComponent(code)}`);
  }

  return (
    <div className="mt-8">
      <fieldset>
        <legend className="text-lg font-semibold">Elige el color de tu agenda</legend>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {options.map((option) => {
            const selected = option.variantId === variantId;
            return (
              <label
                key={option.variantId}
                className={`relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border-2 transition ${
                  selected
                    ? 'border-[hsl(var(--primary))] shadow-lg shadow-[hsl(var(--primary))]/15'
                    : 'border-[hsl(var(--border))]'
                } ${option.inStock ? '' : 'cursor-not-allowed opacity-60'}`}
              >
                <input
                  type="radio"
                  name="color"
                  value={option.variantId}
                  checked={selected}
                  disabled={!option.inStock}
                  onChange={() => setVariantId(option.variantId)}
                  className="sr-only"
                />
                <span className="flex aspect-square items-center justify-center bg-[hsl(var(--muted))]">
                  {option.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={option.image}
                      alt={`${option.name}${option.variantName ? ` ${option.variantName}` : ''}`}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span aria-hidden="true" className="text-5xl">📔</span>
                  )}
                </span>
                <span className="flex items-center justify-between gap-3 px-4 py-3">
                  <span className="text-lg font-semibold">{option.variantName ?? option.name}</span>
                  <span
                    className={`text-sm font-semibold ${
                      selected ? 'text-[hsl(var(--primary))]' : 'text-[hsl(var(--muted-foreground))]'
                    }`}
                  >
                    {!option.inStock ? 'Agotada' : selected ? '✓ Elegida' : 'Elegir'}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {others.length > 0 && (
        <p className="mt-5 rounded-lg border border-[hsl(var(--border))] px-4 py-3 text-sm leading-relaxed">
          En tu carrito ya hay otros productos. Tu regalo cubre la agenda y su envío; lo demás se
          paga aparte. Si no los quieres, quítalos en tu carrito antes de confirmar.
        </p>
      )}

      <button
        type="button"
        onClick={redeem}
        disabled={going || !variantId}
        className="mt-6 w-full rounded-xl bg-[hsl(var(--primary))] px-6 py-4 text-lg font-semibold text-[hsl(var(--primary-foreground))] shadow-lg shadow-[hsl(var(--primary))]/20 disabled:opacity-60"
      >
        {going ? 'Un momento…' : 'Continuar: escribir mi domicilio'}
      </button>
    </div>
  );
}
