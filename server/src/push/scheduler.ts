/**
 * Scheduler de notificaciones: lo más liviano posible.
 *
 * APAGADO por defecto (config.notifications.enabled). En local lo arranca dev.ts
 * si las activás. En Netlify no hay proceso siempre prendido: habría que llamar a
 * `tick()` desde una función programada (ver docs/04-notificaciones.md).
 *
 * - Un solo setInterval en el mismo proceso de Node (sin cron, sin colas, sin Redis).
 * - Cada 30 s hace UNA consulta indexada: "pendientes cuya hora ya pasó".
 * - El texto ya lo decidió Claude al programarla: acá no se llama al LLM.
 * - Si el servidor estuvo apagado, las muy atrasadas se marcan "expired" en vez
 *   de llegar todas juntas fuera de contexto.
 *
 * Costo: prácticamente cero CPU en reposo. Un servidor de los más chicos alcanza.
 */
import { config } from "../config";
import { dueNotifications, markNotification } from "../services/notifications";
import { sendToUser } from "./webpush";

/** Más tarde que esto, ya no tiene sentido mandarla. */
const MAX_LATENESS_MS = 2 * 60 * 60 * 1000;

let running = false;

export async function tick(): Promise<void> {
  if (running) return; // si el tick anterior sigue trabajando, no se pisan
  running = true;
  try {
    for (const n of await dueNotifications()) {
      if (Date.now() - new Date(n.send_at).getTime() > MAX_LATENESS_MS) {
        await markNotification(n.id, "expired");
        continue;
      }
      try {
        const delivered = await sendToUser(n.user_id, {
          title: n.title,
          body: n.body,
          url: "/",
          tag: `zecond-${n.id}`,
        });
        await markNotification(n.id, delivered > 0 ? "sent" : "no_device");
      } catch (err) {
        console.error(`[scheduler] notificación ${n.id} falló`, err);
        await markNotification(n.id, "failed");
      }
    }
  } finally {
    running = false;
  }
}

export function startScheduler(): void {
  void tick();
  setInterval(() => void tick(), config.notifications.schedulerIntervalMs);
  console.log(`[scheduler] revisando notificaciones cada ${Math.round(config.notifications.schedulerIntervalMs / 1000)} s`);
}
