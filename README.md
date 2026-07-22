# LegalAR

Plataforma multi-tenant, **por invitación**, para abogados argentinos: un chatbot con IA (cualquier modelo con tool-calling servido por [OpenRouter](https://openrouter.ai)) que consulta **en vivo** 9 fuentes jurídicas oficiales públicas, con suscripción mensual vía Mercado Pago.

El acceso es con **email y contraseña**, contra una whitelist que gestionás desde un dashboard de administración separado (`/admin`). Google OAuth existe en el código pero está deshabilitado — ver [Google OAuth](#google-oauth-deshabilitado-no-borrado) abajo.

## Fuentes incluidas (v1 — públicas, sin login)

BORA · BOPBA · InfoLeg · JUBA · SAIJ · CSJN · TFN · PTN · Normativa PBA

Los conectores provienen de [mcp-legal-ar](https://github.com/Probanza-ar/mcp-legal-ar) (ver `vendor/mcp-legal-ar/THIRD_PARTY_NOTICES.md`). Quedaron **excluidos** los conectores que requieren captcha o credenciales del abogado (PJN, Portal PJN, MEV, JusCABA, SCBA) — planificados para una fase 2 con sesiones de navegador por usuario.

## Dos apps, un backend

| | URL | Quién entra | Qué hace |
|---|---|---|---|
| App de clientes | `/` | Usuarios (rol "user") | Chat con IA, ver fuentes, cuenta/suscripción, cambiar contraseña |
| Admin dashboard | `/admin` | Admins de plataforma (rol "admin") | Gestionar whitelist (admins + clientes), elegir el modelo de IA por defecto, ver todos los estudios |

Son dos SPAs separadas con tokens de sesión independientes (`legalar_token` y `legalar_admin_token`): podés estar logueado en las dos a la vez sin que se pisen.

## Arquitectura

```
web/                  App de clientes (login, registro, reset de contraseña, chat con streaming + markdown, fuentes, cuenta)
web/admin/            Admin dashboard (login, whitelist, modelo de IA, estudios, cambiar contraseña)
web/vendor/           marked + DOMPurify vendoreados (render de markdown sanitizado)
server/
  env.js              Carga .env (sin dependencias externas)
  index.js            Fastify: rutas de auth + API REST + SSE + estáticos + rate limiting
  auth.js             Contraseñas (bcrypt), JWT de sesión, reset de contraseña, registro/login (tenant y admin)
  googleAuth.js        Login con Google OAuth 2.0 — código completo, DESHABILITADO (ver abajo)
  admin.js             Rutas /api/admin/* (whitelist, modelo por defecto, estudios, reset de password ajeno)
  db.js               SQLite (tenants, usuarios/whitelist, admins de plataforma, tokens de reset, conversaciones, uso)
  billing.js          Trial 14 días + suscripciones Mercado Pago (preapproval + webhook)
  openrouter.js        Cliente de OpenRouter: /models (filtrados por soporte de tools) y streaming de /chat/completions
  chat.js              Loop de tool-use (formato function-calling estilo OpenAI, streaming SSE)
  mcp/registry.js      Pool de conectores: cada fuente corre como proceso MCP stdio, expuesta como una tool "despachadora"
vendor/mcp-legal-ar/  Conectores vendoreados (build JS). saij-mcp/ tiene su propio
                      package.json (pdf-parse v1, distinto del v2 de la raíz) —
                      se instala solo vía el postinstall del package.json raíz.
```

- **Auth**: email + contraseña (bcrypt, 10 rounds). Los clientes se autoregistran (`/#/registro`, crea su estudio con trial de 14 días) o los da de alta un admin desde `/admin`. Los admins de plataforma **nunca se autoregistran** — los crea otro admin (o el bootstrap inicial).
- **Whitelist**: dos tablas — `platform_admins` (gente que entra a `/admin`) y `users` (clientes; cada fila pertenece a un `tenant`/estudio). El admin puede agregar cualquiera de las dos desde el dashboard, con o sin contraseña inicial.
- **Reset de contraseña**: `/#/forgot-password` (o `/admin/#/forgot-password`) genera un token de un solo uso, válido 1 hora. **No hay envío de email configurado todavía** — el link se imprime en los logs del servidor (`[auth] link de reset de contraseña para ...`). Ver "Enviar email real" abajo.
- **Modelo de IA**: lo elige únicamente el admin desde `/admin` → Modelo de IA — es el mismo para todos los estudios.
- **Límite de consultas / tarifa plana**: cada estudio tiene un límite mensual de mensajes (500 por defecto), configurable por el admin al darlo de alta o después desde `/admin` → Estudios. Marcando "Tarifa plana" ese estudio queda sin límite (`monthly_message_limit = 0`).
- **Chatbot**: vía OpenRouter, con las 9 fuentes disponibles como function-calling (una tool "despachadora" por fuente, para no chocar con el límite de 128 tools de OpenAI); cita fuentes y no inventa resultados. Las respuestas se renderizan como Markdown (sanitizado con DOMPurify).
- **Cobro**: `POST /api/billing/subscribe` crea una suscripción (preapproval) en Mercado Pago; el webhook `/api/webhooks/mercadopago` sincroniza el estado. Sin `MP_ACCESS_TOKEN` opera en modo demo.

## Seguridad de la auth

- Contraseñas: bcrypt (10 rounds), nunca en texto plano ni en logs.
- Mínimo 8 caracteres, al menos una letra y un número (`auth.js` → `validatePasswordStrength`).
- `/api/auth/register`, `/api/auth/login`, `/api/admin/auth/login`, `/api/auth/change-password`: 10 intentos / 15 min por IP.
- `/api/auth/forgot-password`, `/api/admin/auth/forgot-password`, `/api/auth/reset-password`: 5 intentos / hora por IP.
- Forgot-password nunca revela si un email existe — siempre devuelve el mismo mensaje genérico.
- Tokens de reset: aleatorios (32 bytes), se guarda solo su hash SHA-256, expiran a la hora, un solo uso, y se invalidan los pendientes de la misma cuenta al pedir uno nuevo.

## Migrar cuentas que dependían solo de Google OAuth

Si tenías usuarios/admins que nunca tuvieron contraseña (se dieron de alta cuando el login era solo Google), en `/admin` → Whitelist esas filas aparecen como **"Sin contraseña"**. Dos formas de resolverlo:

1. **Vos como admin**: click en "Editar contraseña" al lado de esa cuenta y escribila directamente — como el servicio no está abierto a toda la internet, es más simple que mandar un link por email. Funciona igual para fijar la contraseña por primera vez o para cambiarla después.
2. **La propia persona**: puede ir a "¿Olvidaste tu contraseña?" en la pantalla de login con su email — genera un link de un solo uso que hoy se loguea server-side (no hay envío de email configurado).

## Borrar clientes

Desde `/admin` → Whitelist, "Borrar" en la fila de un cliente elimina el usuario junto con sus conversaciones y su uso registrado; si era el único usuario de su estudio, borra el estudio también. Es irreversible — para solo cortarle el acceso sin perder sus datos, usá "Deshabilitar" en cambio.

## Google OAuth — deshabilitado, no borrado

El código completo de Google OAuth 2.0 sigue en `server/googleAuth.js`, las rutas `/api/auth/google/start` y `/api/auth/google/callback` en `server/index.js`, y el botón "Continuar con Google" en ambos frontends (oculto vía `googleEnabled`, que lee `GET /api/auth/status`). Hoy las rutas ni se registran (`googleAuth.isEnabled()` es `false`), así que devuelven 404.

**Para reactivarlo, sin tocar código:**

1. En Google Cloud Console: **APIs & Services → Credentials → Create Credentials → OAuth client ID**, tipo "Web application". Como "Authorized redirect URI": `http://localhost:3000/api/auth/google/callback` (o tu dominio de producción).
2. En `.env`:
   ```
   GOOGLE_OAUTH_ENABLED=true
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   ```
3. Reiniciar el servidor. Las rutas y el botón vuelven a aparecer solos.

Las columnas `google_sub` en `users` y `platform_admins` tampoco se borraron — quedan listas para usarse de nuevo.

## Correr localmente

```bash
cp .env.example .env   # completar OPENROUTER_API_KEY, LEGALAR_JWT_SECRET, LEGALAR_BOOTSTRAP_ADMIN_EMAIL/_PASSWORD
npm install
npm start              # http://localhost:3000  (clientes)  /  http://localhost:3000/admin  (admin)
```

Conseguí una API key de OpenRouter en [openrouter.ai/keys](https://openrouter.ai/keys). Requiere Node.js ≥ 20.

## Producción (mínimo indispensable)

- HTTPS obligatorio (reverse proxy: Caddy/nginx/Cloudflare).
- `LEGALAR_JWT_SECRET` fuerte y persistente (si cambia, se cierran todas las sesiones activas, tanto de clientes como de admins).
- **Enviar email real**: hoy el link de reset de contraseña solo se loguea server-side (no hay proveedor de email configurado). Antes de producción, conectar `requestUserPasswordReset`/`requestAdminPasswordReset` en `server/auth.js` a un proveedor real (SMTP, SendGrid, Resend, etc.) en vez de (o además de) loguearlo.
- `MP_ACCESS_TOKEN` de producción + configurar la URL del webhook en el panel de Mercado Pago (`https://tu-dominio/api/webhooks/mercadopago`).
- Backup del directorio `data/` (SQLite) — ahí vive la whitelist completa y los hashes de contraseña, no solo las conversaciones.
- Los conectores hacen scraping de portales estatales: monitorear errores por fuente en `/api/sources` y considerar rate limiting adicional si crece el volumen.
