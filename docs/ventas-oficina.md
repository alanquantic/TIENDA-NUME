# Ventas de oficina en el admin

Módulo del admin de la tienda para registrar ventas hechas en oficina, sin pasar por el checkout en línea. Con él se puede:

- Crear cuentas y asignar o renovar licencias de Arithmax, planes de Numerathum y membresías.
- Consultar la cuenta de un cliente y reenviarle sus accesos.
- Generar reportes y reportes IA con los datos que pide cada uno.
- Consultar una bitácora con quién hizo cada acción y qué respondió cada sistema.

Rama: `claude/admin-ventas-oficina`.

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
5. La respuesta de cada sistema (código HTTP y cuerpo) queda en la bitácora.

**Montos.** Si no se captura un monto, se cobra el precio de catálogo. Si se cobra menos, la diferencia se registra como descuento. No se permite cobrar más que el catálogo. La cortesía se registra con total de $0.

**Productos.** Solo se permiten productos digitales, porque una venta de oficina no genera envío.

**Reportes.** Los reportes generados exigen el nombre y la fecha de nacimiento de la persona, y de la pareja cuando el reporte lo pide. Si falta un dato, la venta se rechaza; en el checkout en línea, en cambio, el reporte se omitía.

### Sistemas externos

Cada sistema expone tres rutas bajo una URL base, firmadas con `X-Signature` (HMAC-SHA256 con `STORE_WEBHOOK_SECRET`):

| Sistema | Grupos | Variable de entorno (URL base) |
|---|---|---|
| Arithmax | licencias | `ARITHMAX_OFFICE_API_URL` |
| Numerathum | Numerathum, Kit Primavera, Agenda física 2026 | `NUMERATHUM_OFFICE_API_URL` |
| Membresías (nume) | membresías 180/360 | `MEMBERSHIP_OFFICE_API_URL` (pendiente) |

Rutas: `<base>/purchase`, `<base>/resend-access` y `<base>/account-lookup`.

URLs de producción entregadas:

```
ARITHMAX_OFFICE_API_URL=https://arithmax-backend-production.up.railway.app/webhooks/store/office
NUMERATHUM_OFFICE_API_URL=https://numerathum.numerologia-cotidiana.com/api/webhooks/store-office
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

### Antes de mergear a `main`
- [ ] **Confirmar el contrato de `/purchase` de oficina** con Arithmax y Numerathum. La tienda envía el mismo payload que `purchase.completed`, más `order.origin` y `order.createdBy`. Si esas rutas esperan otro formato, hay que ajustar `notifyExternalPurchase`.
- [ ] Confirmar que esas APIs responden con el formato acordado: `results[]` con `action` (`created`, `renewed` o `already_applied`) en la compra, `status: "sent"` en el reenvío y `exists`/`planCode`/`expiresAt` en la consulta. La bitácora resume lo que hizo cada sistema a partir de esos campos.
- [ ] **Correr la migración 0013 en Neon** antes del merge. Sin la tabla, el admin de oficina falla.
- [ ] Variables en Vercel: `ARITHMAX_OFFICE_API_URL` y `NUMERATHUM_OFFICE_API_URL` (URL base, sin `/purchase`). Confirmar que `STORE_WEBHOOK_SECRET` existe y tiene el mismo valor que en las APIs.
- [ ] Desplegar las rutas nuevas de Arithmax y Numerathum (estaban pendientes de despliegue).

### Después del merge
- [ ] Prueba de punta a punta en producción con un correo de prueba:
  - [ ] Venta de licencia de Arithmax.
  - [ ] Venta de plan de Numerathum.
  - [ ] Venta de un reporte IA.
  - [ ] Revisar en la bitácora, en Monday y en el correo del cliente.
- [ ] Probar el reenvío de accesos y la consulta de cuenta en ambos sistemas.

### Abiertos
- [ ] **Membresías (nume):** falta que la API de nume implemente las rutas de oficina (`purchase`, `resend-access`, `account-lookup`). Mientras tanto:
  - Las ventas de membresía usan el webhook normal, que hoy está inactivo, y en la bitácora salen como "Sin conectar".
  - En el panel de accesos, Membresías aparece como "(pendiente)".
- [ ] **Monday:** las ventas en línea marcan la forma de pago (PayPal, Mercado Pago o Stripe). Para las de oficina esa columna queda vacía. Falta saber qué opción del tablero usar ("Efectivo", "Oficina", etc.) para conectarla.
- [ ] Una venta con varias unidades de un reporte usa los mismos datos para todas las unidades. Si cada unidad es para una persona distinta, se registran ventas separadas.
