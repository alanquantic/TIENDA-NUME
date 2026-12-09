# Ventas de oficina en el admin

Módulo del admin de la tienda para registrar ventas hechas en oficina, sin pasar por el checkout en línea. Con él se puede:

- Crear cuentas y asignar o renovar licencias de Arithmax, planes de Numerathum y membresías.
- Consultar la cuenta de un cliente y reenviarle sus accesos.
- Generar reportes y reportes IA con los datos que pide cada uno.
- Consultar una bitácora con quién hizo cada acción y qué respondió cada sistema.

Rama de integración: `codex/ventas-oficina`.

## Decisiones

| Tema | Decisión |
|---|---|
| Correos de accesos | Los manda cada sistema (Arithmax, Numerathum, nume), no la tienda. |
| ¿Cuenta como venta? | Sí. Aparece en pedidos y métricas y se sube a Monday. |
| Autor de cada acción | Hay varios admins; la bitácora guarda quién lo hizo, con la identidad de la API de nume. |
| Monday | Las ventas de oficina se registran igual que las de línea. |
| Renovaciones | Cada API extiende desde el vencimiento vigente, usando `duration`. |

## Cómo funciona

La venta de oficina no tiene un flujo propio. Se crea un pedido y se procesa con el mismo `fulfillOrder` de una compra en línea:

1. El admin captura la venta en **Admin → Oficina → Nueva venta**: cliente, productos digitales, datos para los reportes y forma de pago.
2. Se crea el pedido con:
   - `provider = 'manual'`
   - `metadata.origin = 'office'`
   - `metadata.createdBy = { id, email, name }`, el admin que la registró
   - `metadata.officePayment = { method, reference }`, donde `method` es efectivo, tarjeta, transferencia o cortesía
   - El id de pago es `OFICINA-<número>`, así que no se trata como pedido de prueba.
3. `fulfillOrder` lo marca como pagado y hace lo mismo que con una compra en línea: genera los reportes, lo sube a Monday, envía el correo de confirmación y el aviso al admin, y avisa a los sistemas externos.
4. El aviso a los sistemas externos lleva el mismo payload que `purchase.completed`, más `order.origin: "office"` y `order.createdBy`. Se envía a la ruta `/purchase` de oficina de cada sistema; si ese sistema no la tiene, se usa el webhook de compra en línea.
5. La respuesta de cada sistema queda en la bitácora. Las rutas de oficina confirman cada producto con `itemId` y `action`. El detalle del pedido permite reintentar avisos sin confirmar con el mismo `deliveryId`.

El pedido y sus líneas se guardan juntos. El formulario conserva el mismo identificador al repetir una solicitud con los mismos datos. La membresía de Nume habilita el blog premium con la cuenta del cliente. Los reportes del pedido llegan por enlace al correo. Si un reporte se demora o se recupera mediante el cron, la tienda avisa cuando está listo.

**Montos.** Si no se captura un monto, se cobra el precio de catálogo. Si se cobra menos, la diferencia se registra como descuento. No se permite cobrar más que el catálogo. La cortesía se registra con total de $0.

**Productos.** Solo se permiten productos digitales, porque una venta de oficina no genera envío.

**Reportes.** Los reportes generados exigen el nombre y la fecha de nacimiento de la persona, y de la pareja cuando el reporte lo pide. Si falta un dato, la venta se rechaza; en el checkout en línea, en cambio, el reporte se omitía.

### Sistemas externos

Cada sistema expone tres rutas bajo una URL base, firmadas con `X-Signature` (HMAC-SHA256 con `STORE_WEBHOOK_SECRET`):

| Sistema | Grupos | Variable de entorno (URL base) |
|---|---|---|
| Arithmax | licencias | `ARITHMAX_OFFICE_API_URL` |
| Numerathum | Numerathum, Kit Primavera, Agenda física 2026 | `NUMERATHUM_OFFICE_API_URL` |
| Membresías (nume) | membresías 180/360 | `MEMBERSHIP_OFFICE_API_URL` |

Rutas: `<base>/purchase`, `<base>/resend-access` y `<base>/account-lookup`.

URLs de producción entregadas:

```
ARITHMAX_OFFICE_API_URL=https://arithmax-backend-production.up.railway.app/webhooks/store/office
NUMERATHUM_OFFICE_API_URL=https://numerathum.numerologia-cotidiana.com/api/webhooks/store-office
MEMBERSHIP_OFFICE_API_URL=https://api-nume-production.up.railway.app/api/v1/webhooks/store/office
```

## Lo que se hizo

### Base de datos
- Migración `drizzle/0013_bitacora_admin.sql`: tabla `admin_audit_log`. Solo se insertan filas, nunca se editan. Guarda el admin, la acción, el estado, el sistema, el correo del cliente, el pedido y el detalle de la petición y la respuesta.

### Código
| Archivo | Qué hace |
|---|---|
| `lib/office/systems.ts` | Asigna cada grupo a su sistema y arma las URLs. |
| `lib/office/order-input.ts` | Validación del formulario y cálculo de montos. |
| `lib/office/create-order.ts` | Crea el pedido de oficina, lo procesa con `fulfillOrder` y lo registra en la bitácora. |
| `lib/office/access-api.ts` | Llamadas firmadas para consultar la cuenta y reenviar accesos. |
| `lib/office/audit.ts` | Escribe en la bitácora. Nunca lanza error, para no frenar la venta. |
| `lib/report-metas.ts` | Arma los datos de los reportes. Antes vivía dentro del checkout; ahora lo comparten el checkout y la oficina. |
| `lib/external-hooks.ts` | `postSignedJson` reutilizable; `notifyExternalPurchase` ahora devuelve la respuesta del sistema y envía las ventas de oficina a su ruta. |
| `lib/external-purchase.ts` | El payload incluye `order.origin` y `order.createdBy`. |
| `lib/fulfillment.ts` | En ventas de oficina, registra en la bitácora la respuesta de cada sistema. |
| `lib/admin-auth.ts` | `currentAdminActor()`: identifica al admin de la sesión (con el 2FA hecho). |
| `app/api/admin/oficina/ventas` | `POST`: registra una venta. |
| `app/api/admin/oficina/accesos` | `POST`: consultar cuenta o reenviar accesos. |

### Pantallas
- **Admin → Oficina** (`/admin/oficina`):
  - Panel de accesos: eliges el sistema y el correo y puedes consultar la cuenta o reenviar los accesos.
  - Ventas de oficina recientes.
  - Bitácora, filtrable por correo.
- **Nueva venta** (`/admin/oficina/nueva`): formulario con cliente, productos y variantes, datos de los reportes (con botón para copiar los datos del cliente), forma de pago, referencia, monto cobrado y nota.
- **Detalle del pedido**: tarjeta "Venta de oficina" con quién la registró, la forma de pago y el resultado del aviso a cada sistema.

### Tests
- `tests/office-sales.test.ts`, incluido en `npm run test:admin`: ruteo, URLs, montos, validación, payload con origen y datos de reportes.
- Pasan todas las suites: admin 33, Monday 65, correo 6, analítica 36, auth 11 y SEO 23.

## Pendientes

### Antes de habilitar en producción

- [x] Migración `0013` de la tienda aplicada en Neon.
- [x] Rutas de oficina de Arithmax y Numerathum integradas en sus ramas principales. Cada sistema tiene su propia migración de oficina.
- [x] Rutas de oficina de membresías en la rama `codex/ventas-oficina` de API-NUME. Reutilizan el alta y la renovación de la API y el correo de restablecimiento para el reenvío.
- [ ] Confirmar las migraciones y los despliegues de los receptores. En Vercel, configurar las tres URLs base y comprobar que `STORE_WEBHOOK_SECRET` coincide con el valor de los receptores.
- [ ] Configurar `MONDAY_OFFICE_PAYMENT_INDEXES` con los índices reales de los métodos habilitados por tablero. La variable acepta JSON con el formato `{"ID_TABLERO":{"efectivo":1,"tarjeta":2,"transferencia":3,"cortesia":4}}`. Los valores del ejemplo solo ilustran la estructura.
- [ ] Desde un entorno de pruebas, registrar un alta y una renovación de membresía, una licencia de Arithmax, un plan de Numerathum y un reporte IA. Confirmar el acceso al blog premium, la consulta y el reenvío de accesos, la bitácora, Monday y la entrega del reporte por correo.
- [ ] Probar un fallo de activación y recuperarlo desde el mismo pedido.

Una venta con varias unidades de un reporte comparte los datos de la persona. Para personas distintas, registra ventas separadas.
