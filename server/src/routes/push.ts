/**
 * /api/push: suscripciones de dispositivos y notificación de prueba.
 * Con las notificaciones apagadas (lo normal), todas estas rutas responden 404.
 */
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth";
import { config } from "../config";
import { type AppEnv, HttpError, currentUser, parseBody } from "../http";
import { removeSubscription, saveSubscription, sendToUser, vapidPublicKey } from "../push/webpush";
import { HOUR, enforce } from "../services/ratelimit";

export const pushRoutes = new Hono<AppEnv>();

pushRoutes.use(async (_c, next) => {
  if (!config.notifications.enabled) throw new HttpError(404, "Las notificaciones están desactivadas en este servidor.");
  await next();
});
pushRoutes.use(requireAuth);

pushRoutes.get("/public-key", async (c) => c.json({ publicKey: await vapidPublicKey() }));

pushRoutes.post("/subscribe", async (c) => {
  const user = currentUser(c);
  const sub = await parseBody(
    c,
    z.object({
      endpoint: z.url().max(1000),
      keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(10).max(100) }),
    }),
  );
  await saveSubscription(user.id, sub, c.req.header("user-agent") ?? ""); // valida que sea un servicio push real
  return c.json({ ok: true });
});

pushRoutes.post("/unsubscribe", async (c) => {
  const { endpoint } = await parseBody(c, z.object({ endpoint: z.string().max(1000) }));
  await removeSubscription(currentUser(c).id, endpoint);
  return c.json({ ok: true });
});

pushRoutes.post("/test", async (c) => {
  const user = currentUser(c);
  await enforce(`push-test:${user.id}`, 5, HOUR, "Demasiadas pruebas, esperá un rato.");
  const delivered = await sendToUser(user.id, {
    title: "Zecond",
    body: "Así se van a ver tus recordatorios. 🌱",
    url: "/",
    tag: "zecond-test",
  });
  if (!delivered) throw new HttpError(400, "No hay dispositivos suscriptos (o el servicio push rechazó el envío).");
  return c.json({ ok: true, delivered });
});
