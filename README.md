# The Base

Portal de comercio de The Base para cartas individuales y producto sellado de Magic: The Gathering.

## Estructura

- `frontend/`: aplicación React, páginas y carpeta para imágenes.
- `backend/`: API Express y conexión a PostgreSQL.
- `frontend/Pages/`: páginas de inicio de sesión y dashboard.

## Desarrollo

Instala las dependencias con `npm install`. Ejecuta `npm run dev` para iniciar Vite y `npm run dev:backend` para iniciar la API en `http://localhost:3001`. `npm run build` genera la versión de producción del frontend.

La API usa `backend/.env` para cargar `DATABASE_URL`; consulta `backend/.env.example` como plantilla. Ese archivo local está excluido de Git y no debe compartirse. El endpoint `GET /api/health` comprueba la conexión a PostgreSQL.

El inicio de sesión actual es una interfaz de demostración; todavía no valida credenciales ni se conecta a la API.
