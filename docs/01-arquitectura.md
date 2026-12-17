# 01 · Arquitectura

## La foto completa

```
  Mac · Windows · iPhone                          Netlify
 ┌─────────────────────────────┐   HTTPS    ┌──────────────────────────────┐
 │ App React (PWA)             │ ─────────► │ CDN: la app compilada        │
 │  · voz (Web Speech API)     │            │                              │
 │  · Service Worker (sw.js)   │ ─/api/*──► │ Función "api" (Hono)         │
 └─────────────────────────────┘ ◄─stream── │  · loop de Claude ───────────┼──► API de Claude
                                            │  · reglas de negocio         │
                                            │         │                    │
                                            │  Netlify Database (Postgres) │
                                            └──────────────────────────────┘
```

- **La app es una PWA** (*Progressive Web App*): una web que se instala en la
  pantalla de inicio. Con el mismo código funciona en Mac, Windows e iOS, sin
  pasar por tiendas de apps.
- **La API es una sola función** de Netlify: se ejecuta solo cuando llega un
  pedido y no hay un servidor prendido todo el tiempo. Por eso entra en el plan
  gratuito (ver [08-netlify.md](08-netlify.md)).
- **Los datos están en Postgres**, administrado por Netlify. En tu máquina se
  usa PGlite, un Postgres que corre dentro de Node, así no hay que instalar nada.
- **Las notificaciones push están apagadas** (el código sigue completo). Ver
  [04-notificaciones.md](04-notificaciones.md).

## Stack

| Pieza | Tecnología | Por qué |
|---|---|---|
| Runtime | Node.js 22 | El que usa Netlify para las funciones; trae `.env` nativo (`process.loadEnvFile`) |
| HTTP | Hono | Usa `Request`/`Response` estándar, igual que las funciones de Netlify: el mismo código corre en Netlify y en tu máquina, streaming incluido |
| Hosting | Netlify (Functions + CDN) | Gratis para uso personal, HTTPS incluido (necesario para micrófono y PWA) |
| Base de datos | Netlify Database (Postgres) | Administrada, con migraciones versionadas que se aplican en cada deploy |
| Base local | PGlite | Postgres de verdad (el mismo SQL), sin instalar nada |
| Lenguaje | TypeScript, ejecutado con `tsx` en local | Sin paso de compilación en el servidor; Netlify empaqueta la función con esbuild |
| Validación | zod 4 | Valida lo que entra por HTTP **y** lo que devuelve Claude; además genera los JSON Schema de las herramientas |
| Claude | `@anthropic-ai/sdk` | SDK oficial: tipos, streaming, reintentos y errores tipados |
| Push | `web-push` | Firma y envía notificaciones con el estándar Web Push (VAPID). Apagado por defecto |
| Cliente | React 19 + react-router 7 | Componentes funcionales y hooks, sin librerías de estado |
| Build del cliente | Vite | Servidor de desarrollo instantáneo y build optimizado |
| Estilos | CSS plano con variables | Sin frameworks: un solo `styles.css` que podés leer entero |

El repo es un **monorepo con npm workspaces**: un solo `npm install` en la raíz
instala `server/` y `client/`.

## Estructura de carpetas

```
zecond/
├─ package.json              scripts globales (dev, build, start, typecheck)
├─ netlify.toml              build, redirecciones y cabeceras de seguridad
├─ .env.example              todas las variables de configuración, comentadas
├─ docs/                     esta documentación
├─ netlify/
│  ├─ functions/api.mts      la API en Netlify: le pasa cada pedido a la app Hono
│  └─ database/migrations/   el esquema de la base, en archivos SQL numerados
├─ server/
│  ├─ scripts/mock-claude.mjs  API de Claude falsa para pruebas
│  └─ src/
│     ├─ app.ts              la app Hono: middlewares de seguridad y rutas
│     ├─ dev.ts              servidor local (npm run dev): PGlite + app compilada
│     ├─ config.ts           variables de entorno y valores por defecto
│     ├─ db.ts               helpers de consultas (all, one, run) sobre un "driver"
│     ├─ db-netlify.ts       driver de Netlify Database
│     ├─ db-local.ts         driver PGlite + aplicación de migraciones en local
│     ├─ security.ts         contraseñas (scrypt), tokens, cifrado (AES-GCM)
│     ├─ auth.ts             sesiones con cookie, middleware requireAuth
│     ├─ http.ts             HttpError, validación de cuerpos con zod, IP del cliente
│     ├─ services/           reglas de negocio (usuarios, metas, check-ins,
│     │                      conversaciones, notificaciones, límites de uso)
│     ├─ claude/             todo lo del LLM (ver 02-integracion-claude.md)
│     ├─ push/               Web Push y el scheduler (apagados por defecto)
│     └─ routes/             endpoints HTTP: auth, goals, chat, settings, push, journal
└─ client/
   ├─ index.html             meta tags para iOS, manifest, íconos
   ├─ public/
   │  ├─ manifest.webmanifest  nombre, colores e íconos de la PWA
   │  ├─ sw.js                 Service Worker (solo push, sin caché)
   │  └─ icons/                generados con scripts/generate-icons.mjs
   └─ src/
      ├─ App.tsx             layout, navegación y rutas
      ├─ lib/                api (fetch + stream), auth, voz, push, tipos
      ├─ pages/              Hablar, Metas, Diario, Ajustes, Login
      └─ styles.css
```

## Capas del servidor

```
routes/   ← HTTP: valida la entrada, identifica al usuario, responde JSON
   │
services/ ← reglas de negocio. Las usan las rutas Y las herramientas de Claude
   │
db.ts     ← SQL (Postgres)
```

La regla más importante: **las herramientas de Claude no tocan la base
directamente**; llaman a los mismos `services/` que la interfaz. Si una regla
cambia, cambia para los dos.

Todas las funciones de `services/` reciben el `userId` y filtran por él. Así es
imposible, por construcción, que una persona (o Claude actuando en su nombre)
lea o modifique datos de otra.

### Un "driver" de base, dos implementaciones

`db.ts` no sabe si habla con Netlify Database o con PGlite: recibe un objeto con
un solo método, `query(sql, params)`. En Netlify se usa
[db-netlify.ts](../server/src/db-netlify.ts) (la conexión sale de la variable
que Netlify inyecta sola) y en local [db-local.ts](../server/src/db-local.ts).
El SQL es el mismo en los dos lados.

Algunos detalles de Postgres que vas a ver en el código:

- Parámetros con `$1, $2...` (nunca concatenación de strings).
- `INSERT ... RETURNING id` para saber el id de lo que se creó.
- `COUNT(*)::int`, porque Postgres devuelve los conteos como texto.
- `IS NOT DISTINCT FROM`: un `=` que también considera iguales dos `NULL`.
- Guardar varios mensajes de una charla es **una sola sentencia** (un `INSERT`
  y un `UPDATE` juntos con `WITH`): o se guarda todo o no se guarda nada, sin
  necesitar una transacción abierta entre pedidos.

## El modelo de datos

| Tabla | Qué guarda |
|---|---|
| `users` | email, hash de contraseña, nombre, zona horaria, key de Claude cifrada, perfil |
| `sessions` | sesiones abiertas (solo el hash del token) |
| `goals` | metas, con `parent_id` para armar el árbol (ver [03](03-metas-recursivas.md)) |
| `checkins` | cómo se sintió la persona: ánimo 1-5, emociones, resumen, meta relacionada |
| `conversations` | cada charla, y el modelo fijado si hubo que escalar a Opus |
| `messages` | cada mensaje de la charla, en el formato exacto de la API de Claude |
| `notifications` | recordatorios programados y su estado |
| `push_subscriptions` | los dispositivos donde la persona activó notificaciones |
| `rate_limits` | contadores de los límites de uso (intentos de login, mensajes por día...) |
| `app_kv` | configuración interna (por ejemplo, las claves VAPID generadas) |

**Migraciones.** Cada cambio de esquema es un archivo SQL nuevo en
`netlify/database/migrations/`, con un número adelante que define el orden. Netlify
las aplica antes de publicar cada deploy; en local las aplica `db-local.ts` al
arrancar y anota cuáles ya corrió. Una migración ya publicada no se edita: se
agrega otra.

## Desarrollo y producción

**En tu máquina** (`npm run dev`) corren dos procesos:

- `server` en el puerto **3001** (`ZECOND_PORT`), con `tsx watch` (se reinicia al
  guardar). Es [dev.ts](../server/src/dev.ts): la misma app Hono que en Netlify,
  con PGlite en `server/data/pglite`.
- `client` con Vite en el puerto **5173**, que recarga la página al guardar y
  reenvía todo lo que empieza con `/api` al 3001 (ver
  [client/vite.config.ts](../client/vite.config.ts)). Para el navegador es un
  solo origen, así que la cookie de sesión funciona sin configurar CORS.

**En Netlify**: `npm run build` compila la app a `client/dist/`, que sirve el
CDN, y Netlify empaqueta `netlify/functions/api.mts` (con todo lo que importa de
`server/src`) como función. Ver [08-netlify.md](08-netlify.md).

## Un recorrido completo

Cuando decís por voz *"hoy medité diez minutos y me sentí en calma"*:

1. El navegador transcribe el audio a texto (Web Speech API).
2. La app hace `POST /api/chat/message` con el texto y tu zona horaria.
3. Netlify despierta la función. La app Hono identifica tu sesión por la cookie,
   chequea los topes de uso, elige credenciales de Claude y empieza a responder
   en streaming.
4. El loop le manda a Claude el historial, tu mensaje y el contexto (metas,
   perfil, hora local).
5. Claude pide `log_checkin` (registrar cómo te sentiste). El servidor la
   ejecuta y la guarda en Postgres.
6. Claude responde con texto, que llega palabra por palabra a la app y, si
   activaste la lectura en voz alta, se lee frase por frase.
