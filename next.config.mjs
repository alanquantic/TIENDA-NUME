/** Cabeceras de seguridad para todas las rutas. */
const securityHeaders = [
  // Nadie puede incrustar la tienda en un iframe (clickjacking en checkout/login).
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // A otros sitios solo se manda el origen, nunca la ruta ni el query string.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

/**
 * El código de una tarjeta de regalo va en la dirección (/regalo/<código> y
 * /checkout?regalo=<código>). Desde esas páginas no se le dice a nadie de dónde
 * viene la visita, ni a la propia tienda: así la página siguiente (la de
 * gracias) no recibe esa dirección y la medición no puede leerla.
 */
const giftNoReferrer = [{ key: 'Referrer-Policy', value: 'no-referrer' }];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Evita que el build de producción sobrescriba la caché del servidor local.
  distDir: process.env.NODE_ENV === 'development' ? '.next-dev' : '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    // qpdf (WebAssembly) protege los PDF: se carga tal cual desde node_modules.
    serverComponentsExternalPackages: ['@neslinesli93/qpdf-wasm', 'pdf-lib'],
    outputFileTracingIncludes: {
      '/api/descargas/[token]': ['./node_modules/@neslinesli93/qpdf-wasm/dist/**'],
      '/api/admin/productos': ['./node_modules/@neslinesli93/qpdf-wasm/dist/**'],
      '/api/admin/productos/[id]': ['./node_modules/@neslinesli93/qpdf-wasm/dist/**'],
    },
  },
  images: {
    remotePatterns: [{ protocol: 'https', hostname: '**' }],
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // Después de la regla general: con la misma cabecera gana la última.
      { source: '/regalo/:path*', headers: giftNoReferrer },
      { source: '/checkout', has: [{ type: 'query', key: 'regalo' }], headers: giftNoReferrer },
    ];
  },
  async redirects() {
    return [
      // Ficha de la tienda anterior que Google todavía muestra: la agenda vigente.
      {
        source: '/product/agenda-numerologica-2026-numerathum',
        destination: '/productos/agenda-numerologica-2027',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
