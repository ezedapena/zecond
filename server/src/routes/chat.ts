/**
 * /api/chat: la conversación con Claude.
 *
 * POST /api/chat/message responde con un stream NDJSON ("newline-delimited
 * JSON"): una línea JSON por evento, a medida que ocurren. Ejemplo:
 *
 *   {"type":"start","conversationId":3}
 *   {"type":"iteration"}
 *   {"type":"committed"}
 *   {"type":"action","label":"Registré cómo te sentiste","ok":true}
 *   {"type":"iteration"}
 *   {"type":"text","delta":"¡Qué "}
 *   {"type":"text","delta":"bueno!"}
 *   {"type":"done","usage":{...},"stopReason":"end_turn"}
 *
 * ¿Por qué no Server-Sent Events (EventSource)? EventSource solo hace GET y acá
 * necesitamos POST con un cuerpo. NDJSON se lee igual de fácil con fetch().
 */
import { Hono } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import { requireAuth } from "../auth";
import { claudeClientFor, describeClaudeError } from "../claude/client";
import { type TurnEvent, runTurn } from "../claude/loop";
import { config } from "../config";
import { type AppEnv, HttpError, currentUser, parseBody } from "../http";
import {
  assertConversation,
  createConversation,
  getCurrentConversationId,
  loadUiMessages,
} from "../services/conversations";
import { DAY, MINUTE, enforce } from "../services/ratelimit";
import { updateTimezone } from "../services/users";

export const chatRoutes = new Hono<AppEnv>();
chatRoutes.use(requireAuth);

/** La conversación abierta (si la hay) con sus mensajes para pintar. */
chatRoutes.get("/current", async (c) => {
  const user = currentUser(c);
  const id = await getCurrentConversationId(user.id);
  return c.json({ conversationId: id, messages: id ? await loadUiMessages(id) : [] });
});

/** Empezar una charla nueva (historial limpio). */
chatRoutes.post("/new", async (c) => {
  return c.json({ conversationId: await createConversation(currentUser(c).id), messages: [] }, 201);
});

chatRoutes.post("/message", async (c) => {
  const user = currentUser(c);
  const body = await parseBody(
    c,
    z.object({
      text: z.string().trim().min(1).max(4000),
      conversationId: z.number().int().positive().optional(),
      timezone: z.string().max(64).optional(),
    }),
  );

  let client;
  try {
    client = await claudeClientFor(user);
  } catch (err) {
    throw new HttpError(400, describeClaudeError(err));
  }
  if (!client) throw new HttpError(400, "Para hablar con Zecond, cargá tu API key de Claude en Ajustes.");

  if (body.conversationId) await assertConversation(user.id, body.conversationId);

  // Topes de gasto: cada mensaje puede hacer varias llamadas a Claude.
  await enforce(`chat-min:${user.id}`, config.limits.messagesPerMinute, MINUTE, "Vas muy rápido: esperá un minuto.");
  await enforce(
    `chat-day:${user.id}`,
    config.limits.messagesPerDay,
    DAY,
    `Llegaste al límite de ${config.limits.messagesPerDay} mensajes por día. Mañana seguimos.`,
  );

  // La zona horaria la manda el navegador: si la persona viaja, se actualiza sola.
  if (body.timezone && body.timezone !== user.timezone) user.timezone = await updateTimezone(user.id, body.timezone);
  const conversationId = body.conversationId ?? (await getCurrentConversationId(user.id)) ?? (await createConversation(user.id));

  // A partir de acá respondemos en streaming.
  c.header("Content-Type", "application/x-ndjson; charset=utf-8");
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no"); // que un proxy (si hay) no acumule la respuesta

  return stream(c, async (out) => {
    // Cancelación: si la persona toca "Detener" (o cierra la app), se corta la
    // conexión y cancelamos la request a Claude: deja de generar (y de cobrar).
    // También cortamos por tiempo, antes del límite de 60 s de Netlify.
    const controller = new AbortController();
    const stop = () => controller.abort("stopped");
    out.onAbort(stop);
    c.req.raw.signal.addEventListener("abort", stop);
    const timer = setTimeout(() => controller.abort("timeout"), config.claude.turnTimeoutMs);

    // Escribimos en orden, sin esperar cada línea (emit es sincrónico en el loop).
    let pending = Promise.resolve();
    const emit = (event: TurnEvent) => {
      if (out.aborted || out.closed) return;
      pending = pending.then(() => out.write(JSON.stringify(event) + "\n")).then(
        () => undefined,
        () => undefined,
      );
    };

    emit({ type: "start", conversationId });
    try {
      await runTurn({ client, user, conversationId, userText: body.text, emit, signal: controller.signal });
    } catch (err) {
      if (controller.signal.reason === "timeout") {
        emit({
          type: "error",
          message: "La respuesta tardó demasiado y la corté. Lo que Claude ya alcanzó a hacer quedó guardado: probá de nuevo.",
        });
      } else if (controller.signal.aborted) {
        console.log("[chat] turno detenido por la persona");
      } else {
        console.error("[chat] error en el turno:", err);
        emit({ type: "error", message: describeClaudeError(err) });
      }
    } finally {
      clearTimeout(timer);
      await pending; // que salgan todas las líneas antes de cerrar
    }
  });
});
