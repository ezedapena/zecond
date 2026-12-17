# 08 · Publicar en Netlify (plan gratuito)

Zecond está armado para el plan gratuito de Netlify y para uso personal: la
app la usás vos, y el sitio queda en tu portfolio.

## Qué se publica y dónde

```
  navegador ──► CDN de Netlify ── /            → client/dist (la app React, archivos estáticos)
                       │
                       └──────── /api/*        → función netlify/functions/api.mts
                                                      │  (la misma app Hono de server/src/app.ts)
                                                      ▼
                                          Netlify Database (Postgres)
```

| Pieza | Qué es | Archivo |
|---|---|---|
| La app | Archivos estáticos que compila Vite | `client/dist` (lo arma `npm run build`) |
| La API | **Una sola función** que atiende todo `/api/*` | [netlify/functions/api.mts](../netlify/functions/api.mts) |
| Los datos | Postgres administrado por Netlify | migraciones en [netlify/database/migrations](../netlify/database/migrations) |
| La configuración | Build, redirecciones y cabeceras de seguridad | [netlify.toml](../netlify.toml) |

Las migraciones (el esquema de las tablas) las aplica Netlify **antes** de
publicar cada deploy: si una falla, el deploy no sale.

## ¿Por qué entra en el plan gratis?

El plan gratuito da **300 créditos por mes** con un **límite duro**: si se
acaban, Netlify pausa el sitio hasta el mes siguiente. **No cobra nada.**

- **La función** solo consume mientras atiende un pedido. Un turno de charla de
  10 segundos gasta del orden de 0,03 créditos.
- **La base** se duerme a los 5 minutos sin uso y consume créditos mientras está
  despierta. Con uso personal (un rato por día) queda muy por debajo del límite.
- **Lo que haría explotar el consumo** es algo prendido todo el tiempo. Por eso
  no hay un servidor Node permanente y las **notificaciones vienen apagadas**:
  el chequeo periódico de recordatorios despertaría la base una y otra vez (ver
  [04-notificaciones.md](04-notificaciones.md)).

**Lo que sí se paga aparte es la API de Claude**, en la Claude Console. Para que
nadie más la use, Zecond tiene tres frenos:

1. **Registro cerrado**: solo los emails de `ZECOND_OWNER_EMAILS` pueden crear
   una cuenta.
2. **La key del servidor solo para los dueños**: aunque alguien entrara, no
   podría hablar con Claude usando tu saldo.
3. **Topes de uso**: `ZECOND_MESSAGES_PER_DAY` (100 por defecto) y
   `ZECOND_MESSAGES_PER_MINUTE` (6).

Una cuarta red, fuera del código: en la Claude Console podés ponerle un límite
de gasto mensual al workspace de la key.

## Paso a paso

> Nada de esto se hace solo. Cada paso que publica algo lo decidís vos.

**1. El repositorio.** Subí el proyecto a GitHub. Antes, confirmá que `.env` no
está en el commit (`.gitignore` lo excluye) y que ninguna key aparece en el
código:

```powershell
git status --ignored
```

**2. La CLI de Netlify y tu cuenta.** Instalala, iniciá sesión y verificá que
la cuenta sea la correcta:

```powershell
npm install -g netlify-cli
```

```powershell
netlify login
```

```powershell
netlify status
```

**3. El sitio.** Creá el sitio conectado al repo de GitHub, desde el panel de
Netlify ("Add new project" → importar el repo) o con `netlify init`. El build ya
está configurado en `netlify.toml`.

**4. La base.** Creala desde el panel del sitio, en la sección de Database.
Netlify pide que el proyecto tenga el paquete `@netlify/database`; ya está en
`package.json`.

**5. Las variables de entorno.** En el panel (Project configuration →
Environment variables) o con `netlify env:set`. **Nunca** en `netlify.toml` ni
en el repo: los dos son públicos, y además Netlify no le pasa a las funciones
las variables de `netlify.toml`.

| Variable | Valor | Obligatoria |
|---|---|---|
| `APP_SECRET` | 64 caracteres aleatorios (ver abajo) | Sí (cifra las keys que cargues en Ajustes) |
| `ZECOND_OWNER_EMAILS` | Tu email (o varios, separados por coma) | Sí, si no nadie puede registrarse |
| `ANTHROPIC_API_KEY` | Tu key de la Claude Console | Sí, salvo que cargues la key en Ajustes |
| `ZECOND_MESSAGES_PER_DAY` | Tope diario de mensajes | No (100) |

Para generar `APP_SECRET`:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Guardalo también en un lugar seguro: si cambia, las keys guardadas en la base ya
no se pueden descifrar (ver [06-auth-y-seguridad.md](06-auth-y-seguridad.md)).

**6. Publicar.** Cada push a la rama principal publica una versión nueva. También
podés publicar a mano con `netlify deploy --prod`.

**7. Primer uso.** Abrí el sitio, tocá "Crear cuenta" con el email de
`ZECOND_OWNER_EMAILS` y listo. Cualquier otra persona ve "El registro está
cerrado".

## Límites que conviene conocer

- **60 segundos por pedido**, también para las respuestas en streaming. Zecond
  corta cada turno a los 50 s (`ZECOND_TURN_TIMEOUT_MS`) y te avisa. Lo que
  Claude ya alcanzó a hacer queda guardado. Con Haiku y `effort: low`, un turno
  normal tarda pocos segundos.
- **Arranque en frío**: el primer pedido después de un rato sin uso tarda un
  poco más, porque se despiertan la función y la base.
- **Los logs** de la API están en el panel: Logs → Functions. Ahí aparecen las
  líneas `[claude] turno ok ...` con los tokens de cada turno.

## Probar como en Netlify, en tu máquina

`npm run dev` usa la misma app Hono, pero con **PGlite**: un Postgres completo
que corre dentro de Node y guarda los datos en `server/data/pglite`. No hace
falta instalar nada. Las migraciones son las mismas de
`netlify/database/migrations` ([server/src/db-local.ts](../server/src/db-local.ts)).

Si querés reproducir Netlify al detalle (función, redirecciones y base
local de Netlify), está `netlify dev`. No hace falta para el día a día.
