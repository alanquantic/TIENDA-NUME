import { SITE_BRAND, SITE_LOGO_PATH } from './site';

// Página de descarga de un archivo protegido. Es HTML propio, fuera del layout
// de la tienda: así la analítica no recibe el token del enlace y abrirla (o que
// la abra el antivirus del correo) no gasta descargas; solo el botón lo hace.

export type DownloadPageData = {
  productName: string;
  orderNumber: string;
  maskedEmail: string;
  /** Descargas que quedan; null = sin límite. */
  remaining: number | null;
  limit: number | null;
  /** Motivo por el que ya no se puede descargar. */
  blocked?: string | null;
  supportEmail?: string | null;
};

const esc = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function remainingText({ remaining, limit }: DownloadPageData): string {
  if (remaining == null || limit == null) return '';
  if (remaining === 1) return `Te queda <strong>1 descarga</strong> de ${limit}.`;
  return `Te quedan <strong>${remaining} descargas</strong> de ${limit}.`;
}

export function renderDownloadPage(data: DownloadPageData): string {
  const help = data.supportEmail
    ? `<p class="help">¿Necesitas ayuda? Escríbenos a <a href="mailto:${esc(data.supportEmail)}">${esc(data.supportEmail)}</a> con tu número de pedido.</p>`
    : '<p class="help">¿Necesitas ayuda? Responde el correo de tu compra con tu número de pedido.</p>';

  const body = data.blocked
    ? `<p class="blocked">${esc(data.blocked)}</p>`
    : `
      <div class="key">
        <p class="key-title">🔒 Tu contraseña es tu correo</p>
        <p>El archivo se abre con el correo con el que compraste, <strong>en minúsculas</strong> y sin espacios:</p>
        <p class="mail">${esc(data.maskedEmail)}</p>
      </div>
      <form method="post" id="f">
        <button type="submit" id="b">Descargar mi archivo</button>
      </form>
      <p class="left" id="left">${remainingText(data)}</p>
      <p class="tip">Descárgalo en el aparato donde lo vas a usar y guarda una copia. Puedes imprimirlo y agregar notas con un lector como Adobe Acrobat.</p>
      <script>
        document.getElementById('f').addEventListener('submit', function () {
          var b = document.getElementById('b');
          setTimeout(function () { b.disabled = true; b.textContent = 'Preparando tu archivo…'; }, 0);
          setTimeout(function () { location.reload(); }, 12000);
        });
      </script>`;

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Tu descarga | ${esc(SITE_BRAND)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#faf7fc;color:#2a1e3e;line-height:1.6}
  main{max-width:34rem;margin:0 auto;padding:2.5rem 1rem}
  .card{background:#fff;border:1px solid #e7dff0;border-radius:1.25rem;padding:2rem 1.5rem;text-align:center}
  img{width:64px;height:64px}
  h1{font-size:1.5rem;line-height:1.25;margin:1rem 0 .25rem}
  .order{margin:0;color:#6b5f7e;font-size:.95rem}
  .key{margin:1.5rem 0;padding:1.1rem;border-radius:1rem;background:#f7ebf5;border:1px solid #e3c9df}
  .key p{margin:.25rem 0}
  .key-title{font-weight:700;color:#693061;font-size:1.1rem}
  .mail{font-weight:700;font-size:1.15rem;overflow-wrap:anywhere}
  button{width:100%;min-height:52px;border:0;border-radius:999px;background:#693061;color:#fff;font:inherit;font-weight:700;font-size:1.1rem;cursor:pointer;padding:.75rem 1.5rem}
  button:hover{background:#55264f}
  button:focus-visible{outline:3px solid #ad16b6;outline-offset:3px}
  button:disabled{opacity:.6;cursor:default}
  .left{margin:1rem 0 0}
  .tip,.help{color:#6b5f7e;font-size:.95rem}
  .help{margin:1.25rem 0 0}
  .blocked{margin:1.5rem 0;padding:1rem;border-radius:1rem;background:#fff4e0;border:1px solid #f0d9a8;font-weight:600}
  a{color:#693061}
</style>
</head>
<body>
<main>
  <div class="card">
    <img src="${esc(SITE_LOGO_PATH)}" alt="${esc(SITE_BRAND)}" width="64" height="64">
    <h1>${esc(data.productName)}</h1>
    <p class="order">Pedido ${esc(data.orderNumber)}</p>
    ${body}
    ${help}
  </div>
</main>
</body>
</html>`;
}
