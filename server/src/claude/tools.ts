/**
 * Herramientas ("tools") que Claude puede usar.
 *
 * Una herramienta es una función NUESTRA que Claude puede pedir que ejecutemos.
 * Claude nunca toca la base de datos: nos devuelve un bloque `tool_use` con el
 * nombre y los argumentos, nosotros validamos, ejecutamos y le devolvemos un
 * `tool_result`. Ver docs/02-integracion-claude.md, sección "Tool use".
 *
 * Cada herramienta se define una sola vez con:
 *  - name / description: lo que Claude lee para decidir cuándo usarla. La
 *    descripción dice CUÁNDO llamarla, no solo qué hace.
 *  - schema (zod): de acá sale el JSON Schema que ve Claude y también la
 *    validación de lo que nos manda. Una sola fuente de verdad.
 *  - run: la implementación, que reutiliza los mismos servicios que la API REST.
 *
 * Principio de mínimo privilegio: Claude puede crear, actualizar y descartar
 * metas, pero NO borrarlas. Borrar es irreversible y queda en manos de la persona.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { config } from "../config";
import { HttpError } from "../http";
import { addCheckin } from "../services/checkins";
import { createGoal, getGoal, updateGoal } from "../services/goals";
import { cancelNotification, scheduleNotification } from "../services/notifications";
import { PROFILE_MAX_CHARS, setProfile } from "../services/users";
import { shortDateTime, toLocalIso } from "./time";

export interface ToolContext {
  userId: number;
  timezone: string;
}

/** Lo que devuelve una herramienta: datos para Claude + etiqueta para la interfaz. */
interface ToolOutcome {
  result: unknown;
  label: string;
}

interface ToolDefinition<S extends z.ZodObject> {
  name: string;
  description: string;
  schema: S;
  run(ctx: ToolContext, input: z.infer<S>): Promise<ToolOutcome>;
}

const defineTool = <S extends z.ZodObject>(def: ToolDefinition<S>) => def;

// --- piezas de esquema reutilizables ----------------------------------------
const goalId = z.number().int().positive();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD");
const isoWithOffset = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, "ISO 8601 con offset, ej. 2026-12-18T08:30:00-03:00");
const statusEnum = z.enum(["active", "done", "paused", "dropped"]);

const STATUS_ES = { active: "activa", done: "cumplida", paused: "en pausa", dropped: "descartada" } as const;

// --- las herramientas ---------------------------------------------------------

const createGoalTool = defineTool({
  name: "create_goal",
  description:
    "Crea una meta nueva. Llamala cuando la persona exprese una meta o un propósito nuevo y quiera registrarlo, " +
    "o cuando acepte dividir una meta en submetas (pasá parent_id con el id de la meta padre que figura en el contexto). " +
    "Las metas forman un árbol sin límite de profundidad. No crees metas que la persona no pidió o no aceptó.",
  schema: z.object({
    title: z.string().min(1).max(200).describe("Título corto y concreto, en palabras de la persona"),
    parent_id: goalId.optional().describe("id de la meta padre si es una submeta; omitir para una meta raíz"),
    why: z.string().max(500).optional().describe("El propósito: para qué la persona quiere lograrlo"),
    description: z.string().max(1000).optional().describe("Detalle o criterio medible (opcional)"),
    due_date: dateOnly.optional().describe("Fecha límite YYYY-MM-DD (opcional)"),
  }),
  async run(ctx, input) {
    const goal = await createGoal(ctx.userId, input);
    return { result: { ok: true, goal_id: goal.id, title: goal.title, parent_id: goal.parent_id }, label: `Meta creada: ${goal.title}` };
  },
});

const updateGoalTool = defineTool({
  name: "update_goal",
  description:
    "Actualiza una meta existente: progreso, estado, título, propósito, fecha o la mueve bajo otra meta. " +
    "Llamala cuando la persona cuente que avanzó (actualizá progress 0-100), que la cumplió (status 'done'), " +
    "que la pausa ('paused') o que ya no le interesa ('dropped'). Mandá solo los campos que cambian.",
  schema: z.object({
    goal_id: goalId.describe("id de la meta, tal como figura en el contexto (#id)"),
    title: z.string().min(1).max(200).optional(),
    why: z.string().max(500).optional(),
    description: z.string().max(1000).optional(),
    status: statusEnum.optional().describe("active | done | paused | dropped"),
    progress: z.number().int().min(0).max(100).optional().describe("Porcentaje de avance 0-100 (para metas sin submetas)"),
    due_date: dateOnly.nullable().optional().describe("YYYY-MM-DD, o null para quitar la fecha"),
    parent_id: goalId.nullable().optional().describe("Mover bajo otra meta; null para convertirla en meta raíz"),
  }),
  async run(ctx, { goal_id, ...patch }) {
    const goal = await updateGoal(ctx.userId, goal_id, patch);
    const detail = patch.status ? ` (${STATUS_ES[goal.status]})` : patch.progress !== undefined ? ` (${goal.progress}%)` : "";
    return {
      result: { ok: true, goal_id: goal.id, title: goal.title, status: goal.status, progress: goal.progress },
      label: `Meta actualizada: ${goal.title}${detail}`,
    };
  },
});

const logCheckinTool = defineTool({
  name: "log_checkin",
  description:
    "Registra cómo se sintió la persona. Llamala cada vez que cuente cómo le fue con una meta (o con su día) " +
    "y exprese emociones: es el diario emocional que después permite ver patrones. Una vez por relato, no repitas.",
  schema: z.object({
    goal_id: goalId.optional().describe("Meta relacionada, si la hay"),
    mood: z.number().int().min(1).max(5).describe("Ánimo: 1 muy mal, 2 mal, 3 neutral, 4 bien, 5 muy bien"),
    emotions: z.array(z.string().min(1).max(40)).max(8).describe("Emociones nombradas, en minúscula. Ej: [\"orgullo\", \"cansancio\"]"),
    summary: z.string().min(1).max(600).describe("Resumen breve de lo que contó, fiel a sus palabras"),
  }),
  async run(ctx, input) {
    const id = await addCheckin(ctx.userId, input);
    const goalTitle = input.goal_id ? (await getGoal(ctx.userId, input.goal_id)).title : null;
    return { result: { ok: true, checkin_id: id }, label: goalTitle ? `Registré cómo te sentiste con «${goalTitle}»` : "Registré cómo te sentiste" };
  },
});

const scheduleNotificationTool = defineTool({
  name: "schedule_notification",
  description:
    "Programa una notificación push para el futuro. Llamala cuando un recordatorio ayude a la persona a sostener " +
    "una meta o un propósito, cuando ella lo pida, o para retomar algo que quedó pendiente. Vos decidís el momento " +
    "y el texto según su perfil, sus horarios y lo que hablaron. Pocas y valiosas: no más de 2-3 por día salvo pedido " +
    "explícito, y sin duplicar las pendientes que figuran en el contexto. Contale siempre qué programaste y cuándo.",
  schema: z.object({
    title: z.string().min(1).max(60).describe("Título breve (máx. ~40 caracteres idealmente)"),
    body: z.string().min(1).max(200).describe("Texto personal y accionable, que conecte con el porqué. Sin culpa."),
    send_at: isoWithOffset.describe("Cuándo enviarla: ISO 8601 CON offset, en la zona horaria del contexto. Ej: 2026-12-18T08:30:00-03:00"),
    goal_id: goalId.optional().describe("Meta relacionada, si la hay"),
  }),
  async run(ctx, input) {
    const sendAt = new Date(input.send_at);
    const n = await scheduleNotification(ctx.userId, { title: input.title, body: input.body, sendAt, goalId: input.goal_id });
    return {
      result: { ok: true, notification_id: n.id, send_at_local: toLocalIso(new Date(n.send_at), ctx.timezone) },
      label: `Recordatorio «${n.title}» · ${shortDateTime(new Date(n.send_at), ctx.timezone)}`,
    };
  },
});

const cancelNotificationTool = defineTool({
  name: "cancel_notification",
  description:
    "Cancela una notificación pendiente (por su id del contexto). Llamala si la persona ya no la quiere, " +
    "si quedó obsoleta, o antes de reprogramarla para otro momento.",
  schema: z.object({ notification_id: z.number().int().positive() }),
  async run(ctx, input) {
    await cancelNotification(ctx.userId, input.notification_id);
    return { result: { ok: true }, label: "Recordatorio cancelado" };
  },
});

const updateProfileTool = defineTool({
  name: "update_profile",
  description:
    "Reescribe el perfil de la persona: tu memoria de largo plazo sobre ella (figura en el contexto). Llamala cuando " +
    "aprendas algo duradero y útil para acompañarla: valores, rutinas y horarios, qué la motiva o la frena, patrones " +
    "emocionales, cómo prefiere los recordatorios. Mandá el perfil COMPLETO actualizado (conservá lo que siga vigente), " +
    "conciso, en viñetas. No guardes datos sensibles que no hagan falta.",
  schema: z.object({
    profile: z.string().min(1).max(PROFILE_MAX_CHARS).describe("Perfil completo en texto, viñetas breves"),
  }),
  async run(ctx, input) {
    await setProfile(ctx.userId, input.profile);
    return { result: { ok: true }, label: "Actualicé lo que sé de vos" };
  },
});

// El orden importa para el caché de prompts: siempre el mismo array, en el mismo orden.
// Con las notificaciones apagadas, Claude ni siquiera ve las herramientas de
// recordatorios (así no promete algo que no va a pasar).
const TOOLS: ToolDefinition<z.ZodObject>[] = [
  createGoalTool,
  updateGoalTool,
  logCheckinTool,
  ...(config.notifications.enabled ? [scheduleNotificationTool, cancelNotificationTool] : []),
  updateProfileTool,
] as ToolDefinition<z.ZodObject>[];

/**
 * Definiciones en el formato que espera la API.
 *
 * z.toJSONSchema convierte el esquema zod a JSON Schema. Le sacamos la clave
 * "$schema" porque la API no la necesita.
 *
 * eager_input_streaming: como usamos streaming, le pedimos a la API que nos mande
 * los argumentos a medida que se generan. A cambio, la API ya no los valida:
 * por eso SIEMPRE validamos con zod antes de ejecutar (ver runToolUses).
 */
export const TOOL_DEFINITIONS: Anthropic.Beta.Messages.BetaTool[] = TOOLS.map((tool) => {
  const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(tool.schema) as Record<string, unknown>;
  return {
    name: tool.name,
    description: tool.description,
    input_schema: jsonSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
    eager_input_streaming: true,
  };
});

const BY_NAME = new Map<string, ToolDefinition<z.ZodObject>>(TOOLS.map((t) => [t.name, t]));

export interface ToolAction {
  label: string;
  ok: boolean;
}

/**
 * Ejecuta todos los tool_use de una respuesta y arma los tool_result.
 * Nunca lanza excepciones: cualquier error vuelve a Claude como is_error para
 * que pueda corregirse (ej. pedir otra fecha) o explicarle a la persona.
 */
export async function runToolUses(
  toolUses: Anthropic.Beta.Messages.BetaToolUseBlock[],
  ctx: ToolContext,
  options: { truncated: boolean },
): Promise<{ results: Anthropic.Beta.Messages.BetaToolResultBlockParam[]; actions: ToolAction[] }> {
  const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
  const actions: ToolAction[] = [];

  for (const use of toolUses) {
    const fail = (message: string) => {
      results.push({ type: "tool_result", tool_use_id: use.id, is_error: true, content: message });
    };

    // Si la respuesta se cortó por max_tokens, el input puede estar incompleto
    // aunque "parezca" válido: no ejecutamos nada.
    if (options.truncated) {
      fail("La respuesta se cortó (max_tokens) y los argumentos pueden estar incompletos. Reintentá la herramienta.");
      continue;
    }

    const tool = BY_NAME.get(use.name);
    if (!tool) {
      fail(`Herramienta desconocida: ${use.name}`);
      continue;
    }

    const parsed = tool.schema.safeParse(use.input);
    if (!parsed.success) {
      // Formato recomendado: devolverle a Claude lo que mandó para que lo corrija.
      fail(
        JSON.stringify({
          INVALID_JSON: JSON.stringify(use.input),
          errors: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`),
        }),
      );
      continue;
    }

    try {
      const outcome = await tool.run(ctx, parsed.data);
      results.push({ type: "tool_result", tool_use_id: use.id, content: JSON.stringify(outcome.result) });
      actions.push({ label: outcome.label, ok: true });
    } catch (err) {
      const message = err instanceof HttpError ? err.message : "Error interno al ejecutar la herramienta";
      if (!(err instanceof HttpError)) console.error(`[tools] ${use.name} falló`, err);
      fail(message);
      actions.push({ label: `No pude: ${message}`, ok: false });
    }
  }
  return { results, actions };
}
