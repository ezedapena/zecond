/**
 * Conversaciones con Claude.
 *
 * La API de Claude NO guarda estado: en cada request hay que mandarle la
 * conversación completa. Por eso guardamos cada mensaje exactamente en el
 * formato de la API (columna `content`, JSON) y lo reenviamos byte por byte.
 *
 * Regla de oro: el historial es "append-only" (solo se agrega al final, nunca se
 * edita ni se borra un mensaje del medio). Ver docs/02-integracion-claude.md,
 * sección "Historial append-only": de eso dependen el caché de prompts y la
 * validez de los bloques de pensamiento de Claude.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { type Param, all, nowIso, one, run } from "../db";
import { HttpError } from "../http";

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;

export type MessageKind = "user_text" | "context" | "assistant" | "tool_results";

export interface StoredMessage {
  kind: MessageKind;
  param: MessageParam;
  /** Datos extra solo para la interfaz (ej. etiquetas de herramientas usadas). */
  ui?: unknown;
}

/** Mensaje simplificado para pintar el chat en la app. */
export interface UiMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  actions: { label: string; ok: boolean }[];
  created_at: string;
}

/** Una conversación "sigue abierta" si tuvo actividad en las últimas horas. */
const CONVERSATION_IDLE_HOURS = 12;

export async function createConversation(userId: number): Promise<number> {
  const now = nowIso();
  const row = await one<{ id: number }>(
    "INSERT INTO conversations (user_id, created_at, updated_at) VALUES ($1, $2, $3) RETURNING id",
    userId,
    now,
    now,
  );
  return row!.id;
}

export async function getCurrentConversationId(userId: number): Promise<number | null> {
  const since = new Date(Date.now() - CONVERSATION_IDLE_HOURS * 3_600_000).toISOString();
  const row = await one<{ id: number }>(
    "SELECT id FROM conversations WHERE user_id = $1 AND updated_at >= $2 ORDER BY updated_at DESC LIMIT 1",
    userId,
    since,
  );
  return row?.id ?? null;
}

export async function assertConversation(userId: number, conversationId: number): Promise<void> {
  const row = await one<{ id: number }>("SELECT id FROM conversations WHERE id = $1 AND user_id = $2", conversationId, userId);
  if (!row) throw new HttpError(404, "Conversación inexistente");
}

/** Modelo fijado para la charla (si hubo que escalar a otro modelo), o null. */
export async function getPinnedModel(conversationId: number): Promise<string | null> {
  const row = await one<{ pinned_model: string | null }>("SELECT pinned_model FROM conversations WHERE id = $1", conversationId);
  return row?.pinned_model ?? null;
}

export async function pinModel(conversationId: number, model: string): Promise<void> {
  await run("UPDATE conversations SET pinned_model = $1 WHERE id = $2", model, conversationId);
}

/** Historial en formato API, listo para mandar a Claude. */
export async function loadApiMessages(conversationId: number): Promise<MessageParam[]> {
  const rows = await all<{ content: string }>("SELECT content FROM messages WHERE conversation_id = $1 ORDER BY id", conversationId);
  return rows.map((row) => JSON.parse(row.content) as MessageParam);
}

/**
 * Agrega mensajes al final: o se guardan todos o ninguno.
 *
 * En vez de una transacción (BEGIN ... COMMIT) usamos UNA sola sentencia: un
 * INSERT de varias filas dentro de un WITH, más el UPDATE de la conversación.
 * Postgres ejecuta una sentencia entera o nada, y así funciona también con el
 * driver HTTP de Netlify, que no mantiene conexiones abiertas.
 */
export async function appendMessages(conversationId: number, messages: StoredMessage[]): Promise<void> {
  if (!messages.length) return;
  const params: Param[] = [conversationId, nowIso()];
  const rows = messages.map((m) => {
    const n = params.length;
    params.push(m.kind, m.param.role, JSON.stringify(m.param), m.ui === undefined ? null : JSON.stringify(m.ui));
    return `($1, $${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $2)`;
  });
  await run(
    `WITH inserted AS (
       INSERT INTO messages (conversation_id, kind, role, content, ui, created_at)
       VALUES ${rows.join(", ")}
       RETURNING id
     )
     UPDATE conversations SET updated_at = $2 WHERE id = $1`,
    ...params,
  );
}

/** Convierte el historial técnico en burbujas de chat para la interfaz. */
export async function loadUiMessages(conversationId: number): Promise<UiMessage[]> {
  const rows = await all<{ id: number; kind: MessageKind; content: string; ui: string | null; created_at: string }>(
    "SELECT id, kind, content, ui, created_at FROM messages WHERE conversation_id = $1 AND kind <> 'context' ORDER BY id",
    conversationId,
  );
  const out: UiMessage[] = [];
  let lastAssistant: UiMessage | null = null;

  for (const row of rows) {
    const param = JSON.parse(row.content) as MessageParam;
    if (row.kind === "user_text") {
      out.push({ id: row.id, role: "user", text: typeof param.content === "string" ? param.content : "", actions: [], created_at: row.created_at });
      lastAssistant = null;
    } else if (row.kind === "assistant") {
      // Solo mostramos los bloques de texto (no los de pensamiento ni tool_use).
      let text = "";
      if (Array.isArray(param.content)) {
        for (const block of param.content) if (block.type === "text") text += block.text;
      }
      // Una respuesta con herramientas son varios mensajes "assistant" seguidos:
      // los unimos en una sola burbuja.
      if (lastAssistant) {
        lastAssistant.text = [lastAssistant.text, text].filter(Boolean).join("\n\n");
      } else {
        lastAssistant = { id: row.id, role: "assistant", text, actions: [], created_at: row.created_at };
        out.push(lastAssistant);
      }
    } else if (row.kind === "tool_results" && row.ui && lastAssistant) {
      lastAssistant.actions.push(...(JSON.parse(row.ui) as UiMessage["actions"]));
    }
  }
  return out;
}
