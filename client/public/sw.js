/**
 * Service Worker de Zecond.
 *
 * Es un script que el navegador mantiene "dormido" en segundo plano, separado de
 * la página. Se despierta solo para eventos: acá, cuando llega un push.
 * No cacheamos nada offline a propósito: la app necesita internet para hablar
 * con Claude, y un caché mal invalidado es una fuente clásica de bugs.
 */

self.addEventListener("install", () => {
  // Activar la versión nueva sin esperar a que se cierren las pestañas viejas.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Llega un push desde el servidor (vía Apple/Google/Mozilla).
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  // Siempre hay que mostrar una notificación visible: los navegadores (y iOS
  // en especial) revocan el permiso a quien recibe pushes "silenciosos".
  event.waitUntil(
    self.registration.showNotification(data.title || "Zecond", {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: data.tag, // misma tag = reemplaza en vez de apilar
      data: { url: data.url || "/" },
    }),
  );
});

// La persona toca la notificación: enfocamos la app si está abierta, o la abrimos.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});
