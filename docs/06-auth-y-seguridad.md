# 06 · Login y seguridad

Todo con el módulo nativo `node:crypto`, sin librerías de autenticación.
Código: [server/src/security.ts](../server/src/security.ts),
[server/src/auth.ts](../server/src/auth.ts),
[server/src/routes/auth.ts](../server/src/routes/auth.ts) y
[server/src/app.ts](../server/src/app.ts).

El objetivo principal, además de proteger tus datos: **que nadie más pueda
gastar tu saldo de la API de Claude.**

## Solo vos: registro cerrado y key del servidor para los dueños

`ZECOND_OWNER_EMAILS` (uno o varios emails, separados por coma) define quiénes
son los dueños de esta instalación ([config.ts](../server/src/config.ts)):

| | Con `ZECOND_OWNER_EMAILS` | Sin definir |
|---|---|---|
| ¿Quién puede crear una cuenta? | Solo los dueños | Nadie en Netlify; cualquiera en tu máquina |
| ¿Quién usa la key del servidor (`ANTHROPIC_API_KEY`)? | Solo los dueños | Nadie en Netlify; cualquiera en tu máquina |

Así, aunque el sitio sea público (está en tu portfolio), una persona
desconocida ve el login y nada más: si intenta registrarse, recibe "El registro
está cerrado". Y si `ALLOW_SERVER_CREDENTIALS=false`, ni siquiera los dueños
usan la key del servidor: cada uno carga la suya en Ajustes.

## Límites de uso, guardados en la base

En Netlify cada pedido puede caer en una copia distinta de la función, así que
un contador en memoria no serviría. Los límites se guardan en la tabla
`rate_limits` ([services/ratelimit.ts](../server/src/services/ratelimit.ts)):
una sola sentencia suma 1 al contador y, si la ventana ya venció, lo reinicia.

| Qué | Límite | Para qué |
|---|---|---|
| Registro | 5 por hora por IP | Que no se puedan crear cuentas en masa |
| Login | 10 por minuto por IP | Frena a un atacante desde una máquina |
| Login | 10 cada 15 min por cuenta | Frena un ataque repartido entre muchas IPs contra tu email |
| Mensajes a Claude | 6 por minuto y 100 por día por persona | Tope de gasto (`ZECOND_MESSAGES_PER_MINUTE`, `ZECOND_MESSAGES_PER_DAY`) |
| Probar una key | 10 por hora por persona | Cada prueba llama a la API de Claude |
| Notificación de prueba | 5 por hora por persona | Solo si las notificaciones están prendidas |

La IP se toma de la plataforma (Netlify o el socket de Node), nunca de un header
como `X-Forwarded-For`, que cualquiera puede inventar.

## Contraseñas: scrypt

Nunca se guarda la contraseña. Se guarda `scrypt$<sal>$<hash>`:

- **scrypt** es una función de derivación **lenta a propósito** y que usa mucha
  memoria: probar millones de contraseñas contra un hash robado se vuelve caro.
  Se usa la versión asíncrona, que no frena al servidor mientras calcula.
- La **sal** (16 bytes aleatorios por usuario) hace que dos personas con la
  misma contraseña tengan hashes distintos.
- La comparación usa `crypto.timingSafeEqual`, que tarda lo mismo acierte o no.
- **Si el email no existe, igual se calcula un hash** (contra uno de mentira) y
  el error es el mismo: "Email o contraseña incorrectos". Ni el mensaje ni el
  tiempo de respuesta revelan qué emails tienen cuenta.

## Sesiones: token aleatorio + cookie httpOnly

Al iniciar sesión:

1. Se genera un token de 32 bytes aleatorios.
2. En la tabla `sessions` se guarda **su SHA-256**, no el token. Si alguien
   robara la base, no podría usar esas sesiones.
3. El token viaja al navegador en la cookie `zecond_session`:

| Atributo | Para qué |
|---|---|
| `HttpOnly` | JavaScript de la página no puede leerla: un script inyectado no puede robar la sesión |
| `SameSite=Lax` | El navegador no la manda en POSTs que vienen de otros sitios (mitiga CSRF) |
| `Secure` (fuera de tu máquina) | Solo viaja por HTTPS |
| 30 días | Después hay que volver a entrar |

En cada request, el middleware `requireAuth` hashea la cookie, busca la sesión
vigente y deja el usuario disponible con `c.get("user")`. Las sesiones vencidas
se borran en cada login (no hay un proceso de fondo que lo haga).

## Defensas en cada pedido

[app.ts](../server/src/app.ts) aplica a toda la API:

- **Chequeo de origen (CSRF).** Un pedido que cambia datos (POST, PUT, PATCH,
  DELETE) solo se acepta si el header `Origin` es el de la propia app. Es una
  segunda capa además de `SameSite=Lax`.
- **Cabeceras de seguridad** (`secureHeaders` de Hono): HSTS, `nosniff`, prohibido
  mostrarse dentro de un iframe de otro sitio, y `Cache-Control: no-store`
  para que ningún intermediario guarde datos personales.
- **Cuerpos de máximo 100 KB**, validados con zod.

Las pantallas (los archivos estáticos) tienen sus propias cabeceras en
[netlify.toml](../netlify.toml), entre ellas una **Content Security Policy**
estricta: el navegador solo ejecuta scripts y estilos del propio sitio. Si
alguien lograra inyectar HTML, un `<script>` suyo no correría.

## API keys de Claude: cifradas en la base

Las keys que se cargan en Ajustes se guardan cifradas con **AES-256-GCM**:

- La clave de cifrado se **deriva** de `APP_SECRET` con HKDF, específica para
  este uso.
- Cada cifrado usa un IV aleatorio nuevo.
- GCM es **cifrado autenticado**: si alguien modifica el texto cifrado en la
  base, el descifrado falla en vez de devolver basura.
- Formato guardado: `v1:<iv>:<tag>:<datos>`. El `v1` permite cambiar el esquema
  en el futuro sin romper lo existente.
- La key nunca vuelve al navegador: Ajustes muestra solo `sk-ant-…a1b2`.

**`APP_SECRET`** hace falta en Netlify para cifrar y descifrar estas keys: sin
él, guardar una key en Ajustes da error (el resto de la app funciona). En tu
máquina, si falta, se genera uno en `server/data/app-secret.txt`. Si lo
perdés o lo cambiás, las keys guardadas dejan de poder descifrarse y hay que
volver a cargarlas.

## Notificaciones: solo hacia servicios push reales

Cuando estén prendidas, el servidor manda pedidos a la dirección ("endpoint")
que le da el navegador al suscribirse. Para que nadie pueda usar eso para hacer
que el servidor llame a cualquier lado (lo que se conoce como *SSRF*), solo se
aceptan endpoints `https` de los servicios push de Google, Mozilla, Apple y
Microsoft ([push/webpush.ts](../server/src/push/webpush.ts)).

## Aislamiento entre usuarios

Cada función de `services/` recibe el `userId` y filtra por él en el SQL. Las
herramientas de Claude reciben un contexto con el `userId` de la sesión, no lo
eligen. Claude no puede, ni equivocándose ni por una instrucción inyectada,
tocar datos de otra persona. Todas las consultas usan parámetros (`$1`, `$2`),
nunca concatenación de strings.

## Mínimo privilegio para el LLM

Claude solo puede hacer lo que sus herramientas permiten, todo dentro de la
cuenta de la persona: crear y editar metas (sin borrar), registrar check-ins,
actualizar el perfil y, si están prendidas, programar y cancelar recordatorios
para ella misma. No puede mandar mensajes a terceros, leer otros datos ni
navegar.

Además, `MAX_ITERATIONS = 8` limita cuántas requests puede encadenar en un
turno, y cada turno se corta a los 50 segundos (`ZECOND_TURN_TIMEOUT_MS`).

## Checklist antes de publicar

- [ ] `APP_SECRET` largo y aleatorio, cargado en las variables del sitio (nunca en el repo).
- [ ] `ZECOND_OWNER_EMAILS` con tu email.
- [ ] `ANTHROPIC_API_KEY` en las variables del sitio, y un límite de gasto en la Claude Console.
- [ ] `.env` fuera del repo (`git status --ignored` lo muestra como ignorado).
- [ ] Después del primer deploy: registrarte con tu email y probar que otro email recibe "registro cerrado".
