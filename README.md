# The Base

Portal de comercio de The Base para cartas individuales y producto sellado de Magic: The Gathering.

## Estructura

- `frontend/`: aplicación React, páginas y carpeta para imágenes.
- `backend/`: API Express y conexión a PostgreSQL.
- `frontend/Pages/`: páginas de inicio de sesión y dashboard.

## Desarrollo

Instala las dependencias con `npm install`. Ejecuta `npm run dev` para iniciar Vite y `npm run dev:backend` para iniciar la API en `http://localhost:3001`. `npm run build` genera la versión de producción del frontend.

La API usa `backend/.env` para cargar `DATABASE_URL` y `GOOGLE_CLIENT_ID`; consulta `backend/.env.example` como plantilla. Ese archivo local está excluido de Git y no debe compartirse. En Railway, configura `DATABASE_URL` en las variables del servicio del backend con la referencia a la URL interna de PostgreSQL del mismo proyecto; el backend la lee directamente del entorno y no depende del `.env` local. No guardes la URL ni su contraseña en el repositorio. El comando de inicio de Railway debe ser `npm start` o `npm run start:backend`; ambos ejecutan `npm run db:setup` con la conexión del entorno antes de iniciar la API. El esquema es idempotente y crea tablas, pero no importa registros de inventario ni datos de la base local. Para migrar los datos de las tablas actuales, configura temporalmente `RAILWAY_DATABASE_URL` con la URL pública de PostgreSQL y ejecuta `npm run db:migrate:railway` desde el entorno local; el script conserva inventario, cuentas y pedidos, rechaza tablas destino con datos y no copia sesiones activas. También puedes aplicar el esquema manualmente con `npm run db:setup`. Al iniciar, el backend sincroniza `magic_cards` con Scryfall (`game:paper lang:en`) si no hubo una sincronización exitosa durante el último mes; se actualiza página por página y usa un bloqueo de PostgreSQL para evitar ejecuciones simultáneas. En `magic_inventory`, `foil` indica si el artículo usa `foil_price` o `market_price`; el backend vuelve a calcular el precio desde la base al preparar el checkout y guarda el indicador en el detalle del pedido.

El frontend usa rutas relativas `/api`. En desarrollo, Vite las reenvía a `http://localhost:3001`; en Vercel, `vercel.json` las reescribe al backend `https://thebaseweb-production.up.railway.app`. Esto mantiene las llamadas y la cookie de sesión en el mismo origen del portal, evitando que Safari o Chrome móvil bloqueen la cookie como si fuera de terceros. No configures `VITE_API_URL` en Vercel; si ya existe, elimínala y vuelve a desplegar. En Railway, configura `FRONTEND_URL=https://the-base-web.vercel.app` con el origen público exacto del frontend. Configura un cliente OAuth de tipo Web en Google Cloud y autoriza los orígenes `http://localhost:5173` y `https://the-base-web.vercel.app`; coloca su Client ID en `backend/.env` y reinicia el backend. `GET /api/health` comprueba la conexión, `GET /api/cards` devuelve las cartas y la API de autenticación permite registrarse, iniciar/cerrar sesión y consultar la sesión actual.

El botón de Google usa Google Identity Services y el backend verifica cada ID token. En el primer acceso se solicita confirmación antes de crear la cuenta o vincularla con un correo existente; después de guardar `google_sub`, no se vuelve a pedir esa confirmación. El token de Google se sigue verificando en cada acceso. Las cuentas Google reciben automáticamente un nombre de usuario basado en su correo y no necesitan contraseña local. Las cuentas de correo usan contraseñas derivadas con scrypt. Las sesiones se guardan en PostgreSQL y el navegador recibe únicamente una cookie `HttpOnly`, `SameSite=Lax` con expiración de siete días.

## Productos TCG sellados

`tcg_sealed_catalog` es el catálogo de referencia y `tcg_sealed_inventory` contiene los productos que se publican para venta, con precio manual en MXN y existencias. Ambas tablas conservan la categoría en `tcg`; la relación impide que el TCG del inventario difiera del producto de referencia. TCGCSV precarga los productos sellados de Magic (categoría `1`) desde sus grupos, productos e información de precios. El precio de mercado USD se guarda solo como referencia; el precio MXN de venta se define en el inventario. Las imágenes se sirven desde las URLs de TCGplayer proporcionadas por TCGCSV, no se cargan a The Base. Los administradores pueden iniciar una sincronización manual desde la página de administración; el backend también actualiza el catálogo al iniciar cuando la última sincronización exitosa tiene más de un mes.

TCGCSV se consulta desde el backend y no requiere una API key. La integración usa sus endpoints públicos de categorías, grupos, productos y precios para Magic. Antes de usar comercialmente las imágenes y los datos de TCGCSV/TCGplayer, confirma que sus términos permitan ese uso.

La página de administración aparece solo para cuentas con `role = 'admin'`. Después de registrar/iniciar sesión con la cuenta propietaria, promuévela desde la consola SQL de Railway con una consulta como `UPDATE public.users SET role = 'admin' WHERE LOWER(email) = LOWER('tu-correo@example.com');`. El checkout valida los precios y el stock de nuevo en PostgreSQL; reserva existencias por 30 minutos y las restaura si el pago falla o vence.

## Pagos

El checkout usa Mercado Pago Checkout Pro. Configura `MERCADOPAGO_ACCESS_TOKEN` en `backend/.env` con una credencial de prueba para desarrollo; nunca la incluyas en el frontend ni la compartas. `MERCADOPAGO_ENVIRONMENT` usa `sandbox` por defecto y debe cambiarse a `production` al activar credenciales reales.

El dashboard y el carrito muestran los precios del inventario en MXN. El backend consulta Banxico (serie FIX SF43718), mantiene la tasa en caché durante cinco minutos y la usa para convertir precios de $1 USD o más; cada unidad con precio menor a $1 USD se cobra a $10 MXN. Añade el token de SIE de Banxico en `BANXICO_API_TOKEN`; si Banxico no está disponible, el dashboard indica que el precio MXN no está disponible y el checkout se detiene sin usar una tasa alternativa. El backend vuelve a consultar precios y existencias desde PostgreSQL, reserva el inventario durante 30 minutos y libera las reservas vencidas. Los webhooks consultan el pago directamente a Mercado Pago antes de cambiar el estado del pedido.

Para recibir notificaciones, configura en Mercado Pago la URL pública HTTPS `MERCADOPAGO_WEBHOOK_URL` con la ruta `/api/payments/mercadopago/webhook` y añade el secreto de firma a `MERCADOPAGO_WEBHOOK_SECRET`. `PUBLIC_APP_URL` debe ser la URL pública HTTPS del portal para que Mercado Pago pueda regresar al pedido; las URLs locales no se envían como retorno. Reinicia el backend tras modificar `backend/.env`.
