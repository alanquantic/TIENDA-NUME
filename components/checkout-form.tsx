'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cartItemToGaItem, inferCurrency, itemsValue, setMetaUserData, track } from '@/lib/analytics';
import { readCartToken, useCart, writeCartToken } from '@/lib/cart-store';
import { useToast } from '@/lib/toast-store';
import { formatMoney, toMinor } from '@/lib/money';
import { reportsForSlug, type ReportKey } from '@/lib/report-catalog';
import { REGIMEN_FISCAL, USO_CFDI } from '@/lib/sat-catalog';
import { analyticsCouponLabel } from '@/lib/trial-discount';
import { giftShippingMinor } from '@/lib/gift-code';
import { giftBalanceRemainderMinor } from '@/lib/gift-balance';
import { thresholdSubtotalMinor } from '@/lib/coupon-base';

type BillingInput = {
  rfc: string;
  razonSocial: string;
  regimenFiscal: string;
  usoCfdi: string;
  postalCode: string;
  email: string;
};

type ReportInput = {
  personName: string;
  personBirthDate: string;
  partnerName: string;
  partnerBirthDate: string;
};

export type ShippingRateDTO = {
  id: string;
  name: string;
  amount: string;
  freeOverAmount: string | null;
  countries: string[];
};

const COUNTRIES = [
  ['MX', 'México'],
] as const;

const MEXICO_STATES = [
  'Aguascalientes',
  'Baja California',
  'Baja California Sur',
  'Campeche',
  'Chiapas',
  'Chihuahua',
  'Ciudad de México',
  'Coahuila',
  'Colima',
  'Durango',
  'Estado de México',
  'Guanajuato',
  'Guerrero',
  'Hidalgo',
  'Jalisco',
  'Michoacán',
  'Morelos',
  'Nayarit',
  'Nuevo León',
  'Oaxaca',
  'Puebla',
  'Querétaro',
  'Quintana Roo',
  'San Luis Potosí',
  'Sinaloa',
  'Sonora',
  'Tabasco',
  'Tamaulipas',
  'Tlaxcala',
  'Veracruz',
  'Yucatán',
  'Zacatecas',
] as const;

export type CheckoutPrefill = {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  birthDate: string;
};

export type PaymentMethodDTO = { method: 'mercadopago' | 'paypal'; label: string };

const PAYMENT_METHOD_HINT: Record<PaymentMethodDTO['method'], string> = {
  mercadopago: 'Tarjeta de crédito o débito, OXXO, transferencia o saldo de Mercado Pago.',
  paypal: 'Tu cuenta PayPal o tarjeta a través de PayPal.',
};

export function CheckoutForm({
  shippingRates,
  physicalProductSlugs,
  currency,
  paymentMethods,
  simulate = false,
  prefill = null,
  visitorCountry = null,
  giftCode = null,
}: {
  shippingRates: ShippingRateDTO[];
  physicalProductSlugs: string[];
  currency: string;
  /** Métodos activos en /admin/pagos (con llaves configuradas). */
  paymentMethods: PaymentMethodDTO[];
  simulate?: boolean;
  /** Datos del cliente con sesión iniciada (editable; el checkout sigue siendo de invitado). */
  prefill?: CheckoutPrefill | null;
  /** País según la IP (ISO de dos letras); solo para la coincidencia de anuncios. */
  visitorCountry?: string | null;
  /** Código de una tarjeta de regalo que se viene a canjear (de /regalo/<código>). */
  giftCode?: string | null;
}) {
  const { items, reconcile } = useCart();
  const show = useToast((s) => s.show);
  const [mounted, setMounted] = useState(false);
  const beginFired = useRef(false);
  const shippingFiredFor = useRef<string | null>(null);
  useEffect(() => {
    setMounted(true);
    reconcile().then(({ removed, remapped }) => {
      if (removed > 0) {
        show(`Se quitó ${removed} producto no disponible del carrito.`);
      } else if (remapped > 0) {
        show('Actualizamos tu carrito con el catálogo.');
      }
    });
  }, [reconcile, show]);

  const [email, setEmail] = useState(prefill?.email ?? '');
  const [firstName, setFirstName] = useState(prefill?.firstName ?? '');
  const [lastName, setLastName] = useState(prefill?.lastName ?? '');
  const [phone, setPhone] = useState(prefill?.phone ?? '');
  const [birthDate, setBirthDate] = useState(prefill?.birthDate ?? '');
  const [country, setCountry] = useState('MX');
  const [address, setAddress] = useState({
    line1: '',
    exteriorNumber: '',
    line2: '',
    neighborhood: '',
    crossStreets: '',
    city: '',
    state: '',
    postalCode: '',
  });
  const [shippingRateId, setShippingRateId] = useState('');
  const [discountCode, setDiscountCode] = useState('');
  // Cupón validado con el botón "Aplicar" (solo este se envía al pagar).
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    discountMinor: number;
    /** Tarjeta de regalo: además del descuento cubre el envío estándar. */
    freeShipping: boolean;
    /** Tarjeta de saldo: su saldo completo (lo que no se use se emite en un código nuevo). */
    balanceMinor: number | null;
  } | null>(null);
  const giftCodeTried = useRef(false);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponLoading, setCouponLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState(paymentMethods[0]?.method ?? null);
  const [reportInputs, setReportInputs] = useState<Record<string, ReportInput>>({});
  const [wantsInvoice, setWantsInvoice] = useState(false);
  const [billing, setBilling] = useState<BillingInput>({
    rfc: '',
    razonSocial: '',
    regimenFiscal: '',
    usoCfdi: '',
    postalCode: '',
    email: '',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Una sección por (variante del carrito × reporte generado). Dos productos
   * que compartan un reporte (Membresía y Kit → "¿Quién soy?") aparecen como
   * secciones separadas: el comprador puede regalar uno a otra persona y
   * capturar datos distintos. Los estáticos (agenda/planeador) no piden nada.
   */
  const reportSections = useMemo(() => {
    const sections: {
      sectionKey: string;
      variantId: string;
      reportKey: ReportKey;
      label: string;
      needsPartner: boolean;
      from: string;
    }[] = [];
    for (const item of items) {
      for (const m of reportsForSlug(item.slug)) {
        if (m.kind !== 'generated') continue;
        sections.push({
          sectionKey: `${item.variantId}:${m.report}`,
          variantId: item.variantId,
          reportKey: m.report,
          label: m.label,
          needsPartner: m.needsPartner,
          from: item.name,
        });
      }
    }
    return sections;
  }, [items]);

  // Carrito abandonado: con un correo válido se guarda el carrito (con pausa
  // para no llamar en cada tecla). Best-effort: si falla, el checkout sigue.
  useEffect(() => {
    const trimmed = email.trim();
    if (simulate || items.length === 0 || !/^\S+@\S+\.\S+$/.test(trimmed)) return;
    const timer = setTimeout(() => {
      fetch('/api/cart/guardar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: readCartToken(), email: trimmed, firstName: firstName.trim() || null, items }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { token?: string } | null) => {
          if (data?.token) writeCartToken(data.token);
        })
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [email, firstName, items, simulate]);

  function blankReportInput(): ReportInput {
    return {
      personName: `${firstName} ${lastName}`.trim(),
      personBirthDate: birthDate,
      partnerName: '',
      partnerBirthDate: '',
    };
  }

  function getReportInput(key: string): ReportInput {
    return reportInputs[key] ?? blankReportInput();
  }

  function setReportField(key: string, field: keyof ReportInput, value: string) {
    setReportInputs((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? blankReportInput()), [field]: value },
    }));
  }

  const physicalSlugs = useMemo(
    () => new Set(physicalProductSlugs),
    [physicalProductSlugs],
  );
  const requiresShipping = items.some(
    (item) => item.type === 'physical' || physicalSlugs.has(item.slug),
  );
  const subtotalMinor = items.reduce((s, i) => s + toMinor(i.priceAmount) * i.quantity, 0);
  // El envío gratis por monto no cuenta las tarjetas de regalo (igual que el servidor).
  const freeShippingBaseMinor = thresholdSubtotalMinor(
    items.map((i) => ({ slug: i.slug, totalMinor: toMinor(i.priceAmount) * i.quantity })),
  );

  const applicableRates = useMemo(
    () =>
      shippingRates.filter(
        (rate) => rate.countries.includes(country),
      ),
    [shippingRates, country],
  );

  useEffect(() => {
    if (requiresShipping && applicableRates.length > 0) {
      if (!applicableRates.some((r) => r.id === shippingRateId)) {
        setShippingRateId(applicableRates[0].id);
      }
    }
  }, [applicableRates, requiresShipping, shippingRateId]);

  function ratePriceMinor(r: ShippingRateDTO): number {
    const base = toMinor(r.amount);
    const freeOver = r.freeOverAmount ? toMinor(r.freeOverAmount) : null;
    return freeOver !== null && freeShippingBaseMinor >= freeOver ? 0 : base;
  }

  // Con tarjeta de regalo el envío estándar ya está pagado; de una tarifa más
  // cara solo se cobra la diferencia (el servidor hace la misma cuenta).
  const giftShipping = appliedCoupon?.freeShipping === true;
  // Tarjeta de saldo: paga solo los productos que la aceptan; lo que sobre llega en un código nuevo.
  const giftBalance = appliedCoupon?.balanceMinor != null;
  const balanceLeftMinor = appliedCoupon?.balanceMinor != null
    ? giftBalanceRemainderMinor(appliedCoupon.balanceMinor, appliedCoupon.discountMinor)
    : 0;
  function chargedRateMinor(r: ShippingRateDTO): number {
    const price = ratePriceMinor(r);
    return giftShipping ? giftShippingMinor(price, applicableRates.map(ratePriceMinor)) : price;
  }

  const selectedRate = applicableRates.find((r) => r.id === shippingRateId) ?? null;
  const shippingMinor = requiresShipping && selectedRate ? chargedRateMinor(selectedRate) : 0;
  const discountMinor = appliedCoupon?.discountMinor ?? 0;
  const totalMinor = Math.max(0, subtotalMinor - discountMinor) + shippingMinor;
  // Pedido sin costo (cupón del 100%): no se elige método ni se pasa por pasarela.
  const isFree = !simulate && items.length > 0 && totalMinor === 0;

  async function applyCoupon(code = discountCode) {
    const trimmed = code.trim();
    if (!trimmed) return;
    setCouponError(null);
    setCouponLoading(true);
    try {
      const res = await fetch('/api/checkout/cupon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: trimmed,
          items: items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          email: /^\S+@\S+\.\S+$/.test(email.trim()) ? email.trim() : '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setAppliedCoupon({
          code: data.code,
          discountMinor: data.discountMinor,
          freeShipping: data.freeShipping === true,
          balanceMinor: typeof data.balanceMinor === 'number' ? data.balanceMinor : null,
        });
        setDiscountCode(data.code);
      } else {
        setAppliedCoupon(null);
        setCouponError(data.error ?? 'No se pudo aplicar el cupón.');
      }
    } catch {
      setCouponError('Error de red. Intenta de nuevo.');
    }
    setCouponLoading(false);
  }

  function removeCoupon() {
    setAppliedCoupon(null);
    setDiscountCode('');
    setCouponError(null);
  }

  // Si cambia el carrito, el descuento puede cambiar (o dejar de aplicar): se recalcula.
  const cartKey = items.map((i) => `${i.variantId}:${i.quantity}`).join(',');
  const appliedCode = appliedCoupon?.code;
  useEffect(() => {
    if (appliedCode) void applyCoupon(appliedCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartKey]);

  // Canje de una tarjeta de regalo: el código llega de /regalo/<código> y se
  // aplica solo, una vez, cuando el carrito ya está cargado.
  useEffect(() => {
    if (!giftCode || giftCodeTried.current || !mounted || items.length === 0) return;
    giftCodeTried.current = true;
    // Queda escrito en el campo: si la red falla, basta con dar clic en "Aplicar".
    setDiscountCode(giftCode);
    void applyCoupon(giftCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [giftCode, mounted, items.length]);

  // Coincidencia avanzada de Meta: con los datos que ya conocemos (sesión
  // iniciada) o que el comprador escribió, para que sus eventos se le atribuyan.
  function shareBuyerWithMeta() {
    setMetaUserData({
      email: /^\S+@\S+\.\S+$/.test(email.trim()) ? email.trim() : null,
      phone,
      firstName,
      lastName,
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      // Con envío, el país del envío; lo digital se compra desde cualquier país.
      country: requiresShipping ? country : visitorCountry ?? 'mx',
    });
  }

  // begin_checkout — una vez que el carrito montó y tiene items.
  useEffect(() => {
    if (beginFired.current || !mounted || items.length === 0) return;
    beginFired.current = true;
    shareBuyerWithMeta();
    const gaItems = items.map((i, idx) => cartItemToGaItem(i, idx));
    track('begin_checkout', {
      currency: inferCurrency(gaItems),
      value: itemsValue(gaItems),
      items: gaItems,
      coupon: analyticsCouponLabel(appliedCoupon?.code),
    });
  }, [mounted, items, appliedCoupon]);

  // add_shipping_info — cada vez que cambia el rate seleccionado.
  useEffect(() => {
    if (!selectedRate) return;
    if (shippingFiredFor.current === selectedRate.id) return;
    shippingFiredFor.current = selectedRate.id;
    const gaItems = items.map((i, idx) => cartItemToGaItem(i, idx));
    track('add_shipping_info', {
      currency: inferCurrency(gaItems),
      value: itemsValue(gaItems),
      items: gaItems,
      shipping_tier: selectedRate.name,
    });
  }, [selectedRate, items]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    shareBuyerWithMeta();
    const gaItems = items.map((i, idx) => cartItemToGaItem(i, idx));
    track('add_payment_info', {
      currency: inferCurrency(gaItems),
      value: itemsValue(gaItems),
      items: gaItems,
      payment_type: simulate ? 'simulate' : isFree ? 'free' : (paymentMethod ?? 'none'),
    });
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          firstName,
          lastName,
          phone,
          birthDate: birthDate || null,
          items: items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
          shippingRateId: requiresShipping ? shippingRateId : null,
          shippingAddress: requiresShipping
            ? {
                name: `${firstName} ${lastName}`.trim(),
                line1: address.line1,
                exteriorNumber: address.exteriorNumber.trim(),
                line2: address.line2 || null,
                neighborhood: address.neighborhood.trim() || null,
                crossStreets: address.crossStreets.trim() || null,
                city: address.city,
                state: address.state || null,
                postalCode: address.postalCode,
                country,
                phone: phone || null,
              }
            : null,
          discountCode: appliedCoupon?.code ?? null,
          cartToken: readCartToken(),
          paymentMethod: simulate || isFree ? null : paymentMethod,
          reports: reportSections.map((s) => {
            const inp = getReportInput(s.sectionKey);
            return {
              variantId: s.variantId,
              reportKey: s.reportKey,
              person: { name: inp.personName.trim(), birthDate: inp.personBirthDate },
              ...(s.needsPartner
                ? { partner: { name: inp.partnerName.trim(), birthDate: inp.partnerBirthDate } }
                : {}),
            };
          }),
          requiresInvoice: wantsInvoice,
          billingInfo: wantsInvoice
            ? {
                rfc: billing.rfc.trim(),
                razonSocial: billing.razonSocial.trim(),
                regimenFiscal: billing.regimenFiscal,
                usoCfdi: billing.usoCfdi,
                postalCode: billing.postalCode.trim(),
                email: billing.email.trim() || email,
              }
            : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'No se pudo procesar el pedido.');
        setLoading(false);
        return;
      }
      window.location.href = data.url;
    } catch {
      setError('Error de red. Intenta de nuevo.');
      setLoading(false);
    }
  }

  const submitDisabled =
    loading ||
    (requiresShipping && applicableRates.length === 0) ||
    (!simulate && !isFree && !paymentMethod);
  const submitLabel = loading ? 'Procesando…' : simulate ? 'Simular compra' : isFree ? 'Confirmar pedido' : 'Pagar';

  // Barra de pago fija en móvil: se activa cuando el formulario es válido
  // (todos los campos obligatorios llenos) y se oculta al llegar al botón real.
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [formValid, setFormValid] = useState(false);
  const [submitInView, setSubmitInView] = useState(false);
  useEffect(() => {
    // Barato: solo revisa `required`/`type` de los campos; React no re-renderiza si no cambia.
    setFormValid(formRef.current?.checkValidity() ?? false);
  });
  useEffect(() => {
    const button = submitRef.current;
    if (!button || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setSubmitInView(entry.isIntersecting), {
      rootMargin: '0px 0px 80px 0px',
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [mounted, items.length]);

  if (!mounted) return null;
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[hsl(var(--border))] p-12 text-center">
        <p className="text-[hsl(var(--muted-foreground))]">Tu carrito está vacío.</p>
        {giftCode ? (
          // Llegó con su tarjeta de regalo pero sin elegir la agenda: se le regresa a elegirla.
          <Link
            href={`/regalo/${encodeURIComponent(giftCode)}`}
            className="mt-4 inline-block rounded-lg bg-[hsl(var(--primary))] px-5 py-2.5 font-medium text-[hsl(var(--primary-foreground))]"
          >
            🎁 Elegir mi agenda de regalo
          </Link>
        ) : (
          <Link href="/" className="mt-4 inline-block underline underline-offset-4">
            Ver catálogo
          </Link>
        )}
      </div>
    );
  }

  const inputCls =
    'w-full rounded-lg border border-[hsl(var(--border))] bg-transparent px-3 py-2.5 text-base';
  const labelCls = 'mb-1 text-sm font-medium';

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onInput={() => setFormValid(formRef.current?.checkValidity() ?? false)}
      className="grid lg:grid-cols-3 gap-8 pb-24 lg:pb-0"
    >
      <div className="lg:col-span-2 space-y-8">
        {giftShipping && (
          <div className="rounded-xl border-2 border-green-600/50 bg-green-600/10 p-4 sm:p-5">
            <p className="text-base font-semibold">🎁 Estás canjeando una tarjeta de regalo</p>
            <p className="mt-1 text-sm leading-relaxed">
              Escribe tus datos y el domicilio donde quieres recibir tu Agenda Numerológica 2027.
              Tu agenda y su envío estándar ya están pagados
              {totalMinor === 0 ? (
                <>: <strong>no tienes que pagar nada</strong>.</>
              ) : (
                <>; lo demás de tu carrito se paga aparte.</>
              )}
            </p>
          </div>
        )}
        {/* data-clarity-mask: Clarity graba la visita sin los datos de la persona. */}
        <section data-clarity-mask="true" className="space-y-3">
          <h2 className="text-xl font-semibold">Tus datos</h2>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col">
              <span className={labelCls}>
                Nombre(s) <Req />
              </span>
              <input
                required
                placeholder="Nombre(s)"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className={inputCls}
              />
            </label>
            <label className="flex flex-col">
              <span className={labelCls}>
                Apellidos <Req />
              </span>
              <input
                required
                placeholder="Apellidos"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className={inputCls}
              />
            </label>
          </div>
          <label className="flex flex-col">
            <span className={labelCls}>
              Correo <Req />
            </span>
            <input
              type="email"
              required
              placeholder="tu@correo.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={shareBuyerWithMeta}
              className={inputCls}
            />
            <span className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
              Guardamos tu carrito con este correo para recordártelo si no terminas la compra.
            </span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col">
              <span className={labelCls}>
                Teléfono <Req />
              </span>
              <input
                required
                type="tel"
                placeholder="Teléfono"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={inputCls}
              />
            </label>
            <label className="flex flex-col">
              <span className={labelCls}>Fecha de nacimiento</span>
              <input
                type="date"
                value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)}
                className={inputCls}
              />
            </label>
          </div>
          <div className="rounded-xl border-2 border-[hsl(var(--accent))] bg-[hsl(var(--secondary))] p-4">
            <p className="text-base font-semibold">
              📧 Escribe bien tu correo electrónico
            </p>
            <p className="mt-1 text-sm leading-relaxed">
              A este correo te llegará la <strong>confirmación de tu compra</strong> y
              tus <strong>reportes y/o accesos</strong>. Revísalo con calma antes de
              continuar. No necesitas crear una cuenta.
            </p>
          </div>
        </section>

        {reportSections.length > 0 && (
          <section data-clarity-mask="true" className="space-y-4">
            <div>
              <h2 className="text-xl font-semibold">Datos para tus reportes</h2>
              <div className="mt-3 rounded-xl border-2 border-[hsl(var(--primary))] bg-[hsl(var(--primary-soft))] p-4">
                <p className="text-base font-semibold text-[hsl(var(--primary))]">
                  ✍️ Importante: estos datos se usan para crear tus reportes
                </p>
                <p className="mt-1 text-sm leading-relaxed">
                  El nombre completo y la fecha de nacimiento que escribas aquí aparecerán
                  en tu reporte y se usan para hacer los cálculos. Por favor revisa con
                  calma que estén escritos correctamente antes de pagar.
                </p>
              </div>
              <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
                Cada reporte se genera por separado: puedes usar una persona distinta en cada uno.
                Por defecto usamos tu nombre.
              </p>
            </div>

            {reportSections.map((s) => {
              const inp = getReportInput(s.sectionKey);
              return (
                <div
                  key={s.sectionKey}
                  className="space-y-3 rounded-xl border border-[hsl(var(--border))] p-4"
                >
                  <div>
                    <p className="text-base font-semibold text-[hsl(var(--primary))]">{s.label}</p>
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">
                      Incluido en: {s.from}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col">
                      <span className={labelCls}>
                        Nombre completo <Req />
                      </span>
                      <input
                        required
                        placeholder="Nombre completo"
                        value={inp.personName}
                        onChange={(e) =>
                          setReportField(s.sectionKey, 'personName', e.target.value)
                        }
                        className={inputCls}
                      />
                    </label>
                    <label className="flex flex-col">
                      <span className={labelCls}>
                        Fecha de nacimiento <Req />
                      </span>
                      <input
                        required
                        type="date"
                        value={inp.personBirthDate}
                        onChange={(e) =>
                          setReportField(s.sectionKey, 'personBirthDate', e.target.value)
                        }
                        className={inputCls}
                      />
                    </label>
                  </div>

                  {s.needsPartner && (
                    <div className="space-y-3 border-t border-[hsl(var(--border))] pt-3">
                      <p className="text-sm font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                        Datos de la pareja
                      </p>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="flex flex-col">
                          <span className={labelCls}>
                            Nombre completo de la pareja <Req />
                          </span>
                          <input
                            required
                            placeholder="Nombre completo de la pareja"
                            value={inp.partnerName}
                            onChange={(e) =>
                              setReportField(s.sectionKey, 'partnerName', e.target.value)
                            }
                            className={inputCls}
                          />
                        </label>
                        <label className="flex flex-col">
                          <span className={labelCls}>
                            Fecha de nacimiento de la pareja <Req />
                          </span>
                          <input
                            required
                            type="date"
                            value={inp.partnerBirthDate}
                            onChange={(e) =>
                              setReportField(s.sectionKey, 'partnerBirthDate', e.target.value)
                            }
                            className={inputCls}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        )}

        {requiresShipping && (
          <section data-clarity-mask="true" className="space-y-3">
            <h2 className="text-xl font-semibold">Dirección de envío</h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex min-w-0 flex-col">
                <span className={labelCls}>Calle <Req /></span>
                <input
                  required
                  placeholder="Calle"
                  value={address.line1}
                  onChange={(e) => setAddress({ ...address, line1: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="flex min-w-0 flex-col">
                <span className={labelCls}>Número exterior <Req /></span>
                <input
                  required
                  placeholder="Ej. 123 o S/N"
                  value={address.exteriorNumber}
                  onChange={(e) => setAddress({ ...address, exteriorNumber: e.target.value })}
                  className={inputCls}
                />
              </label>
            </div>
            <input
              placeholder="Interior (opcional)"
              value={address.line2}
              onChange={(e) => setAddress({ ...address, line2: e.target.value })}
              className={inputCls}
            />
            <label className="flex flex-col">
              <span className={labelCls}>Colonia (opcional)</span>
              <input
                placeholder="Colonia"
                value={address.neighborhood}
                onChange={(e) => setAddress({ ...address, neighborhood: e.target.value })}
                className={inputCls}
              />
            </label>
            <label className="flex flex-col">
              <span className={labelCls}>Entre calles y referencias para localizar tu domicilio</span>
              <input
                placeholder="Ej. entre Av. Juárez y Calle Hidalgo, frente al parque"
                value={address.crossStreets}
                onChange={(e) => setAddress({ ...address, crossStreets: e.target.value })}
                className={inputCls}
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col">
                <span className={labelCls}>
                  Ciudad <Req />
                </span>
                <input
                  required
                  placeholder="Ciudad"
                  value={address.city}
                  onChange={(e) => setAddress({ ...address, city: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="flex flex-col">
                <span className={labelCls}>
                  Estado <Req />
                </span>
                <select
                  required
                  value={address.state}
                  onChange={(e) => setAddress({ ...address, state: e.target.value })}
                  className={inputCls}
                >
                  <option value="" disabled>
                    Selecciona tu estado
                  </option>
                  {MEXICO_STATES.map((state) => (
                    <option key={state} value={state}>
                      {state}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col">
                <span className={labelCls}>
                  Código postal <Req />
                </span>
                <input
                  required
                  placeholder="Código postal"
                  value={address.postalCode}
                  onChange={(e) => setAddress({ ...address, postalCode: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="flex flex-col">
                <span className={labelCls}>
                  País <Req />
                </span>
                <select
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className={inputCls}
                >
                  {COUNTRIES.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <h3 className="font-medium pt-2">Método de envío</h3>
            {applicableRates.length === 0 ? (
              <p className="text-sm text-red-500">
                No hay envío disponible para este país todavía.
              </p>
            ) : (
              <div className="space-y-2">
                {applicableRates.map((r) => (
                  <label
                    key={r.id}
                    className="flex items-center justify-between rounded-lg border border-[hsl(var(--border))] px-3 py-2 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="shipping"
                        checked={shippingRateId === r.id}
                        onChange={() => setShippingRateId(r.id)}
                      />
                      {r.name}
                    </span>
                    <span className="font-medium">
                      {chargedRateMinor(r) === 0
                        ? giftShipping ? 'Incluido en tu regalo' : 'Gratis'
                        : formatMoney(chargedRateMinor(r), currency)}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Enmascarada en Clarity: un código de tarjeta de regalo es dinero al portador. */}
        <section data-clarity-mask="true" className="space-y-2">
          <h2 className="text-xl font-semibold">Cupón o tarjeta de regalo</h2>
          {appliedCoupon ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-green-600/40 bg-green-600/10 px-3 py-2.5 text-sm">
              <span>
                ✓ {giftShipping || giftBalance ? 'Tarjeta de regalo' : 'Cupón'} <strong>{appliedCoupon.code}</strong>{' '}
                {giftShipping || giftBalance ? 'aplicada' : 'aplicado'}:{' '}
                <strong>-{formatMoney(appliedCoupon.discountMinor, currency)}</strong>
                {giftShipping ? ' y envío estándar incluido' : ''}
                {giftBalance && balanceLeftMinor > 0 ? (
                  <>
                    . Te sobran <strong>{formatMoney(balanceLeftMinor, currency)}</strong>: al
                    confirmarse el pago te llegan en un código nuevo.
                  </>
                ) : null}
              </span>
              <button
                type="button"
                onClick={removeCoupon}
                className="shrink-0 text-[hsl(var(--muted-foreground))] underline-offset-4 hover:underline"
              >
                Quitar
              </button>
            </div>
          ) : (
            <div className="flex gap-2">
              <input
                placeholder="Código de descuento o de tarjeta de regalo (opcional)"
                value={discountCode}
                onChange={(e) => {
                  setDiscountCode(e.target.value.toUpperCase());
                  setCouponError(null);
                }}
                onKeyDown={(e) => {
                  // Enter aplica el cupón en vez de enviar todo el checkout.
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void applyCoupon();
                  }
                }}
                className={inputCls}
              />
              <button
                type="button"
                onClick={() => applyCoupon()}
                disabled={couponLoading || !discountCode.trim()}
                className="shrink-0 rounded-lg bg-[hsl(var(--primary))] px-5 font-semibold text-[hsl(var(--primary-foreground))] disabled:opacity-50"
              >
                {couponLoading ? 'Aplicando…' : 'Aplicar'}
              </button>
            </div>
          )}
          {couponError && <p className="text-sm text-red-500">{couponError}</p>}
        </section>

        <section data-clarity-mask="true" className="space-y-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={wantsInvoice}
              onChange={(e) => setWantsInvoice(e.target.checked)}
            />
            <span className="font-semibold">Requiero factura (CFDI)</span>
          </label>

          {wantsInvoice && (
            <div className="space-y-3 rounded-xl border border-[hsl(var(--border))] p-4">
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Datos fiscales del receptor. Deben coincidir con tu Constancia de Situación Fiscal.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col">
                  <span className={labelCls}>
                    RFC <Req />
                  </span>
                  <input
                    required
                    placeholder="RFC"
                    value={billing.rfc}
                    onChange={(e) =>
                      setBilling({ ...billing, rfc: e.target.value.toUpperCase() })
                    }
                    className={inputCls}
                  />
                </label>
                <label className="flex flex-col">
                  <span className={labelCls}>
                    Razón social / Nombre fiscal <Req />
                  </span>
                  <input
                    required
                    placeholder="Razón social / Nombre fiscal"
                    value={billing.razonSocial}
                    onChange={(e) => setBilling({ ...billing, razonSocial: e.target.value })}
                    className={inputCls}
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col">
                  <span className={labelCls}>
                    Régimen fiscal <Req />
                  </span>
                  <select
                    required
                    value={billing.regimenFiscal}
                    onChange={(e) => setBilling({ ...billing, regimenFiscal: e.target.value })}
                    className={inputCls}
                  >
                    <option value="">Selecciona…</option>
                    {REGIMEN_FISCAL.map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col">
                  <span className={labelCls}>
                    Uso de CFDI <Req />
                  </span>
                  <select
                    required
                    value={billing.usoCfdi}
                    onChange={(e) => setBilling({ ...billing, usoCfdi: e.target.value })}
                    className={inputCls}
                  >
                    <option value="">Selecciona…</option>
                    {USO_CFDI.map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col">
                  <span className={labelCls}>
                    Código postal fiscal <Req />
                  </span>
                  <input
                    required
                    inputMode="numeric"
                    placeholder="Código postal fiscal"
                    value={billing.postalCode}
                    onChange={(e) => setBilling({ ...billing, postalCode: e.target.value })}
                    className={inputCls}
                  />
                </label>
                <input
                  type="email"
                  placeholder="Correo para la factura (opcional)"
                  value={billing.email}
                  onChange={(e) => setBilling({ ...billing, email: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>
          )}
        </section>
      </div>

      <aside className="h-fit border border-[hsl(var(--border))] rounded-xl p-6 space-y-3">
        <h2 className="text-xl font-semibold">Resumen</h2>
        <ul className="space-y-1 text-sm">
          {items.map((i) => (
            <li key={i.variantId} className="flex justify-between gap-2">
              <span className="truncate">
                {i.name} × {i.quantity}
              </span>
              <span className="whitespace-nowrap">{formatMoney(toMinor(i.priceAmount) * i.quantity, currency)}</span>
            </li>
          ))}
        </ul>
        <div className="border-t border-[hsl(var(--border))] pt-3 space-y-1 text-sm">
          <Row label="Subtotal" value={formatMoney(subtotalMinor, currency)} />
          {appliedCoupon && (
            <Row
              label={
                giftShipping || giftBalance ? 'Tarjeta de regalo' : `Descuento (${appliedCoupon.code})`
              }
              value={`-${formatMoney(appliedCoupon.discountMinor, currency)}`}
            />
          )}
          {requiresShipping && (
            <Row
              label="Envío"
              value={
                shippingMinor === 0
                  ? giftShipping ? 'Incluido en tu regalo' : 'Gratis'
                  : formatMoney(shippingMinor, currency)
              }
            />
          )}
        </div>
        <div className="border-t border-[hsl(var(--border))] pt-3 flex justify-between font-semibold">
          <span>Total</span>
          <span>{formatMoney(totalMinor, currency)}</span>
        </div>
        {!appliedCoupon && discountCode.trim() && (
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            Da clic en &ldquo;Aplicar&rdquo; para usar tu cupón.
          </p>
        )}

        {!simulate && !isFree && (
          <fieldset className="space-y-2 border-t border-[hsl(var(--border))] pt-3">
            <legend className="mb-2 text-sm font-semibold">Método de pago</legend>
            {paymentMethods.length === 0 ? (
              <p className="rounded-lg bg-[hsl(var(--muted))] px-3 py-2 text-sm text-[hsl(var(--muted-foreground))]">
                Por ahora no hay métodos de pago disponibles. Intenta más tarde.
              </p>
            ) : (
              paymentMethods.map((m) => (
                <label
                  key={m.method}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm transition ${
                    paymentMethod === m.method
                      ? 'border-[hsl(var(--primary))] bg-[hsl(var(--primary-soft))]'
                      : 'border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]'
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMethod"
                    value={m.method}
                    checked={paymentMethod === m.method}
                    onChange={() => setPaymentMethod(m.method)}
                    className="mt-0.5 accent-[hsl(var(--primary))]"
                  />
                  <span>
                    <span className="block font-medium">{m.label}</span>
                    <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                      {PAYMENT_METHOD_HINT[m.method]}
                    </span>
                  </span>
                </label>
              ))
            )}
          </fieldset>
        )}

        <p className="rounded-lg bg-[hsl(var(--primary-soft))] px-3 py-2.5 text-sm leading-relaxed">
          📩 Al terminar tu compra, <strong>revisa y mantente al pendiente de tu
          correo</strong>: ahí encontrarás tus reportes y/o accesos.
        </p>
        {simulate && (
          <p className="rounded-lg bg-[hsl(var(--muted))] px-3 py-2 text-sm text-[hsl(var(--muted-foreground))]">
            🧪 Modo de prueba: se simula un pago exitoso, no se cobra nada.
          </p>
        )}
        {error && <p className="text-sm text-red-500">{error}</p>}
        <button
          ref={submitRef}
          type="submit"
          disabled={submitDisabled}
          className="w-full rounded-lg bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] px-5 py-3.5 text-lg font-semibold disabled:opacity-50"
        >
          {submitLabel}
        </button>
        <p className="text-sm text-[hsl(var(--muted-foreground))] text-center">
          {simulate
            ? 'Compra de prueba sin cargo.'
            : isFree
              ? 'Tu pedido no tiene costo; no se te cobrará nada.'
              : `🔒 Pago seguro${
                paymentMethod
                  ? ` con ${paymentMethods.find((m) => m.method === paymentMethod)?.label}`
                  : ''
              }.`}
        </p>
      </aside>

      {/* Móvil: botón de pago siempre a mano hasta llegar al botón real. */}
      <div
        aria-hidden={submitInView}
        className={`fixed inset-x-0 bottom-0 z-40 border-t border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.08)] transition-transform duration-200 lg:hidden ${
          submitInView ? 'pointer-events-none translate-y-full' : 'translate-y-0'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-[hsl(var(--muted-foreground))]">Total</div>
            <div className="text-lg font-semibold">{formatMoney(totalMinor, currency)}</div>
          </div>
          <button
            type="submit"
            tabIndex={submitInView ? -1 : 0}
            disabled={submitDisabled || !formValid}
            className="rounded-lg bg-[hsl(var(--primary))] px-6 py-3 text-base font-semibold text-[hsl(var(--primary-foreground))] disabled:opacity-50"
          >
            {submitLabel}
          </button>
        </div>
        {!formValid && (
          <p className="mt-1.5 text-xs text-[hsl(var(--muted-foreground))]">Completa los campos obligatorios (*) para pagar.</p>
        )}
      </div>
    </form>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span className="text-[hsl(var(--muted-foreground))]">{label}</span>
      <span>{value}</span>
    </div>
  );
}

function Req() {
  return <span className="text-red-500">*</span>;
}
