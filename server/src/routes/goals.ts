/**
 * /api/goals: CRUD de metas para la pantalla "Metas".
 * Usa el mismo servicio que las herramientas de Claude.
 */
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth";
import { type AppEnv, currentUser, idParam, parseBody } from "../http";
import { createGoal, deleteGoal, getTree, updateGoal } from "../services/goals";

export const goalsRoutes = new Hono<AppEnv>();
goalsRoutes.use(requireAuth);

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD");

goalsRoutes.get("/", async (c) => c.json({ goals: await getTree(currentUser(c).id) }));

goalsRoutes.post("/", async (c) => {
  const body = await parseBody(
    c,
    z.object({
      title: z.string().trim().min(1).max(200),
      parent_id: z.number().int().positive().nullable().optional(),
      why: z.string().max(500).optional(),
      description: z.string().max(1000).optional(),
      due_date: dateOnly.nullable().optional(),
    }),
  );
  return c.json({ goal: await createGoal(currentUser(c).id, body) }, 201);
});

goalsRoutes.patch("/:id", async (c) => {
  const body = await parseBody(
    c,
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      parent_id: z.number().int().positive().nullable().optional(),
      why: z.string().max(500).optional(),
      description: z.string().max(1000).optional(),
      status: z.enum(["active", "done", "paused", "dropped"]).optional(),
      progress: z.number().int().min(0).max(100).optional(),
      due_date: dateOnly.nullable().optional(),
    }),
  );
  return c.json({ goal: await updateGoal(currentUser(c).id, idParam(c), body) });
});

goalsRoutes.delete("/:id", async (c) => {
  await deleteGoal(currentUser(c).id, idParam(c));
  return c.json({ ok: true });
});
