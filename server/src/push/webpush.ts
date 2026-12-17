/**
 * Web Push: notificaciones que llegan aunque la app esté cerrada.
 * (Apagadas por defecto: ver config.notifications y docs/04-notificaciones.md.)
 *
 * Cómo funciona:
 *  1. El navegador se "suscribe" usando nuestra clave pública VAPID y nos da un
 *     `endpoint` (una URL del servicio push del fabricante: Apple, Google, Mozilla,
 *     Microsoft) más dos claves para cifrar el mensaje.
 *  2. Para notificar, le hacemos un POST cifrado a ese endpoint (la librería
 *     `web-push` hace el cifrado y la firma VAPID).
 *  3. El servicio push lo entrega al dispositivo y el Service Worker de la app
 *     muestra la notificación.
 */
// web-push 4 es un módulo ES con exports con nombre (sin export default).
import * as webpush from "web-push";
import { config } from "../config";
import { all, nowIso, one, run } from "../db";
import { HttpError } from "../http";

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/**
 * Claves VAPID: identifican a nuestro servidor ante los servicios push.
 * Si no vienen por entorno, las generamos una vez y las guardamos en la base
 * (cambiarlas invalida todas las suscripciones existentes). Se cargan recién
 * cuando hacen falta: con las notificaciones apagadas, nunca.
 */
let vapid: Promise<VapidKeys> | undefined;
function loadVapid(): Promise<VapidKeys> {
  vapid ??= (async () => {
    const { publicKey, privateKey, subject } = config.notifications;
    let keys: VapidKeys;
    if (publicKey && privateKey) {
      keys = { publicKey, privateKey };
    } else {
      const stored = await one<{ value: string }>("SELECT value FROM app_kv WHERE key = 'vapid'");
      if (stored) {
        keys = JSON.parse(stored.value) as VapidKeys;
      } else {
        keys = webpush.generateVAPIDKeys();
        // ON CONFLICT: si dos funciones las generan a la vez, gana la primera.
        await run("INSERT INTO app_kv (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING", JSON.stringify(keys));
        keys = JSON.parse((await one<{ value: string }>("SELECT value FROM app_kv WHERE key = 'vapid'"))!.value) as VapidKeys;
        console.log("[push] Generé claves VAPID nuevas (guardadas en la base).");
      }
    }
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    return keys;
  })();
  return vapid;
}

export async function vapidPublicKey(): Promise<string> {
  return (await loadVapid()).publicKey;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Servicios push conocidos. Solo aceptamos endpoints de estos dominios y por
 * HTTPS: si aceptáramos cualquier URL, alguien podría hacer que nuestro servidor
 * mande pedidos a direcciones internas o a terceros (ataque SSRF).
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Android
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^web\.push\.apple\.com$/, // Safari (Mac, iPhone)
  /(^|\.)push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge (Windows)
];

export function assertPushEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new HttpError(400, "endpoint inválido");
  }
  const okHost = PUSH_HOSTS.some((re) => re.test(url.hostname));
  if (url.protocol !== "https:" || url.port !== "" || !okHost) {
    throw new HttpError(400, "endpoint: no es de un servicio push conocido");
  }
}

export async function saveSubscription(userId: number, sub: PushSubscriptionInput, userAgent: string): Promise<void> {
  assertPushEndpoint(sub.endpoint);
  // UPSERT: si el mismo navegador se vuelve a suscribir, actualizamos la fila.
  await run(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    userId,
    sub.endpoint,
    sub.keys.p256dh,
    sub.keys.auth,
    userAgent.slice(0, 300),
    nowIso(),
  );
}

export async function removeSubscription(userId: number, endpoint: string): Promise<void> {
  await run("DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2", userId, endpoint);
}

export async function countSubscriptions(userId: number): Promise<number> {
  return (await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM push_subscriptions WHERE user_id = $1", userId))!.n;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

/**
 * Envía a todos los dispositivos del usuario. Devuelve cuántos la recibieron.
 * Si un servicio push responde 404/410, esa suscripción murió (el usuario
 * desinstaló la app o revocó el permiso) y la borramos.
 */
export async function sendToUser(userId: number, payload: PushPayload): Promise<number> {
  await loadVapid();
  const subs = await all<{ id: number; endpoint: string; p256dh: string; auth: string }>(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1",
    userId,
  );
  let delivered = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        assertPushEndpoint(s.endpoint); // por si quedó alguna de antes de este control
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          { TTL: 60 * 60 * 6, urgency: "normal" }, // si el dispositivo está apagado, se guarda hasta 6 h
        );
        delivered++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410 || err instanceof HttpError) {
          await run("DELETE FROM push_subscriptions WHERE id = $1", s.id);
        } else {
          console.error(`[push] fallo enviando a la suscripción ${s.id}:`, status ?? err);
        }
      }
    }),
  );
  return delivered;
}
