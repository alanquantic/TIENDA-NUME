import { z } from 'zod';
import { REGIMEN_FISCAL_CODES, USO_CFDI_CODES } from './sat-catalog';
import { MAX_ATTRIBUTES, MAX_VARIANTS, attributeKey, comboKey } from './variations';

export const checkoutLineSchema = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(99),
});

/** Datos fiscales para factura (CFDI 4.0). */
export const billingInfoSchema = z.object({
  rfc: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(
      z
        .string()
        .regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/, 'RFC inválido (12 o 13 caracteres).'),
    ),
  razonSocial: z.string().trim().min(1, 'La razón social es obligatoria.'),
  regimenFiscal: z.enum(REGIMEN_FISCAL_CODES as [string, ...string[]], {
    message: 'Selecciona un régimen fiscal.',
  }),
  usoCfdi: z.enum(USO_CFDI_CODES as [string, ...string[]], {
    message: 'Selecciona un uso de CFDI.',
  }),
  postalCode: z.string().trim().regex(/^\d{5}$/, 'Código postal inválido (5 dígitos).'),
  email: z.string().email('Correo inválido.').nullish().or(z.literal('')),
});

export type BillingInfo = z.infer<typeof billingInfoSchema>;

export const shippingAddressSchema = z.object({
  name: z.string().min(1),
  line1: z.string().min(1),
  exteriorNumber: z.string().trim().min(1, 'El número exterior es obligatorio.').nullish(),
  line2: z.string().nullish(),
  neighborhood: z.string().trim().nullish(),
  crossStreets: z.string().trim().nullish(),
  city: z.string().min(1),
  state: z.string().trim().min(1, 'Selecciona un estado.'),
  postalCode: z.string().min(1),
  country: z.string().length(2),
  phone: z.string().nullish(),
});

export const reportPersonSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio.'),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de nacimiento inválida.'),
});

/**
 * Datos de un reporte, indexados por (variantId, reportKey): cada ítem del
 * carrito que entregue un reporte generado necesita su propia captura, incluso
 * si dos productos comparten el mismo reportKey (Membresía + Kit → "quien-soy"
 * se capturan por separado, típicamente porque uno es regalo para otra persona).
 */
export const reportInputSchema = z.object({
  variantId: z.string().uuid(),
  reportKey: z.string().trim().min(1),
  person: reportPersonSchema,
  partner: reportPersonSchema.nullish(),
});

export const checkoutSchema = z
  .object({
    email: z.string().email(),
    firstName: z.string().trim().min(1, 'El nombre es obligatorio.'),
    lastName: z.string().trim().min(1, 'Los apellidos son obligatorios.'),
    phone: z.string().trim().min(6, 'El teléfono es obligatorio.'),
    // Fecha de nacimiento en formato YYYY-MM-DD (opcional).
    birthDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida.')
      .nullish()
      .or(z.literal('')),
    items: z.array(checkoutLineSchema).min(1),
    shippingRateId: z.string().uuid().nullish(),
    shippingAddress: shippingAddressSchema.nullish(),
    discountCode: z.string().trim().min(1).nullish(),
    // Pasarela elegida (se valida contra los métodos activos en /admin/pagos).
    paymentMethod: z.enum(['mercadopago', 'paypal']).nullish(),
    // Datos por reporte (persona y, si aplica, pareja), indexados por variantId.
    reports: z.array(reportInputSchema).nullish(),
    // Facturación (opcional). Si requiresInvoice = true, billingInfo es obligatorio.
    requiresInvoice: z.boolean().default(false),
    billingInfo: billingInfoSchema.nullish(),
    // Carrito guardado del checkout (carrito abandonado), para ligarlo al pedido.
    cartToken: z.string().max(64).nullish(),
  })
  .refine((d) => !d.requiresInvoice || !!d.billingInfo, {
    message: 'Faltan los datos fiscales para la factura.',
    path: ['billingInfo'],
  });

export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type ShippingAddress = z.infer<typeof shippingAddressSchema>;

// ── Admin: alta de producto ─────────────────────────────────────

const adminMoney = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Precio inválido (ej. 9.99).');

/** Imagen: URL absoluta o ruta de /public (p. ej. /images/numerathum/espejo.svg). */
const adminImageUrl = z
  .string()
  .trim()
  .refine((v) => (v.startsWith('/') && !v.startsWith('//')) || z.url().safeParse(v).success, {
    message: 'Imagen inválida: usa una URL completa (https://…) o una ruta que empiece con /.',
  });

/** Una variante del formulario (con `id` si ya existe en la BD). */
export const adminVariantSchema = z.object({
  id: z.string().uuid().nullish(),
  name: z.string().trim().min(1, 'Cada variación necesita un nombre.'),
  attributes: z.record(z.string(), z.string().trim().min(1)),
  price: adminMoney,
  salePrice: adminMoney.nullish().or(z.literal('')),
  stock: z.number().int().min(0).nullish(),
  sku: z.string().trim().max(80).nullish().or(z.literal('')),
  isDefault: z.boolean().default(false),
});

/** Variaciones por atributos. Desactivadas = una sola variante "Default". */
export const adminVariationsSchema = z
  .object({
    enabled: z.boolean().default(false),
    attributes: z
      .array(
        z.object({
          name: z.string().trim().min(1, 'Cada atributo necesita un nombre.'),
          values: z
            .array(z.string().trim().min(1))
            .min(1, 'Cada atributo necesita al menos un valor.'),
        }),
      )
      .max(MAX_ATTRIBUTES, `Máximo ${MAX_ATTRIBUTES} atributos.`)
      .default([]),
    variants: z.array(adminVariantSchema).max(MAX_VARIANTS, `Máximo ${MAX_VARIANTS} variaciones.`).default([]),
  })
  .superRefine((v, ctx) => {
    if (!v.enabled) return;
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message, path: ['variations'] });
    if (v.attributes.length === 0) return issue('Agrega al menos un atributo (p. ej. Color).');
    if (v.variants.length === 0) return issue('Genera al menos una variación.');

    const attrs = v.attributes.map((a) => ({ key: attributeKey(a.name), name: a.name, values: a.values }));
    if (new Set(attrs.map((a) => a.key)).size !== attrs.length) {
      return issue('Hay atributos con el mismo nombre.');
    }
    const seen = new Set<string>();
    const skus = new Set<string>();
    for (const variant of v.variants) {
      for (const attr of attrs) {
        const value = variant.attributes[attr.key];
        if (!value || !attr.values.some((x) => x.toLowerCase() === value.toLowerCase())) {
          return issue(`La variación "${variant.name}" no tiene un valor válido de ${attr.name}.`);
        }
      }
      const key = comboKey(attrs, variant.attributes);
      if (seen.has(key)) return issue(`La combinación de "${variant.name}" está repetida.`);
      seen.add(key);
      if (variant.salePrice && parseFloat(variant.salePrice) >= parseFloat(variant.price)) {
        return issue(`En "${variant.name}", el precio de oferta debe ser menor que el regular.`);
      }
      if (variant.sku) {
        if (skus.has(variant.sku)) return issue(`El SKU "${variant.sku}" está repetido.`);
        skus.add(variant.sku);
      }
    }
    if (v.variants.filter((x) => x.isDefault).length > 1) {
      return issue('Solo una variación puede ser la predeterminada.');
    }
  });

export type AdminVariationsInput = z.infer<typeof adminVariationsSchema>;

export const adminProductSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre es obligatorio.'),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug inválido (usa minúsculas, números y guiones).'),
    description: z.string().trim().nullish(),
    shortDescription: z.string().trim().max(600, 'La descripción corta admite hasta 600 caracteres.').nullish(),
    type: z.enum(['digital', 'physical']),
    categoryId: z.string().uuid().nullish(),
    price: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Precio inválido (ej. 9.99).'),
    currency: z.string().length(3).default('MXN'),
    imageUrl: adminImageUrl.nullish().or(z.literal('')),
    imageUrls: z.array(adminImageUrl).nullish(),
    status: z.enum(['draft', 'active', 'archived']).default('active'),
    // Digital
    fileUrl: z.string().url().nullish().or(z.literal('')),
    fileName: z.string().trim().nullish(),
    downloadLimit: z.number().int().positive().nullish(),
    // PDF con contraseña (el correo de compra) y sin enlace público.
    protectFile: z.boolean().default(false),
    // Oferta (opcional). Fechas en ISO; vacías = sin límite en ese extremo.
    salePrice: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/, 'Precio de oferta inválido (ej. 7.99).')
      .nullish()
      .or(z.literal('')),
    saleStartsAt: z.iso.datetime({ offset: true }).nullish().or(z.literal('')),
    saleEndsAt: z.iso.datetime({ offset: true }).nullish().or(z.literal('')),
    // Físico. null/vacío = sin control de inventario (siempre disponible).
    stock: z.number().int().min(0).nullish(),
    variations: adminVariationsSchema.nullish(),
  })
  .refine((d) => !d.salePrice || parseFloat(d.salePrice) < parseFloat(d.price), {
    message: 'El precio de oferta debe ser menor que el precio regular.',
    path: ['salePrice'],
  })
  .refine(
    (d) =>
      !d.saleStartsAt || !d.saleEndsAt || new Date(d.saleStartsAt) < new Date(d.saleEndsAt),
    { message: 'La oferta debe terminar después de empezar.', path: ['saleEndsAt'] },
  )
  .refine(
    (d) =>
      d.type !== 'digital' ||
      ((!d.fileUrl && !d.fileName) || (!!d.fileUrl && !!d.fileName)),
    {
      message: 'Si capturas un archivo digital, incluye URL y nombre de archivo.',
      path: ['fileUrl'],
    },
  )
  .refine((d) => !d.protectFile || d.type !== 'digital' || !d.fileUrl || !!d.downloadLimit, {
    message: 'Un archivo protegido necesita límite de descargas (por ejemplo, 5).',
    path: ['downloadLimit'],
  });

export type AdminProductInput = z.infer<typeof adminProductSchema>;

// ── Admin: alta de cupón ────────────────────────────────────────

export const adminCouponSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2)
      .regex(/^[A-Za-z0-9_-]+$/, 'Solo letras, números, guion y guion bajo.'),
    type: z.enum(['percent', 'fixed']),
    value: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Valor inválido.'),
    // 'cart' = total del carrito; 'product' = solo un producto.
    scope: z.enum(['cart', 'product']).default('cart'),
    productId: z.string().uuid().nullish().or(z.literal('')),
    minSubtotal: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish().or(z.literal('')),
    maxRedemptions: z.number().int().positive().nullish(),
    maxRedemptionsPerEmail: z.number().int().positive().max(2147483647).nullish(),
    expiresAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal('')),
    isActive: z.boolean().default(true),
  })
  .refine((d) => d.scope !== 'product' || !!d.productId, {
    message: 'Elige el producto al que aplica el cupón.',
    path: ['productId'],
  });

export type AdminCouponInput = z.infer<typeof adminCouponSchema>;

// ── Admin: métodos de pago ──────────────────────────────────────

export const adminPaymentSettingSchema = z.object({
  method: z.enum(['mercadopago', 'paypal']),
  isEnabled: z.boolean(),
  mode: z.enum(['sandbox', 'production']),
});

export type AdminPaymentSettingInput = z.infer<typeof adminPaymentSettingSchema>;

// ── Admin: tarifas de envío ─────────────────────────────────────

const moneyString = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Monto inválido (ej. 150 o 150.00).');

export const adminShippingRateSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio.'),
  // Códigos ISO de 2 letras; [] = cualquier país.
  countries: z.array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'País inválido (usa códigos de 2 letras, ej. MX).')),
  amount: moneyString,
  freeOverAmount: moneyString.nullish().or(z.literal('')),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
});

export type AdminShippingRateInput = z.infer<typeof adminShippingRateSchema>;
