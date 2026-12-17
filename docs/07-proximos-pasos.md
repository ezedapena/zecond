# 07 · Próximos pasos

Lo que hay hoy es una base completa para uso personal o de pocos usuarios.
Estas son las mejoras naturales, ordenadas más o menos por prioridad.

## 1. Publicarlo

Ya está preparado para Netlify, en el plan gratuito: ver
[08-netlify.md](08-netlify.md) y el checklist de
[06-auth-y-seguridad.md](06-auth-y-seguridad.md).

## 2. Prender los recordatorios

Las notificaciones están apagadas para no gastar créditos. Si las querés de
vuelta, [04-notificaciones.md](04-notificaciones.md) explica cómo prenderlas
con una función programada de Netlify y qué cuesta.

## 3. Conversaciones largas

Hoy cada charla empieza de cero tras 12 horas sin uso, y lo duradero queda en
el perfil y los check-ins. Si querés charlas muy largas sin perder contexto, la
API tiene **compactación del lado del servidor** (beta): cuando la conversación
se acerca al límite, la API resume lo anterior sola. Hay que guardar los
bloques de compactación que devuelve, igual que hoy guardamos los de
pensamiento.

## 4. Revisión semanal automática

Una función muy de "segundo cerebro": que Zecond, por ejemplo cada domingo a la
noche, mire tu semana (check-ins, metas que avanzaron o no) y te mande un
resumen con una pregunta. Dos caminos:

- **Con lo que ya hay**: una función programada de Netlify que, una vez por
  semana, llame a la Messages API con el contexto y un pedido de resumen, y
  programe una notificación con el resultado (requiere prender las
  notificaciones).
- **Con Managed Agents**: Anthropic hospeda el agente y tiene despliegues
  programados. Tiene sentido si el agente crece (más herramientas, ejecución de
  código).

## 5. Backups

Netlify Database es administrada, pero conviene tener tus datos también en
otro lado. Un buen primer paso es la exportación del punto 7 (todo tu contenido
en JSON), que además sirve para mudarte de hosting.

## 6. Funcionar sin conexión

El Service Worker hoy solo maneja push. Podría cachear la app (para que abra
sin internet) y guardar check-ins escritos offline para mandarlos después.

## 7. Cuenta

- Recuperación de contraseña por email.
- Exportar todos tus datos (metas, check-ins, perfil) en JSON.
- Borrar la cuenta (hoy `ON DELETE CASCADE` ya borra todo lo del usuario).

## 8. Tests

Buenos candidatos para empezar:

- `services/goals.ts`: progreso calculado, prevención de ciclos.
- `claude/tools.ts`: `runToolUses` con entradas inválidas, truncadas, herramientas desconocidas.
- `services/ratelimit.ts`: que el contador se reinicie al vencer la ventana.
- La API completa contra el mock de `server/scripts/mock-claude.mjs`: como la
  app Hono atiende `Request`/`Response` estándar, un test puede llamar a
  `app.fetch(new Request(...))` sin levantar un servidor, con PGlite en memoria.

## 9. Ajustar la personalidad

El prompt de sistema ([server/src/claude/prompt.ts](../server/src/claude/prompt.ts))
es el lugar para afinar cómo te habla Zecond: más directo, más cálido, más
desafiante. Después de usarlo unos días, anotá respuestas que no te gustaron y
ajustá el prompt describiendo el comportamiento que querés (mejor que listar
prohibiciones). Si cambiás el prompt, las conversaciones abiertas pierden el
caché una vez y la API descarta sus bloques de pensamiento anteriores (gracias
a `drop_block`, sin errores); vas a ver un aviso `input_transformation` en el
log. Para evitarlo, tocá "Nueva charla" después de cambiarlo.
