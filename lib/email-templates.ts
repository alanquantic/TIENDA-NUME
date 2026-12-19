import { config } from './config';
import { formatDecimal } from './money';
import { GIFT_CODE_EXPIRES_LABEL, isGiftCode, maskGiftCode, type GiftCardLinks } from './gift-code';
import { isGiftBalanceCode, type GiftBalanceCard } from './gift-balance';
import { POSTAL_NAVIDAD_URL, isPostalNavidadActive } from './navidad';
import { visibleVariantName } from './variant-name';

// Paleta de tienda.numerologia-cotidiana.com en HEX para correo (los clientes no leen variables CSS).
const BRAND = {
  purple: '#693061',
  text: '#333333',
  muted: '#515151',
  bg: '#f4f2f6',
  card: '#ffffff',
  border: '#e9e6ed',
  soft: '#f4f2f6',
  green: '#15803d',
  red: '#b91c1c',
  noteBg: '#faf6f9',
  noteBorder: '#966e90',
};

// Logo de marca en blanco (330×81, fondo transparente) servido desde /public.
// Debe ser una URL absoluta y pública: en local apunta a localhost y no carga en
// clientes de correo reales.
const LOGO_URL = `${config.appUrl}/images/logo-numerologia-cotidiana-blanco.png`;
const EMAIL_STORE_NAME = 'Tienda Numerología Cotidiana';

// Tarjeta de regalo: tonos de la postal de Navidad (vino y dorado) sobre la marca.
const GIFT = {
  wine: '#7b1e2e',
  gold: '#c9a24a',
  goldSoft: '#f3e2b3',
  cream: '#fbf6ec',
  border: '#e8d9b5',
};

/**
 * Foto de la agenda para los correos de regalo (JPG: Outlook no muestra WebP).
 * En Navidad, la de temporada; después, la foto normal de las dos portadas.
 */
function giftHeroImage(now: Date = new Date()): string {
  const file = isPostalNavidadActive(now) ? 'navidad-2027-agendas.jpg' : 'agenda-2027.jpg';
  return `${config.appUrl}/images/correos/${file}`;
}

function giftHero(alt: string, now?: Date): string {
  return `<img src="${giftHeroImage(now)}" width="544" alt="${esc(alt)}"
    style="display:block;width:100%;max-width:544px;height:auto;border:0;outline:none;text-decoration:none;">`;
}

export type EmailAddress = {
  name?: string;
  line1?: string;
  exteriorNumber?: string | null;
  line2?: string | null;
  neighborhood?: string | null;
  crossStreets?: string | null;
  city?: string;
  state?: string | null;
  postalCode?: string;
  country?: string;
  phone?: string | null;
};

export type OrderEmailItem = {
  name: string;
  variantName: string | null;
  quantity: number;
  totalAmount: string;
  type: 'digital' | 'physical';
};

export type OrderEmailData = {
  number: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  currency: string;
  items: OrderEmailItem[];
  subtotalAmount: string;
  discountAmount: string;
  discountCode: string | null;
  shippingAmount: string;
  taxAmount: string;
  totalAmount: string;
  requiresShipping: boolean;
  shippingMethod: string | null;
  shippingAddress: EmailAddress | null;
  // Con `password`, el archivo está protegido y se abre con ella.
  downloads: { name: string; url: string; password?: string; limit?: number | null }[];
  reports?: { name: string; url: string }[];
  pendingReports?: { name: string }[];
  // Avisos según lo comprado (membresía, licencia, certificación).
  notes?: string[];
  /** Códigos de las tarjetas de regalo compradas en este pedido (solo para quien compra). */
  giftCards?: GiftCardLinks[];
  /** Códigos de saldo comprados en este pedido (solo para quien compra). */
  giftBalances?: GiftBalanceCard[];
  /** Código nuevo con lo que sobró del saldo usado en este pedido (solo para quien compra). */
  giftBalanceRemainder?: GiftBalanceCard | null;
};

// Aviso interno al equipo: el mismo pedido + datos para operarlo.
export type OrderNotificationEmailData = OrderEmailData & {
  adminUrl: string;
  provider: string;
  isTest: boolean;
  requiresInvoice: boolean;
};

export type OrderHeldEmailData = OrderNotificationEmailData & {
  /** Id del pago en la pasarela, para reembolsarlo. */
  paymentId: string | null;
  /** Por qué se retuvo (`paymentHoldReasonText`, con el código ya enmascarado). */
  reasonText: string;
  /** Retenido por pago tardío (y no por la tarjeta de regalo). */
  latePaymentReason: boolean;
};

/** Aviso interno: tarjetas de regalo desactivadas por un reembolso o contracargo. */
export type GiftRevocationEmailData = {
  number: string;
  customerName: string;
  customerEmail: string;
  currency: string;
  adminUrl: string;
  /** Estado del pago en Mercado Pago: refunded, charged_back o in_mediation. */
  paymentStatus: string;
  paymentId: string;
  /** Códigos (completos: aquí se enmascaran) que se desactivaron. */
  deactivated: { code: string; amount: string | null }[];
  /** Códigos que ya se habían gastado, con el pedido que los usó. */
  spent: { code: string; orderNumber: string; amount: string }[];
};

export type ReportReadyEmailData = {
  number: string;
  customerName: string;
  customerEmail: string;
  reportName: string;
  pdfUrl: string;
  previewUrl?: string | null;
};

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(value: string, currency: string): string {
  return formatDecimal(value, currency);
}

// Envoltura común: cabecera de marca + contenido + pie.
function layout(opts: {
  preheader: string;
  heading: string;
  accent: string;
  body: string;
  footer?: string;
}): string {
  const store = esc(EMAIL_STORE_NAME);
  const footer = esc(opts.footer ?? '¿Dudas? Responde a este correo y te ayudamos.');
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
</head>
<body style="margin:0;padding:0;background:${BRAND.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(opts.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.bg};padding:24px 12px;">
  <tr><td align="center">
    <!-- Ancho flexible hasta 600 px: con un ancho fijo el correo se desbordaba en el teléfono.
         Outlook de escritorio no entiende max-width: ahí lo acota la tabla condicional. -->
    <!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${BRAND.card};border:1px solid ${BRAND.border};border-radius:16px;overflow:hidden;font-family:Roboto,Arial,Helvetica,sans-serif;">
      <tr>
        <td style="background-color:${BRAND.purple};background-image:none;padding:22px 28px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;">
              <img src="${LOGO_URL}" width="165" height="40" alt="Numerología Cotidiana"
                   style="display:block;width:165px;height:40px;border:0;outline:none;text-decoration:none;color:#ffffff;font-size:18px;font-weight:700;">
            </td>
            <td align="right" style="color:rgba(255,255,255,.85);font-size:13px;letter-spacing:.3px;vertical-align:middle;">Tienda en línea</td>
          </tr></table>
        </td>
      </tr>
      <tr><td style="padding:32px 28px 8px;">
        <h1 style="margin:0 0 6px;font-size:24px;line-height:1.25;color:${opts.accent};font-family:Roboto,Arial,sans-serif;">${esc(opts.heading)}</h1>
      </td></tr>
      <tr><td style="padding:0 28px 28px;color:${BRAND.text};font-size:15px;line-height:1.6;">
        ${opts.body}
      </td></tr>
      <tr>
        <td style="padding:20px 28px;background:${BRAND.soft};border-top:1px solid ${BRAND.border};color:${BRAND.muted};font-size:13px;line-height:1.6;font-family:Roboto,Arial,sans-serif;">
          ${store} · ${footer}<br>
          <a href="${config.appUrl}" style="color:${BRAND.purple};text-decoration:none;">${esc(config.appUrl.replace(/^https?:\/\//, ''))}</a>
        </td>
      </tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr>
</table>
</body>
</html>`;
}

/** Nombre de la variante ya escapado dentro de `wrap`; vacío si el producto no tiene variaciones. */
function variantSuffix(name: string | null | undefined, wrap: (escaped: string) => string): string {
  const variant = visibleVariantName(name);
  return variant ? wrap(esc(variant)) : '';
}

/** `maskCodes`: avisos internos, donde el código de una tarjeta de regalo va enmascarado. */
function itemsTable(data: OrderEmailData, opts: { maskCodes?: boolean } = {}): string {
  const codeLabel = (code: string) => esc(opts.maskCodes ? maskGiftCode(code) : code);
  const rows = data.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid ${BRAND.border};font-size:14px;color:${BRAND.text};">
          ${esc(item.name)}${variantSuffix(item.variantName, (v) => ` <span style="color:${BRAND.muted};">— ${v}</span>`)}
          <span style="color:${BRAND.muted};font-size:12px;"> × ${item.quantity}</span>
          <span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:${BRAND.soft};color:${BRAND.purple};font-size:10px;text-transform:uppercase;letter-spacing:.4px;">${item.type === 'digital' ? 'Digital' : 'Físico'}</span>
        </td>
        <td align="right" style="padding:10px 0;border-bottom:1px solid ${BRAND.border};font-size:14px;color:${BRAND.text};white-space:nowrap;">${money(item.totalAmount, data.currency)}</td>
      </tr>`,
    )
    .join('');

  const totalRow = (label: string, value: string, bold = false, color = BRAND.text) =>
    `<tr>
      <td style="padding:4px 0;font-size:${bold ? '15px' : '13px'};color:${color};${bold ? 'font-weight:700;' : ''}">${label}</td>
      <td align="right" style="padding:4px 0;font-size:${bold ? '15px' : '13px'};color:${color};${bold ? 'font-weight:700;' : ''}white-space:nowrap;">${value}</td>
    </tr>`;

  const totals = [
    totalRow('Subtotal', money(data.subtotalAmount, data.currency)),
    parseFloat(data.discountAmount) > 0
      ? totalRow(
          isGiftCode(data.discountCode)
            ? `Tarjeta de regalo (${codeLabel(data.discountCode!)})`
            : isGiftBalanceCode(data.discountCode)
              ? `Saldo de tarjeta de regalo (${codeLabel(data.discountCode!)})`
              : `Descuento${data.discountCode ? ` (${esc(data.discountCode)})` : ''}`,
          `- ${money(data.discountAmount, data.currency)}`,
          false,
          BRAND.green,
        )
      : '',
    data.requiresShipping
      ? totalRow(
          `Envío${data.shippingMethod ? ` (${esc(data.shippingMethod)})` : ''}`,
          parseFloat(data.shippingAmount) > 0
            ? money(data.shippingAmount, data.currency)
            : isGiftCode(data.discountCode)
              ? 'Incluido en tu regalo'
              : 'Gratis',
        )
      : '',
    parseFloat(data.taxAmount) > 0 ? totalRow('Impuestos', money(data.taxAmount, data.currency)) : '',
    totalRow('Total', money(data.totalAmount, data.currency), true, BRAND.purple),
  ]
    .filter(Boolean)
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0 4px;">
      ${rows}
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px;">
      ${totals}
    </table>`;
}

function customerBlock(data: OrderEmailData): string {
  const lines = [
    `<strong>${esc(data.customerName || '—')}</strong>`,
    esc(data.customerEmail),
    data.customerPhone ? esc(data.customerPhone) : '',
  ]
    .filter(Boolean)
    .join('<br>');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;">
      <tr><td style="font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:${BRAND.muted};padding-bottom:6px;">Cliente</td></tr>
      <tr><td style="font-size:14px;color:${BRAND.text};line-height:1.6;">${lines}</td></tr>
    </table>`;
}

function addressBlock(addr: EmailAddress | null): string {
  if (!addr) return '';

  const parts = [
    esc(addr.name ?? ''),
    esc(addr.line1 ?? '') + (addr.exteriorNumber ? ` ${esc(addr.exteriorNumber)}` : '') + (addr.line2 ? `, ${esc(addr.line2)}` : ''),
    addr.neighborhood ? `Colonia: ${esc(addr.neighborhood)}` : '',
    addr.crossStreets ? `Entre calles y referencias para localizar tu domicilio: ${esc(addr.crossStreets)}` : '',
    `${esc(addr.city ?? '')}${addr.state ? `, ${esc(addr.state)}` : ''} ${esc(addr.postalCode ?? '')}`.trim(),
    esc(addr.country ?? ''),
  ]
    .filter((part) => part && part.trim())
    .join('<br>');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 4px;">
      <tr><td style="font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:${BRAND.muted};padding-bottom:6px;">Envío</td></tr>
      <tr><td style="font-size:14px;color:${BRAND.text};line-height:1.6;">${parts}</td></tr>
    </table>`;
}

function downloadsBlock(data: OrderEmailData): string {
  if (data.downloads.length === 0) return '';

  const buttons = data.downloads
    .map(
      (download) => `
      <tr><td style="padding:5px 0;">
        <a href="${download.url}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:16px;font-weight:600;padding:12px 22px;border-radius:10px;">⬇️ ${esc(download.name)}</a>
      </td></tr>`,
    )
    .join('');

  const locked = data.downloads.find((download) => download.password);
  const lockedNote = locked
    ? `
      <tr><td style="padding:12px 14px;background-color:#f7ebf5;border-radius:10px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        🔒 <strong>Tu contraseña para abrir el archivo es tu correo:</strong><br />
        <strong style="color:${BRAND.purple};font-size:17px;">${esc(locked.password!)}</strong><br />
        Escríbela en minúsculas y sin espacios.${
          locked.limit ? ` Puedes descargar tu archivo hasta <strong>${locked.limit} veces</strong>: guárdalo en tus aparatos.` : ''
        }
      </td></tr>
      <tr><td style="height:10px;line-height:10px;font-size:0;">&nbsp;</td></tr>`
    : '';

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;">
      <tr><td style="font-size:13px;text-transform:uppercase;letter-spacing:.5px;color:${BRAND.muted};padding-bottom:8px;">Tus descargas</td></tr>
      <tr><td style="padding-bottom:10px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        👇 <strong>Da clic en cada botón morado</strong> para descargar tu archivo.
      </td></tr>
      ${lockedNote}
      ${buttons}
    </table>`;
}

function reportsBlock(data: OrderEmailData): string {
  const reports = data.reports ?? [];
  if (reports.length === 0) return '';

  const buttons = reports
    .map(
      (report) => `
      <tr><td style="padding:5px 0;">
        <a href="${report.url}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:16px;font-weight:600;padding:12px 22px;border-radius:10px;">📄 ${esc(report.name)} ⬇️</a>
      </td></tr>`,
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;">
      <tr><td style="font-size:13px;text-transform:uppercase;letter-spacing:.5px;color:${BRAND.muted};padding-bottom:8px;">Tus reportes</td></tr>
      <tr><td style="padding:12px 14px;background:${BRAND.noteBg};border-left:3px solid ${BRAND.noteBorder};border-radius:6px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        👇 <strong>Da clic en cada botón de abajo</strong> para abrir o descargar tu reporte.
        Puedes guardarlo en tu teléfono o computadora para leerlo cuando quieras.
      </td></tr>
      <tr><td style="height:10px;line-height:10px;font-size:0;">&nbsp;</td></tr>
      ${buttons}
    </table>`;
}

function pendingReportsBlock(data: OrderEmailData): string {
  const reports = data.pendingReports ?? [];
  if (reports.length === 0) return '';

  const list = reports
    .map((report) => `<li style="margin-bottom:4px;">${esc(report.name)}</li>`)
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;">
      <tr><td style="font-size:13px;text-transform:uppercase;letter-spacing:.5px;color:${BRAND.muted};padding-bottom:8px;">Reportes IA en proceso</td></tr>
      <tr><td style="padding:12px 14px;background:${BRAND.noteBg};border-left:3px solid ${BRAND.noteBorder};border-radius:6px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        Tu compra incluye reportes con generación dinámica. Ya estamos preparándolos y recibirás <strong>otro correo</strong> con el enlace final cuando cada reporte esté listo. El tiempo estimado de entrega es de <strong>5 a 30 minutos</strong>.
      </td></tr>
      <tr><td style="height:10px;line-height:10px;font-size:0;">&nbsp;</td></tr>
      <tr><td style="font-size:14px;color:${BRAND.text};"><ul style="margin:0;padding-left:18px;">${list}</ul></td></tr>
    </table>`;
}

// Tarjetas de regalo: el código y sus dos enlaces. Solo va en el correo de quien
// compra; la tienda nunca le escribe a quien recibe el regalo.
function giftCardsBlock(data: OrderEmailData, now?: Date): string {
  const cards = data.giftCards ?? [];
  if (cards.length === 0) return '';
  const many = cards.length > 1;

  const codes = cards
    .map(
      (card, index) => `
      <tr><td align="center" style="padding:${index === 0 ? '4px' : '18px'} 20px 4px;${index > 0 ? `border-top:1px dashed ${GIFT.border};` : ''}">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:${BRAND.muted};">${many ? `Tarjeta ${index + 1} · ` : ''}Código de regalo</div>
        <div style="display:inline-block;margin:8px 0 16px;padding:12px 18px;background:#ffffff;border:2px dashed ${GIFT.gold};border-radius:10px;font-family:'Courier New',Courier,monospace;font-size:20px;font-weight:700;letter-spacing:1px;color:${GIFT.wine};">${esc(card.code)}</div>
        <div>
          <a href="${esc(card.postcardUrl)}" style="display:inline-block;background-color:${GIFT.wine};background-image:none;color:#ffffff;text-decoration:none;font-size:16px;font-weight:600;padding:13px 24px;border-radius:10px;">💌 Crear la postal de regalo</a>
        </div>
        <div style="margin-top:12px;font-size:13px;line-height:1.6;color:${BRAND.muted};">
          o comparte este enlace para canjear la agenda:<br />
          <a href="${esc(card.redeemUrl)}" style="color:${GIFT.wine};word-break:break-all;">${esc(card.redeemUrl)}</a>
        </div>
      </td></tr>`,
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 22px;background:${GIFT.cream};border:1px solid ${GIFT.border};border-radius:14px;overflow:hidden;">
      <tr><td style="padding:0;">${giftHero('Agenda Numerológica 2027, morada y amarilla', now)}</td></tr>
      <tr><td align="center" style="background-color:${GIFT.wine};background-image:none;padding:12px 16px;color:${GIFT.goldSoft};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">✦ ${many ? 'Tus tarjetas de regalo' : 'Tu tarjeta de regalo'} ✦</td></tr>
      <tr><td align="center" style="padding:20px 22px 14px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        🎁 ${many ? 'Cada código vale' : 'Tu código vale'} por <strong>una Agenda Numerológica 2027</strong>
        en el color que elija quien la recibe, <strong>con envío estándar a México incluido</strong>.
      </td></tr>
      ${codes}
      <tr><td style="padding:18px 22px 6px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:${BRAND.muted};padding-bottom:4px;">Así se entrega</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${giftStep(1, 'Crea la postal con tu mensaje: el regalo va dentro. También puedes compartir solo el enlace.')}
          ${giftStep(2, 'Envíala por WhatsApp o por correo a quien quieras regalar.')}
          ${giftStep(3, 'Esa persona elige el color, escribe su domicilio y recibe su agenda <strong>sin pagar nada</strong>.')}
        </table>
      </td></tr>
      <tr><td style="padding:10px 22px 20px;font-size:13px;line-height:1.6;color:${BRAND.muted};">
        Nosotros no le escribimos a quien recibe el regalo: tú le compartes la postal o el enlace.
        Cada código se usa una sola vez y se puede canjear hasta el ${esc(GIFT_CODE_EXPIRES_LABEL)}. Cuídalo como si fuera efectivo.
      </td></tr>
    </table>`;
}

// Pasos numerados de las tarjetas de regalo.
function giftStep(n: number, text: string): string {
  return `
      <tr>
        <td width="34" style="vertical-align:top;padding:5px 0;">
          <div style="width:24px;height:24px;line-height:24px;border-radius:12px;background:${GIFT.wine};color:${GIFT.goldSoft};font-size:13px;font-weight:700;text-align:center;">${n}</div>
        </td>
        <td style="vertical-align:top;padding:7px 0;font-size:14px;line-height:1.5;color:${BRAND.text};">${text}</td>
      </tr>`;
}

const GIFT_BALANCE_RULES =
  'Paga cualquier producto de la tienda excepto la Agenda 2027, los paquetes, el libro y otras tarjetas de regalo; el envío se paga aparte.';

// Tarjetas de saldo: el monto y el código, con el mismo diseño que la tarjeta de la agenda.
function giftBalanceCode(card: GiftBalanceCard, label: string, currency: string, divider: boolean): string {
  return `
      <tr><td align="center" style="padding:${divider ? '18px' : '4px'} 20px 6px;${divider ? `border-top:1px dashed ${GIFT.border};` : ''}">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:${BRAND.muted};">${esc(label)}</div>
        <div style="margin:6px 0 0;font-size:28px;font-weight:700;line-height:1.2;color:${GIFT.wine};">${money(card.amount, currency)}</div>
        <div style="display:inline-block;margin:10px 0 10px;padding:12px 18px;background:#ffffff;border:2px dashed ${GIFT.gold};border-radius:10px;font-family:'Courier New',Courier,monospace;font-size:20px;font-weight:700;letter-spacing:1px;color:${GIFT.wine};">${esc(card.code)}</div>
        <div style="font-size:13px;color:${BRAND.muted};">Vence el ${esc(card.expiresLabel)}</div>
      </td></tr>`;
}

// Solo va en el correo de quien compra; la tienda nunca le escribe a quien recibe el regalo.
function giftBalancesBlock(data: OrderEmailData): string {
  const cards = data.giftBalances ?? [];
  if (cards.length === 0) return '';
  const many = cards.length > 1;
  const codes = cards
    .map((card, index) =>
      giftBalanceCode(card, `${many ? `Tarjeta ${index + 1} · ` : ''}Saldo de regalo`, data.currency, index > 0),
    )
    .join('');
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 22px;background:${GIFT.cream};border:1px solid ${GIFT.border};border-radius:14px;overflow:hidden;">
      <tr><td align="center" style="background-color:${GIFT.wine};background-image:none;padding:12px 16px;color:${GIFT.goldSoft};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">✦ ${many ? 'Tus tarjetas de regalo' : 'Tu tarjeta de regalo'} ✦</td></tr>
      <tr><td align="center" style="padding:20px 22px 12px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        🎁 ${many ? 'Cada código es' : 'Tu código es'} saldo para gastar en <strong>reportes, cursos, membresías y más</strong>
        en la tienda de Numerología Cotidiana.
      </td></tr>
      ${codes}
      <tr><td style="padding:18px 22px 6px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:${BRAND.muted};padding-bottom:4px;">Así se usa</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${giftStep(1, 'Compártele el código a quien quieras regalar, por WhatsApp o por correo.')}
          ${giftStep(2, 'Esa persona elige lo que quiera en la tienda y escribe el código en el campo de <strong>cupón</strong> al pagar.')}
          ${giftStep(3, 'Si su compra cuesta menos que el saldo, le llega un código nuevo con lo que sobró.')}
        </table>
      </td></tr>
      <tr><td style="padding:10px 22px 20px;font-size:13px;line-height:1.6;color:${BRAND.muted};">
        ${esc(GIFT_BALANCE_RULES)}
        Nosotros no le escribimos a quien recibe el regalo: tú le compartes el código.
        Cada código se usa una sola vez. Cuídalo como si fuera efectivo.
      </td></tr>
    </table>`;
}

function giftBalanceRemainderBlock(data: OrderEmailData): string {
  const card = data.giftBalanceRemainder;
  if (!card) return '';
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 22px;background:${GIFT.cream};border:1px solid ${GIFT.border};border-radius:14px;overflow:hidden;">
      <tr><td align="center" style="background-color:${GIFT.wine};background-image:none;padding:12px 16px;color:${GIFT.goldSoft};font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">✦ Te quedó saldo ✦</td></tr>
      <tr><td align="center" style="padding:18px 22px 12px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        🎁 Tu tarjeta de regalo quedó usada en este pedido. Lo que sobró está en este código nuevo:
        úsalo igual, en el campo de cupón al pagar.
      </td></tr>
      ${giftBalanceCode(card, 'Tu saldo restante', data.currency, false)}
      <tr><td style="padding:12px 22px 20px;font-size:13px;line-height:1.6;color:${BRAND.muted};">
        El código anterior ya no sirve. ${esc(GIFT_BALANCE_RULES)} Cuídalo como si fuera efectivo.
      </td></tr>
    </table>`;
}

// Canje: foto de la agenda y, en temporada, la invitación a mandar una postal.
function giftRedemptionBlock(now: Date = new Date()): string {
  let postcard = '';
  if (isPostalNavidadActive(now)) {
    const url = new URL(POSTAL_NAVIDAD_URL);
    url.searchParams.set('utm_medium', 'email');
    url.searchParams.set('utm_content', 'canje-tarjeta-regalo');
    postcard = `
      <tr><td align="center" style="padding:4px 22px 20px;font-size:14px;line-height:1.6;color:${BRAND.text};">
        Comparte un deseo para 2027: crea gratis una postal animada y mándasela a quien quieras.<br />
        <a href="${esc(url.toString())}" style="display:inline-block;margin-top:10px;background-color:${GIFT.wine};background-image:none;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:11px 20px;border-radius:10px;">💌 Crear una postal</a>
      </td></tr>`;
  }
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 18px;background:${GIFT.cream};border:1px solid ${GIFT.border};border-radius:14px;overflow:hidden;">
      <tr><td style="padding:0;">${giftHero('Agenda Numerológica 2027', now)}</td></tr>
      <tr><td align="center" style="padding:18px 22px 16px;font-size:15px;line-height:1.6;color:${BRAND.text};">
        🎁 Tu <strong>Agenda Numerológica 2027</strong> de regalo ya está registrada y la preparamos
        para enviarla al domicilio que escribiste. <strong>El envío va incluido en tu regalo.</strong>
      </td></tr>
      ${postcard}
    </table>`;
}

function notesBlock(data: OrderEmailData): string {
  const notes = data.notes ?? [];
  if (notes.length === 0) return '';

  const rows = notes
    .map(
      (note) => `
      <tr><td style="padding:10px 14px;background:${BRAND.noteBg};border-left:3px solid ${BRAND.noteBorder};border-radius:6px;font-size:13px;line-height:1.6;color:${BRAND.text};">
        ${esc(note)}
      </td></tr>
      <tr><td style="height:8px;line-height:8px;font-size:0;">&nbsp;</td></tr>`,
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;">
      ${rows}
    </table>`;
}

export function renderOrderConfirmation(
  data: OrderEmailData,
  now: Date = new Date(),
): { subject: string; html: string } {
  // Canje de una tarjeta de regalo: no hubo pago de quien recibe la agenda.
  const giftRedemption = isGiftCode(data.discountCode) && parseFloat(data.totalAmount) === 0;
  // Pagado completo con saldo de una tarjeta: tampoco hubo cobro.
  const balanceRedemption = isGiftBalanceCode(data.discountCode) && parseFloat(data.totalAmount) === 0;
  // Compra de tarjetas de regalo (agenda o saldo): el código es lo importante y va primero.
  const giftCount = data.giftCards?.length ?? 0;
  const balanceCount = data.giftBalances?.length ?? 0;
  const cardCount = giftCount + balanceCount;
  const giftPurchase = cardCount > 0;
  const orderNumber = `<strong style="color:${BRAND.purple};">${esc(data.number)}</strong>`;
  const opening = giftRedemption
    ? 'Canjeaste tu tarjeta de regalo.'
    : balanceRedemption
      ? 'Pagaste tu pedido con el saldo de tu tarjeta de regalo.'
      : 'Recibimos tu pago correctamente.';
  const codesLabel = cardCount > 1 ? 'estos son tus códigos' : 'este es tu código';
  const intro = !giftPurchase
    ? `${opening} Aquí está el resumen de tu pedido ${orderNumber}.`
    : giftCount > 0 && balanceCount === 0
      ? `${opening} Gracias por regalar la Agenda Numerológica 2027: ${codesLabel} y la postal para entregarlo.
         Tu pedido es el ${orderNumber}; el resumen va más abajo.`
      : `${opening} Gracias por regalar Numerología Cotidiana: ${codesLabel} de regalo para compartir.
         Tu pedido es el ${orderNumber}; el resumen va más abajo.`;
  const body = `
    <p style="margin:0 0 14px;">${intro}</p>
    ${giftRedemption ? giftRedemptionBlock(now) : ''}
    ${giftCardsBlock(data, now)}
    ${giftBalancesBlock(data)}
    ${giftBalanceRemainderBlock(data)}
    ${customerBlock(data)}
    <div style="height:1px;background:${BRAND.border};margin:18px 0;"></div>
    ${itemsTable(data)}
    ${addressBlock(data.shippingAddress)}
    ${reportsBlock(data)}
    ${pendingReportsBlock(data)}
    ${downloadsBlock(data)}
    ${notesBlock(data)}
    ${data.requiresShipping ? `<p style="margin:18px 0 0;color:${BRAND.muted};font-size:13px;">Te avisaremos cuando tu pedido físico sea enviado.</p>` : ''}
  `;

  const cardsReady = cardCount > 1 ? 'Tus tarjetas de regalo están listas' : 'Tu tarjeta de regalo está lista';
  const remainder = !!data.giftBalanceRemainder;
  const subject = giftRedemption
    ? `🎁 Tu regalo va en camino — pedido ${data.number}`
    : giftPurchase
      ? `🎁 ${cardsReady} — pedido ${data.number}`
      : remainder
        ? `🎁 Confirmación de tu pedido ${data.number}: te quedó saldo`
        : `Confirmación de tu pedido ${data.number}`;

  return {
    subject,
    html: layout({
      preheader: giftRedemption
        ? `Tu regalo va en camino — pedido ${data.number}`
        : giftPurchase
          ? giftCount > 0 && balanceCount === 0
            ? `Tu código de regalo y la postal para entregarlo — pedido ${data.number}`
            : `${cardCount > 1 ? 'Tus códigos' : 'Tu código'} de regalo para compartir — pedido ${data.number}`
          : remainder
            ? `Te quedó saldo: va en un código nuevo — pedido ${data.number}`
            : `Gracias por tu compra — pedido ${data.number}`,
      heading: giftRedemption
        ? '¡Tu regalo va en camino!'
        : giftPurchase
          ? '¡Tu regalo está listo!'
          : '¡Gracias por tu compra!',
      accent: BRAND.purple,
      body,
    }),
  };
}

const PROVIDER_LABEL: Record<string, string> = {
  stripe: 'Stripe',
  mercadopago: 'Mercado Pago',
  paypal: 'PayPal',
  manual: 'Manual',
};

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

// No incluye los enlaces de descarga/reportes del cliente: abrirlos gastaría sus descargas.
export function renderOrderNotification(
  data: OrderNotificationEmailData,
): { subject: string; html: string } {
  const total = money(data.totalAmount, data.currency);
  const who = data.customerName || data.customerEmail;
  const reports = data.reports ?? [];
  const pendingReports = data.pendingReports ?? [];

  const giftCards = data.giftCards ?? [];
  const giftBalances = data.giftBalances ?? [];
  const giftRedemption = isGiftCode(data.discountCode) && parseFloat(data.totalAmount) === 0;
  const balanceUsed = isGiftBalanceCode(data.discountCode);
  const balanceRedemption = balanceUsed && parseFloat(data.totalAmount) === 0;

  const facts = [
    giftRedemption
      ? '<strong>Canje de tarjeta de regalo</strong> (ya se cobró cuando se compró la tarjeta)'
      : balanceRedemption
        ? '<strong>Pagado completo con saldo de tarjeta de regalo</strong> (ya se cobró cuando se compró la tarjeta)'
        : `Pago: ${esc(PROVIDER_LABEL[data.provider] ?? data.provider)}${data.isTest ? ' (prueba)' : ''}`,
    balanceUsed && !balanceRedemption
      ? `Usó <strong>${money(data.discountAmount, data.currency)}</strong> de saldo de tarjeta de regalo`
      : '',
    data.giftBalanceRemainder
      ? `Le sobraron <strong>${money(data.giftBalanceRemainder.amount, data.currency)}</strong> de saldo: se le emitió un código nuevo (va en el correo del cliente)`
      : '',
    data.requiresShipping ? '<strong>Requiere envío</strong>' : 'Solo digital',
    data.requiresInvoice ? '<strong>Pidió factura (CFDI)</strong>' : '',
    giftCards.length
      ? `<strong>${plural(giftCards.length, 'tarjeta de regalo emitida', 'tarjetas de regalo emitidas')}</strong> (los códigos van en el correo de quien compró)`
      : '',
    giftBalances.length
      ? `<strong>${plural(giftBalances.length, 'tarjeta de saldo emitida', 'tarjetas de saldo emitidas')}</strong> (los códigos van en el correo de quien compró)`
      : '',
    data.downloads.length ? plural(data.downloads.length, 'descarga generada', 'descargas generadas') : '',
    reports.length ? plural(reports.length, 'reporte listo', 'reportes listos') : '',
    pendingReports.length ? plural(pendingReports.length, 'reporte IA en proceso', 'reportes IA en proceso') : '',
  ]
    .filter(Boolean)
    .map((fact) => `<li style="margin-bottom:4px;">${fact}</li>`)
    .join('');

  const body = `
    ${
      data.isTest
        ? `<p style="margin:0 0 14px;padding:10px 14px;background:#fef2f2;border-left:3px solid ${BRAND.red};border-radius:6px;font-size:13px;color:${BRAND.red};"><strong>Pedido de prueba:</strong> se pagó en modo sandbox o simulado, no hubo cobro real.</p>`
        : ''
    }
    <p style="margin:0 0 14px;">Entró el pedido <strong style="color:${BRAND.purple};">${esc(data.number)}</strong> por <strong>${total}</strong>.</p>
    ${customerBlock(data)}
    <ul style="margin:14px 0 0;padding-left:18px;font-size:14px;color:${BRAND.text};">${facts}</ul>
    <div style="height:1px;background:${BRAND.border};margin:18px 0;"></div>
    ${itemsTable(data, { maskCodes: true })}
    ${addressBlock(data.shippingAddress)}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 4px;">
      <tr><td><a href="${data.adminUrl}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:11px 20px;border-radius:10px;">Ver pedido en el admin</a></td></tr>
    </table>
  `;

  return {
    subject: `${data.isTest ? '[PRUEBA] ' : ''}Nuevo pedido ${data.number} · ${total} · ${who}`,
    html: layout({
      preheader: `${who} compró ${plural(data.items.length, 'producto', 'productos')} por ${total}`,
      heading: 'Nuevo pedido pagado',
      accent: BRAND.purple,
      body,
      footer: 'Aviso interno. Si respondes a este correo, la respuesta le llega al cliente.',
    }),
  };
}

/**
 * Aviso interno: un pedido se cobró pero NO se entregó porque la tarjeta de
 * regalo con que se pagó ya no estaba libre. Lleva el motivo y qué hacer.
 */
export function renderOrderHeldNotification(data: OrderHeldEmailData): { subject: string; html: string } {
  const total = money(data.totalAmount, data.currency);
  const who = data.customerName || data.customerEmail;
  const reason = esc(data.reasonText);

  const body = `
    ${
      data.isTest
        ? `<p style="margin:0 0 14px;padding:10px 14px;background:#fef2f2;border-left:3px solid ${BRAND.red};border-radius:6px;font-size:13px;color:${BRAND.red};"><strong>Pedido de prueba:</strong> se pagó en modo sandbox o simulado, no hubo cobro real.</p>`
        : ''
    }
    <p style="margin:0 0 14px;padding:12px 14px;background:#fef2f2;border-left:3px solid ${BRAND.red};border-radius:6px;font-size:15px;line-height:1.6;color:${BRAND.text};">
      <strong>El pedido ${esc(data.number)} se cobró (${total}) pero no se entregó.</strong> ${reason}
      No se activó ningún producto, no hay descargas ni reportes y no se le escribió al cliente.
    </p>
    <p style="margin:0 0 14px;"><strong>Qué hacer:</strong> reembolsar lo cobrado desde ${esc(PROVIDER_LABEL[data.provider] ?? data.provider)}${data.paymentId ? ` (pago <strong>${esc(data.paymentId)}</strong>)` : ''} o entregar a mano (por ejemplo, con una venta de oficina en cortesía) y avisarle al cliente.</p>
    ${customerBlock(data)}
    <div style="height:1px;background:${BRAND.border};margin:18px 0;"></div>
    ${itemsTable(data, { maskCodes: true })}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 4px;">
      <tr><td><a href="${data.adminUrl}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:11px 20px;border-radius:10px;">Ver pedido en el admin</a></td></tr>
    </table>
  `;

  return {
    subject: `${data.isTest ? '[PRUEBA] ' : ''}Pedido retenido ${data.number} · cobrado ${total} sin entregar · ${who}`,
    html: layout({
      preheader: data.latePaymentReason
        ? `Se cobró ${total} más de una semana después de cancelado el pedido: revisar`
        : `Se cobró ${total} pero la tarjeta de regalo ya no estaba libre: revisar`,
      heading: 'Pedido cobrado y retenido',
      accent: BRAND.red,
      body,
      footer: 'Aviso interno. Si respondes a este correo, la respuesta le llega al cliente.',
    }),
  };
}

const REVOKE_STATUS_LABEL: Record<string, string> = {
  refunded: 'se reembolsó',
  charged_back: 'tuvo un contracargo',
  in_mediation: 'entró en disputa (mediación)',
};

/**
 * Aviso interno: el pago de un pedido que emitió tarjetas de regalo se
 * reembolsó o se disputó, y se desactivaron sus códigos sin usar. Los códigos
 * van enmascarados.
 */
export function renderGiftRevocationNotification(data: GiftRevocationEmailData): { subject: string; html: string } {
  const status = REVOKE_STATUS_LABEL[data.paymentStatus] ?? `cambió a ${data.paymentStatus}`;
  const row = (left: string, right: string) =>
    `<tr><td style="padding:6px 0;border-bottom:1px solid ${BRAND.border};font-size:14px;font-family:monospace;">${left}</td><td align="right" style="padding:6px 0;border-bottom:1px solid ${BRAND.border};font-size:14px;">${right}</td></tr>`;
  const deactivated = data.deactivated.length
    ? `<p style="margin:16px 0 4px;"><strong>Se desactivaron (${data.deactivated.length}):</strong></p>
       <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${data.deactivated
         .map((entry) => row(esc(maskGiftCode(entry.code)), entry.amount ? money(entry.amount, data.currency) : 'Agenda 2027'))
         .join('')}</table>`
    : `<p style="margin:16px 0 4px;">No quedaba ningún código sin usar que desactivar.</p>`;
  const spent = data.spent.length
    ? `<p style="margin:16px 0 4px;"><strong>Ya se habían gastado (${data.spent.length}):</strong></p>
       <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${data.spent
         .map((entry) => row(esc(maskGiftCode(entry.code)), `${money(entry.amount, data.currency)} en ${esc(entry.orderNumber)}`))
         .join('')}</table>
       <p style="margin:8px 0 0;font-size:13px;color:${BRAND.muted};">Lo ya gastado no se puede desactivar: revisa esos pedidos si hace falta.</p>`
    : '';

  const body = `
    <p style="margin:0 0 14px;padding:12px 14px;background:#fef2f2;border-left:3px solid ${BRAND.red};border-radius:6px;font-size:15px;line-height:1.6;color:${BRAND.text};">
      <strong>El pago del pedido ${esc(data.number)} ${status}</strong> (pago ${esc(data.paymentId)}). Ese pedido emitió tarjetas de regalo: se desactivaron las que no se habían usado, incluidos los remanentes de saldo que salieron de ellas.
    </p>
    <p style="margin:0 0 4px;">Cliente: ${esc(data.customerName || data.customerEmail)} · ${esc(data.customerEmail)}</p>
    ${deactivated}
    ${spent}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 4px;">
      <tr><td><a href="${data.adminUrl}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:11px 20px;border-radius:10px;">Ver pedido en el admin</a></td></tr>
    </table>
  `;

  return {
    subject: `Tarjetas de regalo desactivadas · pedido ${data.number} ${status}`,
    html: layout({
      preheader: `${data.deactivated.length} desactivadas, ${data.spent.length} ya gastadas`,
      heading: 'Tarjetas de regalo desactivadas',
      accent: BRAND.red,
      body,
      footer: 'Aviso interno. Si respondes a este correo, la respuesta le llega al cliente.',
    }),
  };
}

export function renderTwoFactorEnabled(data: { email: string; when: Date }): { subject: string; html: string } {
  const when = new Intl.DateTimeFormat('es-MX', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'America/Mexico_City',
  }).format(data.when);
  const body = `
    <p style="margin:0 0 14px;">Se activó la verificación en dos pasos para entrar al panel de la tienda con la cuenta <strong>${esc(data.email)}</strong> el ${esc(when)} (hora de Ciudad de México).</p>
    <p style="margin:0 0 14px;">Si fuiste tú, no tienes que hacer nada.</p>
    <p style="margin:0;padding:10px 14px;background:#fef2f2;border-left:3px solid ${BRAND.red};border-radius:6px;font-size:14px;color:${BRAND.red};"><strong>Si no fuiste tú:</strong> cambia de inmediato tu contraseña de Numerología Cotidiana y pide al equipo técnico que reinicie tu verificación en dos pasos.</p>
  `;

  return {
    subject: 'Se activó la verificación en dos pasos del panel',
    html: layout({
      preheader: 'Aviso de seguridad del panel de la tienda',
      heading: 'Verificación en dos pasos activada',
      accent: BRAND.purple,
      body,
      footer: 'Aviso de seguridad de la tienda.',
    }),
  };
}

export function renderReportReady(data: ReportReadyEmailData): { subject: string; html: string } {
  const body = `
    <p style="margin:0 0 14px;">Hola ${esc(data.customerName || '')}, tu reporte <strong style="color:${BRAND.purple};">${esc(data.reportName)}</strong> ya está listo.</p>
    <p style="margin:0 0 14px;color:${BRAND.muted};font-size:14px;">Número de pedido: <strong style="color:${BRAND.text};">${esc(data.number)}</strong></p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;">
      <tr><td style="padding:5px 0;"><a href="${data.pdfUrl}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:16px;font-weight:600;padding:12px 22px;border-radius:10px;">Descargar PDF</a></td></tr>
    </table>
    <p style="margin:18px 0 0;color:${BRAND.muted};font-size:13px;">Si el botón no abre de inmediato, espera unos segundos e intenta de nuevo.</p>
  `;

  return {
    subject: `Tu reporte ${data.reportName} ya está listo · Pedido ${data.number}`,
    html: layout({
      preheader: `Tu reporte ${data.reportName} del pedido ${data.number} ya está disponible`,
      heading: 'Tu reporte ya está listo',
      accent: BRAND.purple,
      body,
    }),
  };
}

export function renderOrderFailed(
  data: Pick<OrderEmailData, 'number' | 'customerName' | 'currency' | 'items' | 'totalAmount'> & {
    /** Enlace que rearma el carrito (carrito abandonado); si no, vuelve a la tienda. */
    recoveryUrl?: string | null;
  },
): { subject: string; html: string } {
  const list = data.items
    .map((item) => `<li style="margin-bottom:4px;">${esc(item.name)} <span style="color:${BRAND.muted};">× ${item.quantity}</span></li>`)
    .join('');

  const body = `
    <p style="margin:0 0 14px;">Hola ${esc(data.customerName || '')}, no pudimos completar el pago de tu pedido <strong>${esc(data.number)}</strong>, así que <strong>no se realizó ningún cargo</strong>.</p>
    ${list ? `<p style="margin:0 0 6px;color:${BRAND.muted};font-size:13px;">Tu carrito:</p><ul style="margin:0 0 14px;padding-left:18px;color:${BRAND.text};font-size:14px;">${list}</ul>` : ''}
    <p style="margin:0 0 18px;">Puedes intentar de nuevo cuando quieras. Tus productos siguen disponibles.</p>
    <a href="${esc(data.recoveryUrl || config.appUrl)}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:10px;">${data.recoveryUrl ? 'Retomar mi compra' : 'Volver a la tienda'}</a>
    <p style="margin:18px 0 0;color:${BRAND.muted};font-size:13px;">Si crees que fue un error o necesitas ayuda, responde a este correo.</p>
  `;

  return {
    subject: `No pudimos completar tu pedido ${data.number}`,
    html: layout({
      preheader: `Tu compra no se completó — no se hizo ningún cargo`,
      heading: 'Tu compra no se completó',
      accent: BRAND.red,
      body,
    }),
  };
}

export type CartRecoveryEmailData = {
  customerName: string;
  items: { name: string; variantName: string | null; quantity: number }[];
  recoveryUrl: string;
};

/** Recordatorio de carrito abandonado (una hora sin terminar la compra). */
export function renderCartRecovery(data: CartRecoveryEmailData): { subject: string; html: string } {
  const list = data.items
    .map(
      (item) =>
        `<li style="margin-bottom:4px;">${esc(item.name)}${variantSuffix(item.variantName, (v) => ` <span style="color:${BRAND.muted};">(${v})</span>`)} <span style="color:${BRAND.muted};">× ${item.quantity}</span></li>`,
    )
    .join('');

  const body = `
    <p style="margin:0 0 14px;">Hola${data.customerName ? ` ${esc(data.customerName)}` : ''}, vimos que dejaste tu compra a medias. Guardamos tu carrito para que la termines cuando quieras.</p>
    ${list ? `<p style="margin:0 0 6px;color:${BRAND.muted};font-size:13px;">Tu carrito:</p><ul style="margin:0 0 18px;padding-left:18px;color:${BRAND.text};font-size:14px;">${list}</ul>` : ''}
    <a href="${esc(data.recoveryUrl)}" style="display:inline-block;background-color:${BRAND.purple};background-image:none;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:10px;">Terminar mi compra</a>
    <p style="margin:18px 0 0;color:${BRAND.muted};font-size:13px;">Si tuviste algún problema para pagar, responde a este correo y te ayudamos.</p>
  `;

  return {
    subject: 'Tu carrito te está esperando',
    html: layout({
      preheader: 'Guardamos tu carrito para que termines tu compra',
      heading: 'Tu carrito te está esperando',
      accent: BRAND.purple,
      body,
    }),
  };
}
