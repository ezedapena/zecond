/**
 * Check-ins emocionales: "cómo me sentí" respecto de una meta (o en general).
 * Los registra Claude cuando la persona le cuenta cómo le fue.
 */
import { all, nowIso, one } from "../db";
import { getGoal } from "./goals";

export interface Checkin {
  id: number;
  goal_id: number | null;
  goal_title: string | null;
  mood: number;
  emotions: string[];
  summary: string;
  created_at: string;
}

interface CheckinRow extends Omit<Checkin, "emotions"> {
  emotions: string;
}

export async function addCheckin(
  userId: number,
  input: { goal_id?: number | null; mood: number; emotions: string[]; summary: string },
): Promise<number> {
  if (input.goal_id != null) await getGoal(userId, input.goal_id); // la meta tiene que ser suya
  const row = await one<{ id: number }>(
    "INSERT INTO checkins (user_id, goal_id, mood, emotions, summary, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    userId,
    input.goal_id ?? null,
    input.mood,
    JSON.stringify(input.emotions),
    input.summary.trim(),
    nowIso(),
  );
  return row!.id;
}

export async function listCheckins(userId: number, limit = 50): Promise<Checkin[]> {
  const rows = await all<CheckinRow>(
    `SELECT c.id, c.goal_id, g.title AS goal_title, c.mood, c.emotions, c.summary, c.created_at
     FROM checkins c LEFT JOIN goals g ON g.id = c.goal_id AND g.user_id = c.user_id
     WHERE c.user_id = $1 ORDER BY c.created_at DESC LIMIT $2`,
    userId,
    limit,
  );
  return rows.map((row) => ({ ...row, emotions: JSON.parse(row.emotions) as string[] }));
}
