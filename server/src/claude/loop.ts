/**
 * EL CORAZÓN DE ZECOND: un "turno" de conversación con Claude.
 *
 * Un turno empieza cuando la persona dice algo y termina cuando Claude responde
 * con texto final. En el medio, Claude puede pedir herramientas varias veces:
 *
 *   persona: "hoy corrí 5k y me sentí bárbaro"
 *     -> request 1: Claude responde tool_use(log_checkin) + tool_use(update_goal)
 *        nosotros ejecutamos y devolvemos los tool_result
 *     -> request 2: Claude responde texto: "¡Qué bueno! ..."  (stop_reason: end_turn)
 *
 * A eso se le llama "loop agéntico". Lo escribimos a mano (en vez de usar el
 * Tool Runner del SDK) para poder: mostrar en vivo cada acción en la interfaz,
 * guardar cada mensaje en la base y controlar los errores paso a paso.
 *
 * Detalles importantes (explicados en docs/02-integracion-claude.md):
 *  - Streaming: el texto llega token a token y lo reenviamos a la app (NDJSON).
 *  - Historial append-only: nunca editamos mensajes viejos.
 *  - El contexto fresco va como mensaje role:"system" al final, no en `system`.
 *  - Caché de prompts automático con `cache_control` de nivel superior.
 *  - Si el modelo principal (Haiku) rechaza un mensaje, el turno se reintenta con
 *    el modelo de respaldo (Opus) y la charla queda fijada en él.
 */
import Anthropic from "@anthropic-ai/sdk";
import { config, supportsServerFallback } from "../config";
import type { User } from "../services/users";
import {
  type StoredMessage,
  appendMessages,
  getPinnedModel,
  loadApiMessages,
  pinModel,
} from "../services/conversations";
import { SYSTEM_PROMPT, buildContextMessage } from "./prompt";
import { TOOL_DEFINITIONS, runToolUses } from "./tools";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
/** Parámetros de client.beta.messages.stream() (los derivamos del propio SDK). */
type StreamParams = Parameters<Anthropic["beta"]["messages"]["stream"]>[0];

/** Eventos que el servidor le va mandando a la app mientras dura el turno. */
export type TurnEvent =
  | { type: "start"; conversationId: number }
  | { type: "iteration" } // empieza una nueva request a Claude dentro del turno
  | { type: "text"; delta: string } // pedacito de texto de la respuesta
  | { type: "retry" } // se cortó el stream; descartá el texto de esta iteración
  // Claude ya respondió algo: aunque la persona detenga el turno, se va a guardar.
  | { type: "committed" }
  | { type: "action"; label: string; ok: boolean } // Claude usó una herramienta
  | { type: "notice"; message: string }
  | { type: "done"; usage: Usage; stopReason: string | null }
  | { type: "error"; message: string };

export interface Usage {
  /** Modelo que dio la respuesta final del turno. */
  model: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** Tope de requests por turno, para que un error no genere un loop infinito (y caro). */
const MAX_ITERATIONS = 8;

/**
 * Betas que usamos:
 *  - thinking-binding-controls: nos deja elegir qué hacer si un bloque de
 *    pensamiento viejo no coincide con el historial (lo descartamos en vez de fallar).
 *  - server-side-fallback: si el modelo rechaza la request por sus clasificadores
 *    de seguridad (stop_reason "refusal"), la API reintenta sola en otro modelo.
 *    Solo para los modelos que lo soportan (Opus 5.5 sí, Haiku 5.5 no).
 */
const BINDING_BETA: Anthropic.Beta.AnthropicBeta = "thinking-binding-controls-2026-08-01";
const FALLBACK_BETA: Anthropic.Beta.AnthropicBeta = "server-side-fallback-2026-07-01";

/** Arma la request para un modelo dado. Todo lo demás es igual para cualquier modelo. */
function buildParams(model: string, messages: MessageParam[]): StreamParams {
  const serverFallback = config.claude.serverFallback && supportsServerFallback(model);
  return {
    model,
    max_tokens: config.claude.maxTokens,
    betas: serverFallback ? [FALLBACK_BETA, BINDING_BETA] : [BINDING_BETA],
    // Si los clasificadores de seguridad rechazan la request, la API la
    // reintenta en el modelo que Anthropic recomienda para ese caso.
    ...(serverFallback ? { fallbacks: "default" as const } : {}),
    // Pensamiento adaptativo: el modelo decide cuánto pensar. block_binding: si
    // algún bloque de pensamiento viejo no coincide con el historial (o lo
    // escribió otro modelo), que lo descarte en vez de fallar.
    thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
    // Cuánto piensa: `low` = respuestas más rápidas, ideal para voz.
    output_config: { effort: config.claude.effort },
    // Caché automático: la API guarda el prefijo (tools + system + historial)
    // y en la próxima request lo lee a una fracción del precio.
    cache_control: { type: "ephemeral" },
    system: SYSTEM_PROMPT,
    tools: TOOL_DEFINITIONS,
    messages,
  };
}

/** ¿Hay un modelo de respaldo distinto al que acaba de rechazar? */
function canEscalate(model: string): boolean {
  const target = config.claude.escalationModel;
  return Boolean(target) && target !== model;
}

export async function runTurn(opts: {
  client: Anthropic;
  user: User;
  conversationId: number;
  userText: string;
  emit: (event: TurnEvent) => void;
  signal: AbortSignal;
}): Promise<void> {
  const { client, user, conversationId, userText, emit, signal } = opts;

  // 1. Historial guardado (formato API, tal cual lo devolvió Claude).
  const history = await loadApiMessages(conversationId);

  // 2. Mensajes nuevos de este turno. Se guardan al final, todos juntos.
  //    El contexto va DESPUÉS del mensaje de la persona, como role:"system".
  const pending: StoredMessage[] = [
    { kind: "user_text", param: { role: "user", content: userText } },
    { kind: "context", param: { role: "system", content: await buildContextMessage(user) } },
  ];

  // Modelo de esta charla: el principal, salvo que antes haya habido que escalar.
  let model = (await getPinnedModel(conversationId)) ?? config.claude.model;

  const usage: Usage = {
    model,
    requests: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };
  let stopReason: string | null = null;
  let gotAssistantReply = false;

  try {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      emit({ type: "iteration" });

      // 3. Una request a Claude con TODO: historial + mensajes nuevos del turno.
      const messages = [...history, ...pending.map((m) => m.param)];
      let message = await streamOnce(client, buildParams(model, messages), emit, signal);
      addUsage(usage, message);

      // 3b. Respaldo propio: si el modelo rechazó (y no tiene fallback del lado
      //     del servidor que lo resuelva), repetimos la MISMA request con el modelo
      //     de respaldo. La respuesta rechazada se descarta: no se guarda.
      if (message.stop_reason === "refusal" && canEscalate(model)) {
        const refused = model;
        model = config.claude.escalationModel;
        console.warn(
          `[claude] ${refused} rechazó (categoría: ${message.stop_details?.category ?? "sin categoría"}); ` +
            `reintento con ${model} y fijo la charla en ese modelo`,
        );
        emit({ type: "retry" }); // la app descarta el texto parcial, si llegó a haber
        message = await streamOnce(client, buildParams(model, messages), emit, signal);
        addUsage(usage, message);
        // Fijamos la charla: si el tema fue delicado, el modelo principal
        // probablemente volvería a rechazar en los próximos turnos.
        await pinModel(conversationId, model);
      }
      usage.model = message.model;
      stopReason = message.stop_reason;
      logTransformations(message);

      // 4. Rechazo definitivo: ni el modelo principal ni el de respaldo quisieron
      //    responder. La respuesta (vacía o parcial) NO se guarda en el historial.
      if (message.stop_reason === "refusal") {
        emit({ type: "retry" }); // descartar el texto parcial que haya llegado
        emit({ type: "notice", message: "Claude prefirió no responder a eso." });
        break;
      }

      // 5. Guardamos la respuesta COMPLETA (incluye bloques de pensamiento,
      //    aunque vengan vacíos: hay que reenviarlos tal cual).
      pending.push({ kind: "assistant", param: { role: "assistant", content: message.content } });
      if (!gotAssistantReply) emit({ type: "committed" });
      gotAssistantReply = true;

      if (message.stop_reason === "pause_turn") continue; // solo pasa con herramientas de servidor

      const toolUses = message.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
      if (toolUses.length === 0) {
        if (message.stop_reason === "max_tokens") emit({ type: "notice", message: "La respuesta se cortó por largo." });
        break; // end_turn: respuesta final
      }

      // 6. Claude pidió herramientas: las ejecutamos y devolvemos los resultados
      //    TODOS juntos en un solo mensaje "user" (así lo espera la API).
      const { results, actions } = await runToolUses(
        toolUses,
        { userId: user.id, timezone: user.timezone },
        { truncated: message.stop_reason === "max_tokens" },
      );
      for (const action of actions) emit({ type: "action", ...action });
      pending.push({ kind: "tool_results", param: { role: "user", content: results }, ui: actions });

      if (i === MAX_ITERATIONS - 1) {
        emit({ type: "notice", message: "Llegué al límite de pasos de este turno." });
      }
      // ...y volvemos al paso 3 para que Claude vea los resultados.
    }
  } finally {
    // 7. Persistimos el turno, incluso si se cortó a mitad de camino (la persona
    //    tocó "Detener" o cerró la app), siempre que Claude haya llegado a
    //    responder algo (el evento "committed").
    //    Si no respondió nada, no guardamos: el mensaje "system" quedaría sin
    //    respuesta y rompería el formato en el próximo turno.
    if (gotAssistantReply) await appendMessages(conversationId, pending);
  }

  console.log(
    `[claude] turno ok (${usage.model}): ${usage.requests} request(s), in=${usage.input_tokens} ` +
      `(cache leído=${usage.cache_read_input_tokens}, escrito=${usage.cache_creation_input_tokens}), out=${usage.output_tokens}`,
  );
  emit({ type: "done", usage, stopReason });
}

/**
 * Una request con streaming. Reenvía cada pedacito de texto a la app y devuelve
 * el mensaje completo al final con `finalMessage()` (no hace falta armarlo a mano).
 */
async function streamOnce(
  client: Anthropic,
  params: StreamParams,
  emit: (event: TurnEvent) => void,
  signal: AbortSignal,
): Promise<BetaMessage> {
  for (let attempt = 0; ; attempt++) {
    const stream = client.beta.messages.stream(params, { signal });
    stream.on("text", (delta) => emit({ type: "text", delta }));
    try {
      return await stream.finalMessage();
    } catch (err) {
      // Errores de la API (límites, 400...), falta de credenciales o cancelación:
      // no reintentamos acá (el SDK ya reintentó los transitorios).
      if (err instanceof Anthropic.APIError || err instanceof Anthropic.CredentialsError || signal.aborted || attempt >= 2) {
        throw err;
      }
      // Otro error = argumentos de herramienta imposibles de parsear o conexión
      // cortada a mitad del stream: reintentamos la misma request.
      console.warn("[claude] stream interrumpido, reintentando:", err instanceof Error ? err.message : err);
      emit({ type: "retry" });
    }
  }
}

function addUsage(total: Usage, message: BetaMessage): void {
  total.requests++;
  total.input_tokens += message.usage.input_tokens;
  total.output_tokens += message.usage.output_tokens;
  total.cache_read_input_tokens += message.usage.cache_read_input_tokens ?? 0;
  total.cache_creation_input_tokens += message.usage.cache_creation_input_tokens ?? 0;
}

/**
 * Si la API tuvo que descartar bloques de pensamiento, lo informa acá.
 * "prefix_binding_mismatch" = alguien editó el historial (bug nuestro).
 * "model_binding_mismatch" = la conversación cambió de modelo (ej. un fallback): normal.
 */
function logTransformations(message: BetaMessage): void {
  for (const t of message.input_transformations ?? []) {
    console.warn("[claude] input_transformation:", JSON.stringify(t));
  }
}
