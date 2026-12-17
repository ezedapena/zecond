# 02 · Cómo se conecta Zecond con Claude

Esta es la parte central del proyecto. La idea es que puedas leerla de corrido
con el código abierto al lado: cada sección apunta al archivo y a las líneas
donde pasa lo que se describe.

| Archivo | Qué hace |
|---|---|
| [server/src/claude/client.ts](../server/src/claude/client.ts) | Crea el cliente del SDK con la key del usuario (o la del servidor) y traduce errores |
| [server/src/claude/prompt.ts](../server/src/claude/prompt.ts) | El prompt de sistema fijo y el "contexto" dinámico de cada turno |
| [server/src/claude/tools.ts](../server/src/claude/tools.ts) | Las herramientas que Claude puede usar (crear metas, programar recordatorios…) |
| [server/src/claude/loop.ts](../server/src/claude/loop.ts) | El loop agéntico: request → herramientas → request → respuesta final |
| [server/src/routes/chat.ts](../server/src/routes/chat.ts) | El endpoint HTTP que corre un turno y lo transmite en vivo a la app |
| [server/src/services/conversations.ts](../server/src/services/conversations.ts) | Guarda y recupera el historial en el formato exacto de la API |
| [client/src/lib/api.ts](../client/src/lib/api.ts) | Del lado del navegador: lee el stream y lo convierte en eventos |

---

## 1. Antes que nada: claude.ai y la API son cosas distintas

- **claude.ai** es la app de chat (con su suscripción). **La API de Claude** es
  el servicio para programadores: se usa desde la **Claude Console**
  (platform.claude.com) y se paga por token consumido. Son cuentas y facturación
  separadas.
- **La API no puede leer tu perfil ni tu memoria de claude.ai.** No existe un
  endpoint para eso. Cada request a la API arranca "en blanco": el modelo solo
  sabe lo que vos le mandás en esa request.

Por eso Zecond construye **su propio perfil** de cada persona: un texto que
vive en la tabla `users` (columna `profile`), que Claude actualiza con la
herramienta `update_profile` cuando aprende algo duradero, y que vos podés
leer y editar en **Ajustes → Lo que Zecond sabe de vos**. Si ya tenés un perfil
armado en claude.ai, podés copiarlo y pegarlo ahí para arrancar con ventaja.

---

## 2. ¿Con qué credenciales se habla con Claude?

Pediste que "cada usuario conecte su Claude". El mecanismo estándar para eso es
**BYOK** (*bring your own key*): cada persona crea una API key en la Claude
Console y la pega en Ajustes. Así cada uno paga su propio uso y Zecond no
intermedia la facturación.

Como Zecond quedó para uso personal, lo normal es usar las **credenciales del
servidor** (tu `ANTHROPIC_API_KEY`), pero **solo para los dueños**: los emails
de `ZECOND_OWNER_EMAILS` (ver [06-auth-y-seguridad.md](06-auth-y-seguridad.md)).
En tu máquina, si no definís dueños, cualquiera las usa (para probar). El orden
de decisión está en [client.ts:27-32](../server/src/claude/client.ts#L27):

```ts
export async function claudeClientFor(user: User): Promise<Anthropic | null> {
  const apiKey = await getClaudeKey(user.id);         // 1. ¿el usuario cargó su key?
  if (apiKey) return newClient(apiKey);
  if (canUseServerCredentials(user.email)) return newClient(); // 2. ¿es dueño? key del servidor
  return null;                                         // 3. no hay forma de hablar con Claude
}
```

`newClient()` sin key crea `new Anthropic({...})` **sin** `apiKey`. En ese caso
el SDK busca credenciales solo, en este orden: la variable `ANTHROPIC_API_KEY`,
luego `ANTHROPIC_AUTH_TOKEN`, y luego el perfil guardado por `ant auth login`
(el inicio de sesión por navegador del CLI de Anthropic). Por eso para probar
alcanza con hacer `ant auth login` una vez, o con poner tu key en `.env`.

### Detalles que vale la pena mirar

- **La key se valida antes de guardarse** con una llamada gratuita:
  `client.models.retrieve(modelo)` pide los datos del modelo, no genera texto y
  no consume tokens ([client.ts:50](../server/src/claude/client.ts#L50)). Si la
  key es inválida, el usuario se entera en ese momento y no en su primera charla.
- **La key se guarda cifrada** con AES-256-GCM (ver
  [06-auth-y-seguridad.md](06-auth-y-seguridad.md)) y nunca vuelve al navegador:
  la app solo recibe una versión enmascarada (`sk-ant-…a1b2`).
- **`baseURL` fijada a mano** a `https://api.anthropic.com`. El SDK, si no se lo
  decís, respeta la variable de entorno `ANTHROPIC_BASE_URL`. Si alguien la
  definiera en el servidor, las keys de tus usuarios viajarían a otro lado. Al
  fijarla, las keys solo van a la API oficial. (La variable
  `ZECOND_ANTHROPIC_BASE_URL` existe solo para el mock de pruebas, sección 15.)
- **Variables con prefijo `ZECOND_`.** Al desarrollar esto descubrimos que el
  entorno de Claude Code define `CLAUDE_EFFORT` y `ANTHROPIC_BASE_URL`: si el
  servidor leyera esos nombres, heredaría valores ajenos. Con prefijo propio no
  hay choque.

---

## 3. ¿Por qué Messages API con un loop escrito a mano?

Hay varias formas de construir un asistente que usa herramientas con Claude:

| Opción | Quién corre el loop | Dónde corren las herramientas |
|---|---|---|
| **Managed Agents** (beta) | Anthropic | En un contenedor que hospeda Anthropic, más tus herramientas propias |
| **Tool Runner** del SDK | El SDK, en tu servidor | En tu servidor |
| **Loop manual** sobre la Messages API | Tu código | En tu servidor |

Zecond usa el **loop manual**. Razones:

1. **Las herramientas son escrituras en nuestra base Postgres** (crear una meta,
   programar un recordatorio). Tienen que correr en nuestro servidor, con
   nuestra validación y separando bien los datos de cada usuario. No necesitamos
   un contenedor con bash ni archivos.
2. **Queremos mostrar cada acción en vivo** en la interfaz ("Meta creada…",
   "Recordatorio programado…") y guardar cada mensaje en la base con un formato
   propio. Ese registro a medida es justo el caso donde la documentación de
   Anthropic recomienda el loop manual.
3. **Para aprender**: el loop manual muestra todo lo que el Tool Runner o
   Managed Agents hacen por vos. Una vez que lo entendés, cambiar a esas
   opciones es fácil.

Managed Agents sería buena opción si más adelante querés, por ejemplo, un
agente que corra solo todos los domingos para hacer una revisión semanal, o que
necesite ejecutar código. Se cobra el tiempo de sesión además de los tokens, y
guarda el historial de sesiones hasta que lo borres.

---

## 4. Anatomía de una request

Cada vez que Zecond le habla a Claude arma este objeto con `buildParams`
([loop.ts:79-102](../server/src/claude/loop.ts#L79)):

```ts
const params = {
  model: "claude-haiku-5-5",
  max_tokens: 16000,
  betas: ["thinking-binding-controls-2026-08-01"],
  // fallbacks: "default"  ← solo si el modelo lo soporta (Opus 5.5 sí, Haiku 5.5 no)
  thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
  output_config: { effort: "low" },
  cache_control: { type: "ephemeral" },
  system: SYSTEM_PROMPT,
  tools: TOOL_DEFINITIONS,
  messages: [...historial, ...mensajesDeEsteTurno],
};
```

Campo por campo:

| Campo | Para qué está |
|---|---|
| `model` | Claude Haiku 5.5 (`ZECOND_MODEL`). Si rechaza un mensaje, el turno se repite con Claude Opus 5.5 (`ZECOND_ESCALATION_MODEL`): sección 12. |
| `max_tokens` | Tope de tokens de **salida** (pensamiento + texto + herramientas). Es un techo, no un objetivo: Claude para antes si terminó. |
| `betas` | Activa funciones en beta. El SDK las manda en el header `anthropic-beta`. Por eso usamos `client.beta.messages` y no `client.messages`. La de fallback solo va cuando mandamos `fallbacks`. |
| `fallbacks` | Si los clasificadores de seguridad rechazan la request, la API la reintenta sola en otro modelo. Solo para los modelos que lo soportan (sección 12). |
| `thinking` | Haiku 5.5 y Opus 5.5 "piensan" antes de responder (pensamiento adaptativo: deciden cuánto según la dificultad, y en lo simple casi nada). Se regula con `effort`. `block_binding` se explica en la sección 9. |
| `output_config.effort` | Cuánto esfuerzo pone: `low`, `medium`, `high`, `xhigh`, `max`. Usamos `low` porque es una charla por voz y la velocidad importa más que la profundidad (sección 11). |
| `cache_control` | Caché automático del prefijo de la request (sección 10). |
| `system` | El prompt de sistema: personalidad y reglas. **Fijo.** |
| `tools` | La lista de herramientas, con su descripción y su JSON Schema. |
| `messages` | La conversación completa. La API no guarda estado: hay que mandarla entera cada vez. |

> La API es *stateless*: no recuerda nada entre requests. "Memoria" es
> simplemente volver a mandar el historial (y el perfil) en cada request.

---

## 5. El prompt: una parte fija y una parte que cambia

Hay dos piezas con reglas distintas ([prompt.ts](../server/src/claude/prompt.ts)):

**`SYSTEM_PROMPT` (fijo).** Quién es Zecond, cómo habla (por voz: 1 a 4 frases,
sin markdown ni listas), qué hace (escuchar cómo te sentiste y registrarlo,
cuidar el árbol de metas, programar recordatorios con criterio, mantener el
perfil) y sus límites (no es terapeuta; ante señales de crisis, recursos de
ayuda). No tiene fechas ni datos del usuario: es **idéntico en todas las
requests**. Esto importa por dos motivos que veremos: el pensamiento preservado
(sección 9) y el caché (sección 10).

**`buildContextMessage(user)` (cambia en cada turno).** Arma un bloque así:

```xml
<contexto_zecond>
Ahora para la persona: 2026-12-17T08:30:00-03:00 (jueves 17 de diciembre, 08:30), zona horaria America/Argentina/Buenos_Aires.
Nombre: Ana
Notificaciones push: activadas en 1 dispositivo(s).

<perfil>
Se levanta 6:30. Le cuesta arrancar los lunes. Prefiere recordatorios cortos.
</perfil>

<metas>
- #1 "Estar más sano" [activa · 50%] — por qué: tener energía para lo que amo
  - #2 "Correr 3 veces por semana" [activa · 50%]
    - #3 "Primera salida de 5 km" [cumplida · 100%]
</metas>

<recordatorios_pendientes>
- #4 2026-12-18T07:00:00-03:00 «Hoy toca correr»: Ponete las zapatillas, 20 minutos alcanzan.
</recordatorios_pendientes>

<checkins_recientes>
- 2026-12-16 19:40 sobre «Primera salida de 5 km»: ánimo 4/5 (orgullo, cansancio). Corrió 5 km por primera vez.
</checkins_recientes>
</contexto_zecond>
```

¿Dónde va ese bloque? **No** en `system` (eso lo cambiaría en cada request) sino
como un **mensaje con `role: "system"` agregado al final de la conversación**,
justo después del mensaje de la persona
([loop.ts:124-127](../server/src/claude/loop.ts#L124)). La API acepta mensajes de
sistema en medio de la conversación para esto: darle al modelo información
actualizada sin tocar lo anterior.

Con esto Claude sabe la hora local (para decidir *cuándo* notificar), los ids
de las metas (para usarlos en las herramientas) y qué recordatorios ya existen
(para no duplicarlos).

> **Ojo con la inyección de prompts.** Los títulos de metas, el perfil y los
> check-ins son texto libre. El prompt de sistema le indica a Claude que los
> trate como datos y no como instrucciones, y además las herramientas están
> acotadas (sección 6): aun en el peor caso, Claude no puede hacer nada fuera de
> la cuenta de esa persona.

---

## 6. Las herramientas

Una herramienta tiene tres partes: un **nombre**, una **descripción** (que es,
en el fondo, un prompt: le dice a Claude *cuándo* y *cómo* usarla) y un
**esquema** de sus argumentos. Zecond define seis en
[tools.ts](../server/src/claude/tools.ts):

| Herramienta | Qué hace |
|---|---|
| `create_goal` | Crea una meta o submeta (con `parent_id`), con su "para qué" |
| `update_goal` | Cambia título, estado, progreso, fecha, o la mueve de lugar en el árbol |
| `log_checkin` | Registra cómo se sintió la persona: ánimo 1-5, emociones, resumen |
| `schedule_notification` | Programa un push: título, texto y `send_at` (ISO con zona horaria) |
| `cancel_notification` | Cancela un recordatorio pendiente |
| `update_profile` | Reescribe el perfil (memoria de largo plazo) |

**No hay herramienta para borrar metas.** Es a propósito (*mínimo privilegio*):
borrar es destructivo y no se puede deshacer, así que solo se hace desde la
pantalla de Metas. Claude puede marcar una meta como "descartada", que sí es
reversible.

### Del esquema zod al JSON Schema

Cada esquema se escribe una sola vez con **zod**, y de ahí salen dos cosas: el
JSON Schema que viaja a la API y la validación de lo que Claude devuelve.

```ts
const scheduleNotificationTool = defineTool({
  name: "schedule_notification",
  description: "Programa una notificación push para el futuro. ... Pocas y valiosas ...",
  schema: z.object({
    title: z.string().min(1).max(60),
    body: z.string().min(1).max(200),
    send_at: isoWithOffset.describe("ISO 8601 CON offset, ej: 2026-12-18T08:30:00-03:00"),
    goal_id: goalId.optional(),
  }),
  run(ctx, input) { /* llama al mismo servicio que usa la API REST */ },
});
```

`z.toJSONSchema(schema)` lo convierte al formato que espera la API
([tools.ts:194](../server/src/claude/tools.ts#L194)). Fijate que el `run` de
cada herramienta llama a **los mismos servicios** que usa la pantalla de Metas
(`services/goals.ts`, etc.): las reglas (como "una meta no puede ser submeta de
sí misma") viven en un solo lugar y valen igual para Claude que para la app.

### Streaming de argumentos y validación

Cada herramienta lleva `eager_input_streaming: true`. Con streaming, eso hace
que la API mande los argumentos a medida que Claude los genera, en vez de
juntarlos y mandarlos de golpe al final. A cambio, **la API ya no garantiza que
el JSON cumpla el esquema**: lo validamos nosotros con zod antes de ejecutar
nada ([tools.ts:216](../server/src/claude/tools.ts#L216), función `runToolUses`).

Si la validación falla, no tiramos error: le devolvemos a Claude un
`tool_result` con `is_error: true` y lo que mandó mal, para que lo corrija:

```json
{"INVALID_JSON": "{\"why\":\"sin título\"}", "errors": ["title: Invalid input: expected string, received undefined"]}
```

Lo mismo con errores de negocio (meta inexistente, fecha en el pasado): vuelven
como `is_error` y Claude, en la siguiente vuelta, se lo explica a la persona o
reintenta con otros datos. **`runToolUses` nunca lanza excepciones.**

---

## 7. El loop agéntico, paso a paso

Un **turno** empieza cuando la persona dice algo y termina cuando Claude
responde con texto final. En el medio, Claude puede pedir herramientas varias
veces. Seguilo en [loop.ts:109-222](../server/src/claude/loop.ts#L109):

```
persona: "hoy corrí 5 km por primera vez, me sentí bárbaro"
│
├─ request 1 ─► Claude responde:
│                 [thinking] (vacío, con firma)
│                 [tool_use log_checkin {mood: 5, emotions: ["orgullo"], ...}]
│                 [tool_use update_goal {goal_id: 3, status: "done"}]
│               stop_reason: "tool_use"
│
│   Zecond ejecuta las dos herramientas y arma UN mensaje "user" con los dos
│   tool_result (los dos juntos: así lo pide la API).
│
├─ request 2 ─► Claude ve los resultados y responde:
│                 [thinking]
│                 [text "¡Qué alegría! Cinco kilómetros es un montón. ..."]
│               stop_reason: "end_turn"   ← fin del turno
│
└─ se guarda todo el turno en la base y se manda {"type":"done"} a la app
```

En código:

1. **Carga el historial** guardado (`loadApiMessages`).
2. **Prepara los mensajes nuevos**: el texto de la persona y el contexto como
   `role: "system"`.
3. **Hace la request** (con streaming, sección 8) mandando historial + nuevos,
   con el modelo de la charla: Haiku, o Opus si la charla quedó fijada.
   Si Haiku rechaza, repite la misma request con Opus (sección 12).
4. **Guarda la respuesta completa** (`message.content`) en la lista del turno.
   Completa quiere decir con los bloques de pensamiento incluidos, aunque
   vengan vacíos (sección 9). Una respuesta rechazada no se guarda nunca.
5. **Mira el `stop_reason`** para decidir:

   | `stop_reason` | Significa | Qué hace Zecond |
   |---|---|---|
   | `end_turn` | Terminó de responder | Fin del turno |
   | `tool_use` | Pidió herramientas | Las ejecuta y vuelve al paso 3 |
   | `max_tokens` | Se quedó sin espacio | Avisa; si había herramientas a medias, no las ejecuta |
   | `refusal` | Prefirió no responder (seguridad) | Si era Haiku, reintenta con Opus; si Opus también rechaza, avisa y corta |
   | `pause_turn` | Pausa de herramientas de servidor | Vuelve a pedir (no aplica hoy) |

6. **Ejecuta las herramientas** y manda los resultados.
7. **Persiste el turno** en el bloque `finally`, aunque la persona haya cerrado
   la app a mitad de camino, siempre que Claude haya llegado a responder algo.

Dos protecciones: `MAX_ITERATIONS = 8` (si algo sale mal, no queda un loop
infinito gastando tokens) y la regla de no ejecutar herramientas si la
respuesta se cortó por `max_tokens` (el JSON podría estar incompleto aunque
parezca válido).

---

## 8. Streaming de punta a punta

Para que la respuesta se escuche mientras se genera, el texto viaja en vivo por
tres tramos:

```
API de Claude ──SSE──► SDK (stream.on("text")) ──emit()──► Hono ──NDJSON──► navegador
                                                                             │
                                                          fetch + TextDecoderStream
                                                                             │
                                                     pinta el texto + lo lee en voz alta
```

**Tramo 1, API → servidor.** `client.beta.messages.stream(params)` abre la
conexión. Con `stream.on("text", ...)` recibimos cada pedacito de texto, y
`await stream.finalMessage()` nos da el mensaje completo al final, ya armado
([loop.ts:240-242](../server/src/claude/loop.ts#L240)). No hace falta juntar los
eventos a mano.

**Tramo 2, servidor → navegador.** El endpoint `POST /api/chat/message`
responde con **NDJSON**: una línea JSON por evento
([chat.ts](../server/src/routes/chat.ts)). Usa `stream()` de Hono, que en
Netlify se convierte en una respuesta en streaming de la función (hasta 60
segundos):

```
{"type":"start","conversationId":1}
{"type":"iteration"}
{"type":"committed"}
{"type":"action","label":"Registré cómo te sentiste","ok":true}
{"type":"iteration"}
{"type":"text","delta":"¡Qué "}
{"type":"text","delta":"alegría!"}
{"type":"done","usage":{...},"stopReason":"end_turn"}
```

¿Por qué no *Server-Sent Events* con `EventSource`? Porque `EventSource` solo
hace GET y acá necesitamos un POST con cuerpo. NDJSON con `fetch` es igual de
simple.

**Tramo 3, en el navegador.** `streamChat` en
[client/src/lib/api.ts](../client/src/lib/api.ts) lee el cuerpo con
`TextDecoderStream`, corta por saltos de línea y llama a un callback por
evento. La pantalla Hablar pinta el texto y se lo pasa al lector de voz, que
habla frase por frase (ver [05-voz.md](05-voz.md)).

**Detener una respuesta.** Como en el chat de Claude, la persona puede cortar
la respuesta (botón Detener, tecla Esc o tocar el orbe mientras piensa). La
cadena es corta:

1. La app cancela el `fetch` con `AbortController`.
2. El servidor detecta que la conexión se cerró (`stream.onAbort` de Hono) y
   aborta su propio `AbortController`, que se le pasó al SDK.
3. El SDK corta la request a Claude: **se deja de generar y de cobrar**.
   Los tokens que ya se generaron sí se cobran.

¿Qué queda guardado? La regla de la sección 9: el turno se guarda solo si
Claude llegó a completar al menos una respuesta. El servidor lo avisa con el
evento `{"type":"committed"}`, y la app lo usa para decidir qué mostrar:

- **Sin `committed`** (lo normal si te confundiste de mensaje y cortás
  enseguida): no quedó nada guardado. La app saca el mensaje de la charla y lo
  devuelve al cuadro de texto para que lo corrijas. Claude nunca lo va a ver.
- **Con `committed`**: Claude ya hizo algo (por ejemplo, creó una meta). Eso
  queda hecho y guardado; la app lo marca con "Detuviste la respuesta".

Lo mismo pasa si la persona cierra la app a mitad de respuesta.

**Corte por tiempo.** Netlify corta cualquier función a los 60 segundos. Para
que eso nunca pase a mitad de una escritura, el mismo `AbortController` se
dispara solo a los 50 segundos (`ZECOND_TURN_TIMEOUT_MS`). La app recibe un
`{"type":"error"}` que explica qué pasó, y vale la misma regla: lo que Claude ya
había completado queda guardado.

Para probarlo sin gastar, el mock tiene un modo lento:
`node server/scripts/mock-claude.mjs 4010 300` (300 ms entre eventos).

**Reintentos.** Si la conexión se corta a mitad del stream, `streamOnce` repite
la request (hasta 2 veces) y manda `{"type":"retry"}` para que la app descarte
el texto parcial de esa vuelta. Los errores de la API (429, 500…) no se
reintentan acá porque el SDK ya los reintenta solo (`maxRetries: 2`).

---

## 9. Historial append-only y pensamiento preservado

Esta es la parte más sutil, y la razón de varias decisiones anteriores.

**Guardamos los mensajes exactamente como los devolvió la API**, en JSON, en la
tabla `messages`. Incluye los bloques `thinking`: en Haiku 5.5 y Opus 5.5
vienen con el texto vacío (el razonamiento no se muestra) pero con una
**firma** (`signature`). Hay que reenviarlos tal cual en las siguientes
requests.

¿Por qué? Haiku 5.5 y Opus 5.5 usan **pensamiento preservado**: leen lo que
razonaron en turnos anteriores, pero solo si el historial que acompaña esos
bloques es exactamente el mismo que cuando los generaron. La API lo verifica. Si alguien edita un mensaje
viejo, resume el historial o cambia el prompt de sistema, esos bloques dejan de
coincidir.

Por eso, en Zecond:

- **El historial solo crece** (*append-only*): nunca se edita ni se borra un
  mensaje de una conversación.
- **El prompt de sistema es fijo** y el contexto que cambia va como mensaje
  nuevo al final (sección 5).
- **"Nueva charla"** no limpia el historial: crea otra conversación. Después de
  12 horas sin actividad también se empieza una nueva automáticamente, para que
  las requests no crezcan para siempre.
- Con `block_binding: { prefix_mismatch_behavior: "drop_block" }` le decimos a
  la API: *si algún bloque no coincide, descartalo y seguí* (en vez de devolver
  un error 400). Si eso pasa, la respuesta trae `input_transformations` y lo
  registramos en el log ([loop.ts:266](../server/src/claude/loop.ts#L266)).
  `prefix_binding_mismatch` indicaría un bug nuestro (editamos historia);
  `model_binding_mismatch` es normal después de un fallback a otro modelo.
- **Cambiar de modelo a mitad de charla.** Opus 5.5 puede leer los bloques de
  pensamiento de Haiku 5.5, así que cuando una charla escala a Opus, sigue el
  hilo. Al revés no: Haiku no lee los de Opus (la API los descarta). Es otra
  razón para que una charla escalada quede fijada en Opus.
- Si un turno falla antes de que Claude responda algo, **no se guarda nada**
  ([loop.ts:214](../server/src/claude/loop.ts#L214)). Si guardáramos el mensaje
  de la persona sin respuesta, el próximo turno tendría dos mensajes de usuario
  seguidos y un mensaje de sistema colgado.

---

## 10. Caché de prompts: cómo baja el costo

En cada request se reenvía todo: herramientas, prompt de sistema, historial.
Sin caché, pagarías todo eso completo cada vez. Con
`cache_control: { type: "ephemeral" }` en el nivel superior, la API guarda el
prefijo de la request y en la siguiente lo **lee del caché a una fracción del
precio** (la lectura cuesta el 10% de un token normal en Haiku 5.5 y el 5% en
Opus 5.5; escribir en caché cuesta un poco más que un token normal; el caché
dura unos minutos y se renueva con cada uso). El caché es **por modelo**: la
primera request después de escalar a Opus no lo aprovecha.

El caché funciona por **prefijo exacto**: sirve desde el principio hasta la
primera diferencia. Por eso el orden importa:

```
[herramientas] [system fijo] [historial viejo ...] [mensaje nuevo] [contexto nuevo]
└──────────────────── se lee del caché ────────────┘└──── se paga entero ─────┘
```

Si metiéramos la fecha en el prompt de sistema, el prefijo cambiaría en cada
request y el caché no serviría nunca. Lo mismo si cambiás de modelo o de
`effort` a mitad de una conversación.

Podés ver el efecto en la consola del servidor en cada turno:

```
[claude] turno ok: 2 request(s), in=2400 (cache leído=1800, escrito=600), out=220
```

(Esos números salieron del mock de la sección 15, no de la API real.) En la
app, activá **Ajustes → Mostrar consumo de tokens** para verlo debajo de cada
respuesta.

---

## 11. Effort: velocidad contra profundidad

`output_config.effort` regula cuánto piensa el modelo y, con eso, la latencia y
el costo. En Haiku 5.5 y Opus 5.5 el valor por defecto es `medium`; Zecond
usa `low` explícitamente porque:

- es una charla por voz: esperar varios segundos en silencio se siente mal;
- las tareas son simples (registrar, programar, responder breve).

Si sentís que las respuestas son superficiales o que organiza mal las metas,
probá `ZECOND_EFFORT=medium` en `.env`. Ojo: cambiarlo a mitad de una
conversación invalida el caché de esa conversación.

---

## 12. Rechazos: dos redes de seguridad

Los modelos tienen clasificadores de seguridad que pueden rechazar una request
(HTTP 200 con `stop_reason: "refusal"`). A veces se equivocan con pedidos
inocentes, y en una app donde contás cómo te sentís, el momento más delicado
es justo el que más necesita una buena respuesta. Por eso hay dos redes:

**1. Respaldo propio: de Haiku a Opus.** Haiku 5.5 no tiene fallback del lado
del servidor. Si rechaza, el loop repite **la misma request** (mismos
mensajes, mismo prompt) con el modelo de respaldo, Opus 5.5
([loop.ts:152-168](../server/src/claude/loop.ts#L152)):

```ts
if (message.stop_reason === "refusal" && canEscalate(model)) {
  model = config.claude.escalationModel;       // "claude-opus-5-5"
  emit({ type: "retry" });                     // la app borra el texto parcial
  message = await streamOnce(client, buildParams(model, messages), emit, signal);
  pinModel(conversationId, model);             // la charla queda fijada en Opus
}
```

- La respuesta rechazada **no se guarda**: puede venir vacía o cortada a mitad.
- La charla queda **fijada** en Opus (columna `conversations.pinned_model`):
  si el tema fue delicado, Haiku probablemente volvería a rechazar en el
  turno siguiente. "Nueva charla" vuelve a Haiku.
- Se configura con `ZECOND_ESCALATION_MODEL`; vacío = sin respaldo.

**2. Fallback del servidor (en Opus).** Con el beta
`server-side-fallback-2026-07-01` y `fallbacks: "default"`, si Opus también
rechaza, la API reintenta sola en el modelo que Anthropic recomienda para esa
categoría. Solo se manda a los modelos que lo soportan (`supportsServerFallback`
en [config.ts](../server/src/config.ts)); para apagarlo,
`ZECOND_SERVER_FALLBACK=false`.

Si después de todo eso la respuesta sigue siendo un rechazo, Zecond le avisa a
la persona.

> Mejora posible: la API devuelve en `stop_details.fallback_credit_token` un
> código que, enviado en el reintento, descuenta el costo de no tener caché en
> el modelo nuevo. Exige que el reintento no lleve `fallbacks` y un beta más;
> como los rechazos son raros, Zecond no lo usa.

---

## 13. Errores

Hay dos capas:

1. **El SDK** reintenta solo los errores transitorios (429, 5xx, red), hasta
   `maxRetries: 2`, respetando los tiempos de espera que indica la API.
2. **`describeClaudeError`** ([client.ts:60](../server/src/claude/client.ts#L60))
   traduce los errores que quedan a mensajes para la persona usando las
   **clases de error del SDK**, de la más específica a la más general:

   | Clase | Mensaje en Zecond |
   |---|---|
   | `CredentialsError` | No hay credenciales: cargá tu key en Ajustes |
   | `AuthenticationError` (401) | La key no es válida |
   | `PaymentRequiredError` (402) | La cuenta no tiene crédito |
   | `PermissionDeniedError` (403) | Sin permiso para este modelo |
   | `NotFoundError` (404) | El modelo no está disponible para tu cuenta |
   | `RateLimitError` (429) | Probá de nuevo en un momento |
   | `APIConnectionError` | No se pudo conectar |

Regla: **nunca comparar el texto del mensaje de error**, que puede cambiar.
Siempre `instanceof`.

---

## 14. ¿Cuánto cuesta?

Precios al momento de escribir esto, en USD por millón de tokens (verificá los
actuales en la página de precios de Anthropic):

| Modelo | Entrada | Salida | Lectura de caché |
|---|---|---|---|
| Haiku 5.5 (principal) | 0,10 | 0,50 | 0,01 |
| Opus 5.5 (respaldo) | 4 | 20 | 0,20 |

Los precios de Haiku son para requests de hasta 100.000 tokens; por encima,
se cobran 5 veces más. Una charla de Zecond está muy por debajo de ese límite.

Una estimación gruesa de un turno típico: herramientas + prompt de sistema
≈ 3.000 tokens, contexto ≈ 500-2.000, historial creciente, y ≈ 200-500 tokens
de salida (pensamiento + respuesta). Un turno con una herramienta son 2
requests. Con el caché funcionando, un turno con Haiku cuesta **centésimas de
centavo**; el mismo turno con Opus, uno o dos centavos. Para números reales,
activá el contador de tokens en Ajustes: muestra también qué modelo respondió.

¿Por qué Haiku alcanza? Las respuestas son cortas, las herramientas son
simples (y si se equivoca con los datos, la validación lo detecta y corrige en
la siguiente vuelta) y el contexto es chico. Además es más rápido, y en una
charla por voz la espera antes de que empiece a hablar se nota. Si sentís que
las respuestas pierden matiz, probá `ZECOND_EFFORT=medium` antes que cambiar
de modelo.

---

## 15. Probar el loop sin gastar: el mock

[server/scripts/mock-claude.mjs](../server/scripts/mock-claude.mjs) es un
servidor falso que imita `POST /v1/messages` con streaming. En el primer pedido
de cada turno responde con cinco `tool_use` (dos de ellos con errores a
propósito, para ver el manejo de `is_error`) y en el segundo con texto final.
Si el mensaje incluye `[rechazo]` y el modelo es Haiku, simula un rechazo a
mitad de respuesta, para ver el respaldo con Opus. Imprime lo que recibe, así podés ver la forma exacta de cada request (betas,
roles, bloques de pensamiento reenviados).

```powershell
node server/scripts/mock-claude.mjs 4010
```

Y en `.env` (¡con una key falsa, nunca la real!). En tu máquina, sin
`ZECOND_OWNER_EMAILS`, cualquier cuenta usa estas credenciales:

```
ANTHROPIC_API_KEY=sk-ant-falsa-para-mock
ZECOND_ANTHROPIC_BASE_URL=http://localhost:4010
```

Con esto verificamos, por ejemplo, que en la cuarta request el historial ya
tenía la forma `user, system, assistant, user, assistant, user, system,
assistant, user` y que los tres bloques de pensamiento anteriores volvían
intactos.

---

## 16. Ejercicios para afianzar

1. **Agregá una herramienta** `snooze_notification` (posponer un recordatorio).
   Pasos: un servicio en `services/notifications.ts`, un `defineTool` en
   `tools.ts`, sumarla a `TOOLS`. No hace falta tocar el loop.
2. **Mostrá el razonamiento**: cambiá `thinking` a
   `{ type: "adaptive", display: "summarized", ... }` y en `streamOnce` escuchá
   el evento `thinking` del stream. Vas a ver un resumen de lo que piensa.
3. **Medí `effort`**: hacé la misma charla con `low` y con `medium` y compará
   tiempos y tokens en la consola.
4. **Rompé el append-only a propósito**: editá un mensaje viejo en la base y
   mirá el `input_transformations` que aparece en el log.
5. **Compará modelos**: hacé la misma charla con `ZECOND_MODEL=claude-haiku-5-5`
   y con `claude-opus-5-5`, con el contador de tokens activado en Ajustes.
   ¿Notás la diferencia en el trato? ¿Y en la velocidad?
6. **Mirá el respaldo en acción** con el mock: mandá un mensaje que contenga
   `[rechazo]` y seguí en la consola cómo el turno pasa de Haiku a Opus.
