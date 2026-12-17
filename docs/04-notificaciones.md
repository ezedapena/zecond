# 04 · Notificaciones

> **Estado: apagadas.** En el plan gratuito de Netlify no hay un proceso
> prendido todo el tiempo que revise los recordatorios, y revisarlos seguido
> despertaría la base de datos una y otra vez, que es lo que consume créditos.
> El código está completo: se prende con una variable (ver
> [Cómo prenderlas](#cómo-prenderlas) al final).
>
> Mientras están apagadas: Claude no recibe las herramientas de recordatorios
> y su prompt le dice que no puede mandar notificaciones; Ajustes no muestra la
> tarjeta de notificaciones; el Diario no muestra recordatorios; y las rutas
> `/api/push/*` responden 404.

El pedido era: notificaciones sencillas, que no exijan hardware, y que las
decida el LLM mientras charlan. La solución tiene tres partes:

1. **Claude decide** qué, cuándo y con qué texto, con la herramienta
   `schedule_notification`. Eso solo guarda una fila en la base.
2. **Un scheduler mínimo** busca las que vencieron: en tu máquina cada 30
   segundos; en Netlify, con una función programada (por ejemplo, cada hora).
3. **Web Push** las entrega al dispositivo aunque la app esté cerrada. La
   entrega final la hacen los servicios de Apple, Google o Mozilla, no tu servidor.

## 1. Claude decide

La herramienta pide `title`, `body` y `send_at` como fecha ISO **con zona
horaria** (por ejemplo `2026-12-18T08:30:00-03:00`). Claude sabe la hora local
de la persona porque viene en el contexto de cada turno, junto con su perfil
(sus horarios, cómo prefiere que le recuerden) y los recordatorios ya
pendientes (para no duplicarlos).

El servidor valida antes de guardar
([services/notifications.ts](../server/src/services/notifications.ts)):
no en el pasado, no a más de un año, y como máximo 30 pendientes por persona.
La descripción de la herramienta y el prompt de sistema le piden a Claude pocas
y valiosas (2 o 3 por día como mucho, salvo pedido explícito), sin culpa, y que
siempre te cuente qué programó.

## 2. El scheduler: lo más barato posible

[push/scheduler.ts](../server/src/push/scheduler.ts) tiene una función,
`tick()`, que busca los recordatorios vencidos y los manda. En tu máquina la
llama un `setInterval` (lo arranca [dev.ts](../server/src/dev.ts) solo si las
notificaciones están prendidas). En Netlify la llamaría una función programada
(ver al final). La consulta:

```sql
SELECT ... FROM notifications
WHERE status = 'pending' AND send_at <= :ahora
ORDER BY send_at LIMIT 100
```

Con el índice `notifications_due (status, send_at)`, esa consulta lee solo las
filas vencidas: cuesta lo mismo con 10 recordatorios que con un millón. No hay
cron, no hay colas, no hay un proceso extra. El intervalo se configura con
`SCHEDULER_INTERVAL_MS` (30 s por defecto).

Estados posibles de un recordatorio:

| Estado | Significa |
|---|---|
| `pending` | Esperando su hora |
| `sent` | Entregado a al menos un servicio push |
| `no_device` | Llegó la hora y no se pudo entregar a ningún dispositivo (no activó notificaciones, o todas sus suscripciones fallaron) |
| `expired` | El servidor estuvo apagado y ya pasaron más de 2 horas: no tiene sentido mandar "¡Arrancá el día!" a la tarde |
| `cancelled` | Lo canceló la persona (Diario) o Claude |
| `failed` | Error inesperado al intentar enviarla (queda en el log del servidor) |

Si el servidor estaba apagado cuando vencía un recordatorio, al arrancar lo
manda igual, siempre que no tenga más de 2 horas de atraso.

## 3. Web Push, paso a paso

Web Push es un estándar del navegador. Las piezas:

**Claves VAPID.** Un par de claves (pública y privada) que identifica a *tu*
servidor ante los servicios push. Si no las definís en `.env`, Zecond las genera
la primera vez y las guarda en la tabla `app_kv`
([push/webpush.ts](../server/src/push/webpush.ts)). No las cambies después: las
suscripciones existentes dejarían de funcionar.

**Suscripción** (cuando tocás "Activar en este dispositivo"):

```
navegador                         servidor Zecond
   │  GET /api/push/public-key ──────►│
   │◄──────────── clave pública VAPID │
   │
   │  Notification.requestPermission()      (el sistema pregunta)
   │  registration.pushManager.subscribe({ applicationServerKey })
   │     → el navegador habla con su servicio push y obtiene un "endpoint"
   │
   │  POST /api/push/subscribe {endpoint, keys} ─►│  guarda en push_subscriptions
```

El *endpoint* es una URL única del servicio push del navegador (de Apple en
Safari, de Google en Chrome, de Mozilla en Firefox).

**Envío.** El scheduler llama a `webpush.sendNotification(suscripción, payload)`.
La librería cifra el contenido para ese dispositivo y lo firma con la clave
privada VAPID. Con `TTL` de 6 horas: si el teléfono está apagado, el servicio
push lo guarda hasta 6 horas. Si el servicio responde 404 o 410, esa
suscripción murió (desinstalaron la app, revocaron el permiso) y se borra.

**Recepción.** En el dispositivo se despierta el **Service Worker**
([client/public/sw.js](../client/public/sw.js)), un script que el navegador
mantiene dormido aparte de la página. Solo maneja dos eventos: `push` (mostrar
la notificación) y `notificationclick` (abrir o enfocar Zecond). No cachea
nada: es lo mínimo indispensable.

## iPhone y iPad: requisitos

En iOS/iPadOS (16.4 o posterior), Safari **solo** permite notificaciones web
si la app está **instalada en la pantalla de inicio**:

1. Abrí Zecond en Safari.
2. Botón Compartir → **Agregar a inicio**.
3. Abrí Zecond desde el ícono nuevo.
4. Ajustes → Notificaciones → **Activar en este dispositivo**.

La pantalla de Ajustes detecta si estás en iOS sin instalar y muestra estas
instrucciones. Además, el pedido de permiso tiene que salir de un toque de la
persona (por eso es un botón y no algo automático).

## Probar en el teléfono durante el desarrollo

Las notificaciones push (y el micrófono) exigen **HTTPS**. `localhost` es la
excepción, pero tu teléfono no puede abrir el `localhost` de tu computadora.
Opciones:

- Un **túnel HTTPS** hacia tu máquina (por ejemplo Cloudflare Tunnel o ngrok)
  que apunte al puerto 3001 después de `npm run build && npm start`.
- Publicarlo en Netlify, que ya da HTTPS (ver [08-netlify.md](08-netlify.md)).

## Probar sin esperar

- **Ajustes → Notificaciones → Probar** (aparece cuando ya activaste el
  dispositivo) manda una notificación inmediata a todos tus dispositivos.
- Pedile a Zecond: *"recordame en dos minutos que tome agua"*.

Si el navegador bloqueó las notificaciones para el sitio, Ajustes te lo dice;
se habilitan desde el candado de la barra de direcciones.

## Cómo prenderlas

**En tu máquina** alcanza con agregar al `.env`:

```
ZECOND_NOTIFICATIONS=true
VAPID_SUBJECT=mailto:tu-email@ejemplo.com
```

Al arrancar, `npm run dev` muestra `Notificaciones: activadas` y el scheduler
revisa cada 30 segundos (`SCHEDULER_INTERVAL_MS`). Las claves VAPID se generan
solas la primera vez y quedan en la base.

**En Netlify** hacen falta dos cosas:

1. Las mismas variables en el panel del sitio. Conviene fijar también
   `VAPID_PUBLIC_KEY` y `VAPID_PRIVATE_KEY` (generalas con
   `npx web-push generate-vapid-keys`), así no dependen de lo que haya en la base.
2. Una **función programada** que llame a `tick()`. Por ejemplo,
   `netlify/functions/recordatorios.mts`:

```ts
import type { Config } from "@netlify/functions";
import { config as zecond } from "../../server/src/config";
import { tick } from "../../server/src/push/scheduler";

export default async () => {
  if (zecond.notifications.enabled) await tick();
};

// Cada hora, en punto (formato cron).
export const config: Config = { schedule: "0 * * * *" };
```

**El costo a tener en cuenta:** cada ejecución despierta la base, que queda
despierta al menos 5 minutos y consume créditos mientras tanto. Cada hora es un
punto de equilibrio razonable, pero un recordatorio puede llegar hasta una hora
tarde (y Claude debería saberlo: ajustá el prompt). Revisar cada pocos minutos
mantendría la base despierta casi todo el mes y podría agotar los 300 créditos
gratuitos. Si los agotás, Netlify pausa el sitio y no cobra. La primera semana,
mirá el consumo en el panel (Usage).
