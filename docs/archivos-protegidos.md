# Archivos digitales protegidos

PDF que se vende con contraseña (la primera: Agenda Numerológica 2027 Digital PDF).

## Cómo se usa
1. Admin → producto digital → subir el PDF → marcar **Proteger el PDF con contraseña** → límite de descargas (5) → guardar.
2. Al guardar, el PDF pasa a una carpeta privada (`protegidos/`) y se borra la copia pública. `digital_assets.file_url` queda como `protegido://<llave>`.
3. Admin → **Descargas**: quién compró, con qué correo se abre, cuántas de 5 lleva, última fecha, país y aparato. Botón **+1 descarga**.

## Qué recibe el comprador
- El correo de compra trae el enlace y la contraseña (su correo, en minúsculas).
- El enlace abre una página; solo el botón (POST) descarga y cuenta. Abrirla, o que la abra un antivirus, no gasta descargas.
- Cada página lleva al pie "Copia personal de correo · Pedido" (en hojas dobles, en cada mitad).
- Cada quien baja su copia cifrada (AES-256, qpdf en WebAssembly). Puede leer, imprimir y anotar; no editar ni copiar texto.
- El enlace al archivo se firma por 10 minutos. Un pedido reembolsado o cancelado ya no descarga.

## Detalles
- La copia se guarda en `entregas/` y se rehace si cambia el PDF o el correo del pedido. Al subir una versión corregida, quienes ya compraron bajan la nueva.
- La bitácora vive en `order_items.metadata.downloads` (fecha, país y tipo de aparato; nunca la IP). No requirió migración.
- Un error nuestro al preparar el archivo no descuenta descargas.
- El producto queda con máximo 1 por pedido.
- GoodNotes no importa PDF con contraseña.
- El bucket de R2 tiene dominio público: los originales tienen nombre imposible de adivinar y su URL nunca se entrega.

## Código
`lib/protected-files.ts` (reglas), `lib/pdf-encrypt.ts`, `lib/pdf-stamp.ts`, `lib/protected-downloads.ts`, `lib/admin-digital-asset.ts`, `lib/download-page.ts`, `app/api/descargas/[token]`, `app/admin/descargas`. Pruebas: `tests/protected-files.test.ts`, `tests/pdf-encrypt.test.ts`.
