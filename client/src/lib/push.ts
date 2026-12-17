/**
 * Notificaciones push del lado del navegador. Ver docs/04-notificaciones.md.
 *
 * Pasos para activar:
 *  1. Registrar el Service Worker (public/sw.js).
 *  2. Pedir permiso de notificaciones (tiene que ser dentro de un toque/click).
 *  3. Suscribirse al servicio push del navegador con nuestra clave pública VAPID.
 *  4. Mandarle la suscripción al servidor para que pueda notificarnos.
 */
import { api } from "./api";

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((err) => console.error("[sw] no se pudo registrar", err));
  });
}

export const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** iPhone/iPad (los iPad modernos se presentan como Mac con pantalla táctil). */
export const isIos = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (/macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** ¿La app está abierta como app instalada (desde la pantalla de inicio)? */
export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  // getRegistration() (y no `ready`): si el registro falló, `ready` no resuelve nunca.
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function enablePush(vapidPublicKey: string): Promise<void> {
  // Primero el permiso, sin awaits antes: Safari exige que sea "dentro del toque".
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("No diste permiso para notificaciones. Podés habilitarlo en la configuración del navegador.");
  }
  let reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    try {
      reg = await navigator.serviceWorker.register("/sw.js");
    } catch {
      throw new Error("Este navegador no permitió instalar el Service Worker, así que no puede recibir notificaciones.");
    }
  }
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true, // prometemos mostrar siempre algo visible
      applicationServerKey: base64UrlToBytes(vapidPublicKey),
    });
  }
  await api("/push/subscribe", { body: sub.toJSON() });
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api("/push/unsubscribe", { body: { endpoint: sub.endpoint } });
  await sub.unsubscribe();
}

/** La clave VAPID viene en base64 "url-safe"; el navegador la quiere en bytes. */
function base64UrlToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
