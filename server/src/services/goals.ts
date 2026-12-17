/**
 * Metas recursivas.
 *
 * Modelo: "lista de adyacencia". Cada fila tiene un parent_id que apunta a otra
 * meta (o NULL si es una meta raíz). Así una meta puede tener submetas, que a su
 * vez tienen submetas... sin límite de profundidad: lo decide el usuario.
 *
 * - Para mostrar el árbol traemos todas las metas del usuario (es poca data) y
 *   lo armamos en memoria en O(n) con un Map.
 * - Para preguntas sobre un subárbol (ej. "¿esta meta es descendiente de
 *   aquella?") usamos una consulta recursiva de SQL (WITH RECURSIVE).
 *
 * Este servicio lo usan tanto la API REST (pantalla de metas) como las
 * herramientas que llama Claude: una sola fuente de verdad para las reglas.
 */
import { all, nowIso, one, run } from "../db";
import { HttpError } from "../http";

export type GoalStatus = "active" | "done" | "paused" | "dropped";

export interface Goal {
  id: number;
  parent_id: number | null;
  title: string;
  description: string;
  why: string;
  status: GoalStatus;
  progress: number;
  due_date: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface GoalNode extends Goal {
  children: GoalNode[];
  /** Progreso real: si tiene submetas, se calcula a partir de ellas. */
  computed_progress: number;
}

export interface GoalInput {
  title: string;
  parent_id?: number | null;
  description?: string;
  why?: string;
  due_date?: string | null;
}

export interface GoalPatch {
  title?: string;
  parent_id?: number | null;
  description?: string;
  why?: string;
  status?: GoalStatus;
  progress?: number;
  due_date?: string | null;
}

const COLUMNS = "id, parent_id, title, description, why, status, progress, due_date, position, created_at, updated_at";

export async function listGoals(userId: number): Promise<Goal[]> {
  return all<Goal>(`SELECT ${COLUMNS} FROM goals WHERE user_id = $1 ORDER BY position, id`, userId);
}

export async function getGoal(userId: number, goalId: number): Promise<Goal> {
  const goal = await one<Goal>(`SELECT ${COLUMNS} FROM goals WHERE id = $1 AND user_id = $2`, goalId, userId);
  if (!goal) throw new HttpError(404, `No existe la meta #${goalId}`);
  return goal;
}

/** Arma el árbol a partir de la lista plana. */
export function buildTree(goals: Goal[]): GoalNode[] {
  const nodes = new Map<number, GoalNode>();
  for (const g of goals) nodes.set(g.id, { ...g, children: [], computed_progress: g.progress });

  const roots: GoalNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parent_id != null ? nodes.get(node.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  // Recorrido post-orden: primero los hijos, después el padre.
  const compute = (node: GoalNode): number => {
    const childProgress = node.children.map(compute);
    if (node.status === "done") return (node.computed_progress = 100);
    const counted = node.children
      .map((child, i) => ({ child, p: childProgress[i]! }))
      .filter(({ child }) => child.status !== "dropped");
    node.computed_progress = counted.length
      ? Math.round(counted.reduce((sum, { p }) => sum + p, 0) / counted.length)
      : node.progress;
    return node.computed_progress;
  };
  roots.forEach(compute);
  return roots;
}

export async function getTree(userId: number): Promise<GoalNode[]> {
  return buildTree(await listGoals(userId));
}

/**
 * ¿`candidateId` está dentro del subárbol de `rootId`? Consulta recursiva:
 * arranca en la raíz y va bajando por los hijos hasta agotar el árbol.
 */
async function isInSubtree(userId: number, rootId: number, candidateId: number): Promise<boolean> {
  const row = await one<{ found: number }>(
    `WITH RECURSIVE subtree(id) AS (
       SELECT id FROM goals WHERE id = $1 AND user_id = $2
       UNION ALL
       SELECT g.id FROM goals g JOIN subtree s ON g.parent_id = s.id
     )
     SELECT 1 AS found FROM subtree WHERE id = $3 LIMIT 1`,
    rootId,
    userId,
    candidateId,
  );
  return Boolean(row);
}

async function nextPosition(userId: number, parentId: number | null): Promise<number> {
  // IS NOT DISTINCT FROM: como "=", pero también es verdadero cuando ambos son NULL.
  const row = await one<{ max: number | null }>(
    "SELECT MAX(position) AS max FROM goals WHERE user_id = $1 AND parent_id IS NOT DISTINCT FROM $2",
    userId,
    parentId,
  );
  return (row?.max ?? -1) + 1;
}

export async function createGoal(userId: number, input: GoalInput): Promise<Goal> {
  const parentId = input.parent_id ?? null;
  if (parentId != null) await getGoal(userId, parentId); // valida que el padre exista y sea suyo
  const now = nowIso();
  const row = await one<{ id: number }>(
    `INSERT INTO goals (user_id, parent_id, title, description, why, due_date, position, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    userId,
    parentId,
    input.title.trim(),
    input.description?.trim() ?? "",
    input.why?.trim() ?? "",
    input.due_date ?? null,
    await nextPosition(userId, parentId),
    now,
    now,
  );
  return getGoal(userId, row!.id);
}

export async function updateGoal(userId: number, goalId: number, patch: GoalPatch): Promise<Goal> {
  const goal = await getGoal(userId, goalId);

  if (patch.parent_id !== undefined && patch.parent_id !== goal.parent_id) {
    if (patch.parent_id !== null) {
      await getGoal(userId, patch.parent_id);
      // Evitamos ciclos: una meta no puede colgar de sí misma ni de una descendiente.
      if (await isInSubtree(userId, goalId, patch.parent_id)) {
        throw new HttpError(400, "Una meta no puede ser submeta de sí misma ni de sus descendientes");
      }
    }
  }

  const next: Goal = {
    ...goal,
    ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
  };
  if (patch.status === "done" && patch.progress === undefined) next.progress = 100;
  next.progress = Math.max(0, Math.min(100, Math.round(next.progress)));

  await run(
    `UPDATE goals SET parent_id = $1, title = $2, description = $3, why = $4, status = $5, progress = $6, due_date = $7, updated_at = $8
     WHERE id = $9 AND user_id = $10`,
    next.parent_id,
    next.title.trim(),
    next.description.trim(),
    next.why.trim(),
    next.status,
    next.progress,
    next.due_date,
    nowIso(),
    goalId,
    userId,
  );
  return getGoal(userId, goalId);
}

/** Borra la meta y (por ON DELETE CASCADE) todas sus submetas. */
export async function deleteGoal(userId: number, goalId: number): Promise<void> {
  await getGoal(userId, goalId);
  await run("DELETE FROM goals WHERE id = $1 AND user_id = $2", goalId, userId);
}

const STATUS_LABEL: Record<GoalStatus, string> = {
  active: "activa",
  done: "cumplida",
  paused: "en pausa",
  dropped: "descartada",
};

/**
 * Representación en texto del árbol para el contexto que le mandamos a Claude.
 * Ejemplo:
 *   - #3 "Estar más sano" [activa · 40%] — por qué: tener energía para mis hijos
 *     - #4 "Correr 3 veces por semana" [activa · 20%] · vence 2027-01-31
 */
export function treeToText(tree: GoalNode[]): string {
  const lines: string[] = [];
  const walk = (nodes: GoalNode[], depth: number) => {
    for (const n of nodes) {
      if (n.status === "dropped") continue;
      let line = `${"  ".repeat(depth)}- #${n.id} "${n.title}" [${STATUS_LABEL[n.status]} · ${n.computed_progress}%]`;
      if (n.due_date) line += ` · vence ${n.due_date}`;
      if (n.why) line += ` — por qué: ${n.why}`;
      if (n.description) line += ` — nota: ${n.description}`;
      lines.push(line);
      walk(n.children, depth + 1);
    }
  };
  walk(tree, 0);
  return lines.length ? lines.join("\n") : "(todavía no hay metas)";
}
