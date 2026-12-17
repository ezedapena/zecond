/**
 * Notificaciones programadas (función APAGADA por defecto: ver config.notifications).
 *
 * Claude decide QUÉ, CUÁNDO y CON QUÉ TEXTO durante la charla y las guarda acá.
 * Después, el scheduler (push/scheduler.ts) solo tiene que enviar las que
 * vencieron: no hay que volver a llamar al LLM en el momento del envío.
 */
import { all, nowIso, one, run } from "../db";
import { HttpError } from "../http";
import { getGoal } from "./goals";

export type NotificationStatus = "pending" | "sent" | "no_device" | "expired" | "cancelled" | "failed";

export interface ScheduledNotification {
  id: number;
  user_id: number;
  goal_id: number | null;
  title: string;
  body: string;
  send_at: string;
  status: NotificationStatus;
  created_by: "claude" | "user";
  sent_at: string | null;
  created_at: string;
}

/** Límite anti-spam: cuántas pendientes puede tener un usuario a la vez. */
export const MAX_PENDING = 30;
const MAX_DAYS_AHEAD = 366;

export async function scheduleNotification(
  userId: number,
  input: { title: string; body: string; sendAt: Date; goalId?: number | null; createdBy?: "claude" | "user" },
): Promise<ScheduledNotification> {
  const now = Date.now();
  const at = input.sendAt.getTime();
  if (Number.isNaN(at)) throw new HttpError(400, "Fecha de envío inválida");
  if (at < now - 60_000) throw new HttpError(400, "La fecha de envío ya pasó");
  if (at > now + MAX_DAYS_AHEAD * 86_400_000) throw new HttpError(400, "Máximo un año hacia adelante");
  if (input.goalId != null) await getGoal(userId, input.goalId);

  const pending = (await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND status = 'pending'",
    userId,
  ))!.n;
  if (pending >= MAX_PENDING) {
    throw new HttpError(400, `Ya hay ${pending} notificaciones pendientes; cancelá alguna antes de crear otra`);
  }

  return (await one<ScheduledNotification>(
    `INSERT INTO notifications (user_id, goal_id, title, body, send_at, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    userId,
    input.goalId ?? null,
    input.title.trim(),
    input.body.trim(),
    new Date(at).toISOString(),
    input.createdBy ?? "claude",
    nowIso(),
  ))!;
}

export async function cancelNotification(userId: number, id: number): Promise<void> {
  const { changes } = await run(
    "UPDATE notifications SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'pending'",
    id,
    userId,
  );
  if (!changes) throw new HttpError(404, `No hay una notificación pendiente #${id}`);
}

export async function listPending(userId: number): Promise<ScheduledNotification[]> {
  return all<ScheduledNotification>(
    "SELECT * FROM notifications WHERE user_id = $1 AND status = 'pending' ORDER BY send_at",
    userId,
  );
}

export async function listRecent(userId: number, limit = 30): Promise<ScheduledNotification[]> {
  return all<ScheduledNotification>(
    "SELECT * FROM notifications WHERE user_id = $1 AND status <> 'pending' ORDER BY send_at DESC LIMIT $2",
    userId,
    limit,
  );
}

/** Para el scheduler: pendientes cuya hora ya llegó (usa el índice notifications_due). */
export async function dueNotifications(limit = 100): Promise<ScheduledNotification[]> {
  return all<ScheduledNotification>(
    "SELECT * FROM notifications WHERE status = 'pending' AND send_at <= $1 ORDER BY send_at LIMIT $2",
    nowIso(),
    limit,
  );
}

export async function markNotification(id: number, status: NotificationStatus): Promise<void> {
  await run("UPDATE notifications SET status = $1, sent_at = $2 WHERE id = $3", status, nowIso(), id);
}
