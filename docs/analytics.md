# Analytics — Tienda Nume

Instrumentación GA4 completa del funnel de ecommerce, replicada en Meta Pixel.

## Estado actual

- **Plataformas**: Google Analytics 4, Meta Pixel (anuncios de Facebook/Instagram) y Microsoft Clarity (grabaciones y mapas de calor).
- **Measurement ID**: `G-HE7B57PCBV` (env `NEXT_PUBLIC_GA4_MEASUREMENT_ID`).
- **Meta Pixel ID**: env `NEXT_PUBLIC_META_PIXEL_ID`. Sin la variable, el pixel no se carga.
- **Consent Mode**: v2 activo. Estados por defecto `denied`. Cookie: `tienda_consent` (180 días).
- **Cross-domain con WEB-NUME** (`numerologia-cotidiana.com`): en GA4 → Admin → Data Streams → Configure your domains → agrega ambos dominios para que la sesión se mantenga cuando el usuario cruza de un sitio al otro. WEB-NUME usa un measurement ID distinto (`G-42049MCJ59`); si quieres unificar reportes, considera crear una segunda propiedad o roll-up.

## Arquitectura de código

```
lib/analytics/
├── index.ts        # barrel: exports públicos
├── events.ts       # AnalyticsEventMap tipado (contrato único)
├── consent.ts      # Consent Mode v2 + cookie tienda_consent
├── gtag.ts         # wrapper de window.gtag: track(), pageView(); también despacha a Meta
├── meta-pixel.ts   # Meta Pixel: carga tras consentimiento, mapeo GA4 → eventos de Meta
└── ecommerce.ts    # helpers: cartItemToGaItem, catalogCardToGaItem, itemsValue

components/analytics/
├── google-analytics.tsx    # <Script> gtag + consent defaults denied
├── route-tracker.tsx       # page_view manual App Router
├── consent-banner.tsx      # banner + update de consent
├── listing-tracker.tsx     # view_item_list en secciones del home
├── product-view-tracker.tsx  # view_item en ficha de producto
└── purchase-tracker.tsx    # purchase dedup por transaction_id
```

## Funnel de ecommerce instrumentado

| Etapa | Evento GA4 | Dónde |
|---|---|---|
| Ver listado | `view_item_list` | `<ListingTracker>` en `app/page.tsx` (uno por sección) |
| Click en tarjeta | `select_item` | `components/product-card.tsx` (onClick de los `<Link>`) |
| Añadir desde tarjeta | `add_to_cart` | `components/product-card.tsx` (botón "Agregar") |
| Ver ficha | `view_item` | `<ProductViewTracker>` en `app/productos/[slug]/page.tsx` |
| Añadir desde ficha | `add_to_cart` | `components/add-to-cart.tsx` |
| Ver carrito | `view_cart` | `components/cart-view.tsx` (una vez al mount) |
| Quitar del carrito | `remove_from_cart` | `components/cart-view.tsx` (botón "Quitar") |
| Empezar checkout | `begin_checkout` | `components/checkout-form.tsx` (mount con items) |
| Elegir envío | `add_shipping_info` | `components/checkout-form.tsx` (cambio de rate) |
| Pagar | `add_payment_info` | `components/checkout-form.tsx` (submit, antes de Stripe) |
| **Compra** | **`purchase`** | `<PurchaseTracker>` en `app/checkout/success/page.tsx` (dedup por `order.number`) |

Todos los eventos siguen el schema estándar GA4 Ecommerce con `items[]`, `currency`, `value`.

## Meta Pixel

`track()` y `pageView()` mandan cada evento a GA4 y, si tiene equivalente, a Meta:

| GA4 | Meta | Parámetros |
|---|---|---|
| `page_view` | `PageView` | — |
| `view_item` | `ViewContent` | `content_ids`, `contents`, `content_name`, `content_category`, `value`, `currency` |
| `add_to_cart` | `AddToCart` | `content_ids`, `contents`, `num_items`, `value`, `currency` |
| `begin_checkout` | `InitiateCheckout` | igual que `AddToCart` |
| `add_payment_info` | `AddPaymentInfo` | igual que `AddToCart` |
| `purchase` | `Purchase` | igual que `AddToCart` + `eventID = purchase-<número de pedido>` |

El resto (`view_item_list`, `select_item`, `view_cart`, `remove_from_cart`,
`add_shipping_info`) se queda solo en GA. `content_ids` son los ids de **variante**
(los mismos `item_id` de GA): si se crea un catálogo en Meta, sus ids deben coincidir.

**Consentimiento**: a diferencia de GA (que manda pings sin cookies aunque se
rechace), nada de Meta se carga hasta que el usuario acepta el banner
(`ad_storage = granted`). Los eventos de la página en la que acepta se envían en ese
momento; si rechaza o no contesta, Meta no recibe nada.

**Exclusiones**: `/admin` nunca manda eventos a Meta. El pixel tiene
`disablePushState` para que los `PageView` salgan solo de `RouteTracker`.

**Verificar**: Administrador de eventos de Meta → el pixel → **Probar eventos**, o la
extensión **Meta Pixel Helper** de Chrome (acepta el banner primero).

## Microsoft Clarity

Grabaciones de visitas y mapas de calor. Proyecto `zr4le2tzkf`, compartido con el
sitio y Numerathum; la etiqueta `sitio = tienda` separa la tienda en el panel de
Clarity. Código: `lib/analytics/clarity.ts` (reglas) y `components/analytics/clarity.tsx`.

- Solo en `tienda.numerologia-cotidiana.com`. En vistas previas o local se prueba con
  `localStorage.setItem('nume_clarity_prueba', '1')` (quitarlo al terminar).
- Consentimiento: sin respuesta al aviso, sin cookies; si acepta, con cookies; si
  rechaza, no se carga. El aviso avisa a Clarity al cambiar.
- No se carga si la visita empieza en el panel (también en su ruta secreta), la
  cuenta, el pago confirmado o cancelado, o un carrito recuperado; ni si la dirección
  trae parámetros que no sean de campaña o `carrito` (Clarity guarda la dirección
  completa). Los enlaces a la cuenta son `<a>` y el pago vuelve con redirección, así
  que esas páginas siempre se deciden de nuevo.
- Se graban ocultos (`data-clarity-mask`): datos de la persona, de los reportes,
  dirección y factura en el pago; la cuenta, la confirmación y el panel.
- Nunca se manda a Clarity nombre, correo ni ids de la persona (`identify` no se usa).

## Custom dimensions a registrar en GA4

**Admin → Custom definitions → Create custom dimension**:

| Param name | Display name | Scope |
|---|---|---|
| `item_list_id` | List ID | Event |
| `item_list_name` | List Name | Event |
| `item_category` | Item Category | Event |
| `coupon` | Coupon | Event |
| `shipping_tier` | Shipping Tier | Event |
| `payment_type` | Payment Type | Event |
| `transaction_id` | Transaction ID | Event |

## Conversiones

**Admin → Events → Marca como conversión**:
- `purchase` (conversión principal)
- `add_payment_info` (deep funnel, micro-conversión)
- `begin_checkout` (micro-conversión para optimizar campañas)

## Audiencias recomendadas

### 1. "Abandono de carrito"
- Include: `add_to_cart` en últimos 30 días.
- Exclude: `purchase` en últimos 30 días.
- Membership duration: 30 días.

### 2. "Abandono de checkout"
- Include: `begin_checkout` en últimos 14 días.
- Exclude: `purchase` en últimos 14 días.
- Duration: 14 días.

### 3. "Interés en categoría X"
- Include: `view_item_list` con `item_list_id = cat_agenda-numerologica` (o la que quieras).
- Duration: 60 días.
- Uso: campaña específica de esa categoría.

### 4. "Compradores últimos 90d" (para LAL en Ads)
- Include: `purchase` en últimos 90 días.
- Duration: 540 días.

### 5. "High-value buyers"
- Include: `purchase` con `value > 500` (ajusta al AOV).
- Duration: 540 días.

### 6. "Vio producto sin comprar"
- Include: `view_item`.
- Exclude: `purchase`.
- Duration: 30 días.

## Reportes clave

### Funnel de compra
GA4 → **Explore → Funnel exploration**:
1. `view_item`
2. `add_to_cart`
3. `begin_checkout`
4. `add_payment_info`
5. `purchase`

Divídelo por `item_category` para ver dónde se caen los usuarios por tipo de producto (digital vs físico).

### Productos más vistos vs más comprados
GA4 → **Reports → Monetization → Ecommerce purchases**. Compara `Items viewed` con `Items purchased`. Los productos con alto view/purchase ratio son candidatos a optimizar en ficha/precio.

### Descuentos que convierten
GA4 → **Explore → Free form**:
- Rows: `coupon`
- Values: purchase count, revenue.

## Cross-domain con WEB-NUME

WEB-NUME dispara `outbound_click` con `link_domain = tienda.numerologia-cotidiana.com` cuando el usuario clickea a la tienda desde el sitio principal. Cuando la sesión cruza de dominio, GA4 la mantiene si:

1. Ambos dominios están en el mismo Data Stream (Admin → Data Streams → Configure your domains).
2. Los IDs de measurement no necesitan ser el mismo si tienes propiedades separadas, pero para atribución cross-site conviene una vista roll-up.

Como aquí la tienda usa `G-HE7B57PCBV` y WEB-NUME usa `G-42049MCJ59` (propiedades separadas), la vista cross-site se hace con Looker Studio o BigQuery (GA4 → Admin → BigQuery Links).

## Pruebas

1. `npm run dev` (puerto 3002) con `NEXT_PUBLIC_GA4_MEASUREMENT_ID` en `.env`.
2. Abre la tienda, acepta el banner de cookies.
3. GA4 → **Reports → Realtime**.
4. Navega: home → producto → añadir → carrito → checkout → simular compra.
5. Deberías ver la secuencia completa de eventos en Realtime.
6. Extensión **GA Debugger** de Chrome muestra los parámetros en consola.

## Pendientes

- Sumar TikTok Pixel (contrato ya tipado; mismo patrón que `meta-pixel.ts`).
- Refund tracking desde el flujo de reembolsos del admin.

## API de Conversiones de Meta (servidor)

Complementa al Pixel y a la API hospedada por Meta. Todo con el mismo `event_id`
que el navegador, así Meta deduplica.

- **Purchase**: lo manda `fulfillOrder` cuando el pedido pasa a pagado (webhooks de
  Mercado Pago/PayPal, retorno de PayPal o pedido de $0). `event_id =
  purchase-<número>`. Lleva correo, teléfono, nombre, fecha de nacimiento, ciudad,
  estado y CP cifrados (SHA-256), `external_id`, IP, navegador y `_fbp`/`_fbc`
  guardados en `orders.metadata.meta` al crear el checkout.
- **ViewContent, AddToCart, InitiateCheckout, AddPaymentInfo**: el navegador manda
  una copia a `/api/meta/events` (petición a la propia tienda, la frenan menos los
  bloqueadores) y el servidor la reenvía a Meta con IP, navegador y cookies.
- **Coincidencia avanzada en el Pixel**: el checkout pasa correo, teléfono, nombre
  y dirección (`setMetaUserData`); la página de compra exitosa pasa los datos del
  pedido ya cifrados (`setMetaHashedUserData`).
- **Consentimiento**: nada se manda a Meta si el visitante no aceptó cookies de
  publicidad (`tienda_consent.s.ad_storage = granted`). Los pagos de prueba no se mandan.

### Identidad del visitante (calidad de coincidencia)

Todo requiere consentimiento de publicidad. Las cookies son de la tienda (no viajan
a otros subdominios), salvo `_fbp`/`_fbc`, que usan el dominio raíz igual que el Pixel.

| Cookie | Qué es | Quién la crea | Duración |
|---|---|---|---|
| `nume_vid` | Visitante anónimo, 64 hexadecimales al azar. Es el `external_id` de todos los eventos, incluida la compra | Navegador; el servidor la renueva | 180 días |
| `_fbp`, `_fbc` | Las de Meta. Se crean antes del primer evento y el servidor las renueva sin cambiar su valor (Safari recorta las que nacen en JavaScript) | Navegador | 90 días |
| `nume_mid` | Correo, teléfono, nombre, ciudad, estado, CP y país del comprador, **solo en SHA-256**. httpOnly. Sin fecha de nacimiento | Servidor, además exige `ad_user_data = granted` | 180 días |
| `nume_mk` | Aviso de que existe `nume_mid`; sin él no se consulta nada | Servidor | 180 días |

- **Cuándo se recuerda a alguien**: al escribir su correo en el checkout
  (`/api/cart/guardar`), al pagar (`/api/checkout`) y con sesión iniciada
  (`/api/cuenta/login`, `/api/cuenta/session`; el equipo con rol admin no cuenta).
- **Cómo se usa**: el servidor completa con ella sus eventos, y el Pixel la pide a
  `/api/meta/identity` antes del primer evento (tope de 700 ms, solo si existe
  `nume_mk`). Esto también mejora la API hospedada por Meta, que copia los datos del Pixel.
- **Nunca se mezclan dos personas**: si cambia el correo, se descarta lo anterior.
- **Se olvida** al cerrar sesión o al rechazar publicidad.
- **Clic del anuncio**: el `fbclid` queda en memoria (no en el equipo) hasta que se
  acepta el banner; entonces se guarda en `_fbc`.
- **País**: el del envío; en compras digitales y visitantes anónimos, el de la IP (se
  guarda en `orders.metadata.meta.country` al pagar). La ciudad por IP no se manda.
- **Teléfono**: el número nacional toma la lada de ese país; si lo escriben con `+` se
  respeta. Si no se reconoce la lada, no se manda (`lib/analytics/meta-country.ts`,
  compartido por navegador y servidor).
- **Qué esperar**: un visitante nuevo y anónimo no puede llegar a la calidad de una
  compra; no hay correo que mandar. Suben los eventos de quien ya compró, dejó su
  correo o inició sesión.
- **Versión de la API**: v25.0 (vence el 29 de julio de 2028).

Código: `lib/analytics/meta-ids.ts` (compartido), `lib/meta-identity.ts`,
`lib/meta-hashed-identity.ts`, `lib/meta-account.ts`. Pruebas: `tests/meta-identity.test.ts`.

Variables en Vercel: `META_CAPI_ACCESS_TOKEN` (obligatoria para activar el envío),
`NEXT_PUBLIC_META_PIXEL_ID` y, opcional, `META_CAPI_TEST_EVENT_CODE` para ver los
eventos en "Probar eventos". Sin token, la tienda funciona igual y no manda nada
del servidor. Código: `lib/meta-capi.ts` (puro, con pruebas en
`tests/meta-capi.test.ts`) y `lib/meta-capi-send.ts` (envío).
