/**
 * /api/journal: el "Diario": check-ins emocionales y (si están activadas) recordatorios.
 */
import { Hono } from "hono";
import { requireAuth } from "../auth";
import { config } from "../config";
import { type AppEnv, HttpError, currentUser, idParam } from "../http";
import { listCheckins } from "../services/checkins";
import { cancelNotification, listPending, listRecent } from "../services/notifications";

export const journalRoutes = new Hono<AppEnv>();
journalRoutes.use(requireAuth);

journalRoutes.get("/", async (c) => {
  const user = currentUser(c);
  const notifications = config.notifications.enabled;
  return c.json({
    checkins: await listCheckins(user.id, 50),
    notificationsEnabled: notifications,
    pending: notifications ? await listPending(user.id) : [],
    recent: notifications ? await listRecent(user.id, 20) : [],
  });
});

journalRoutes.delete("/notifications/:id", async (c) => {
  if (!config.notifications.enabled) throw new HttpError(404, "Las notificaciones están desactivadas en este servidor.");
  await cancelNotification(currentUser(c).id, idParam(c));
  return c.json({ ok: true });
});
