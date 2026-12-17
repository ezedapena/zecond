/**
 * Mock mínimo de la API de Claude (POST /v1/messages con streaming SSE) para
 * probar el loop de Zecond sin gastar tokens. Ver docs/02-integracion-claude.md §15.
 *
 *   node server/scripts/mock-claude.mjs 4010
 *
 * y en .env, con una key FALSA:
 *   ANTHROPIC_API_KEY=sk-ant-falsa-para-mock
 *   ZECOND_ANTHROPIC_BASE_URL=http://localhost:4010
 *
 * Primer pedido de cada turno: responde 5 tool_use (2 con errores a propósito).
 * Segundo pedido: texto final. Imprime en consola la forma de cada request.
 *
 * Para probar el respaldo: si el mensaje incluye "[rechazo]" y el modelo es un
 * Haiku, responde un rechazo a mitad de texto (stop_reason "refusal").
 *
 * Modo lento, para probar "Detener": un segundo argumento con milisegundos de
 * pausa entre eventos. Ej.: node server/scripts/mock-claude.mjs 4010 400
 */
import http from "node:http";

const PORT = Number(process.argv[2] ?? 4010);
const DELAY_MS = Number(process.argv[3] ?? 0);
let n = 0;

function sse(res, type, data) {
  const chunk = `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  if (!DELAY_MS) return res.write(chunk);
  (res.queue ??= []).push(chunk); // en modo lento, se manda después con pausas
}

/** Termina la respuesta; en modo lento, manda los eventos de a uno con pausas. */
function finish(res) {
  if (!DELAY_MS) return res.end();
  const queue = res.queue ?? [];
  let i = 0;
  const tick = () => {
    if (res.destroyed) return;
    if (i < queue.length) {
      res.write(queue[i++]);
      setTimeout(tick, DELAY_MS);
    } else res.end();
  };
  tick();
}

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      n++;
      const roles = body.messages.map((m) => m.role).join(",");
      const last = body.messages.at(-1);
      console.log(
        JSON.stringify({
          req: n,
          url: req.url,
          beta: req.headers["anthropic-beta"],
          model: body.model,
          stream: body.stream,
          roles,
          fallbacks: body.fallbacks,
          thinking: body.thinking,
          effort: body.output_config?.effort,
          cache_control: body.cache_control,
          tools: body.tools?.map((t) => `${t.name}${t.eager_input_streaming ? "*" : ""}`).join(","),
          systemLen: typeof body.system === "string" ? body.system.length : -1,
          replayedThinking: body.messages
            .filter((m) => m.role === "assistant")
            .flatMap((m) => m.content)
            .filter((b) => b.type === "thinking")
            .map((b) => b.signature),
        }),
      );

      res.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_${n}` });
      const usage = { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: n > 1 ? 900 : 0, cache_creation_input_tokens: 300 };
      sse(res, "message_start", {
        message: { id: `msg_${n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage },
      });

      const freshTurn = last.role === "system";
      const lastUserText = [...body.messages].reverse().find((m) => m.role === "user" && typeof m.content === "string");
      if (freshTurn && String(body.model).includes("haiku") && lastUserText?.content.includes("[rechazo]")) {
        sse(res, "content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        sse(res, "content_block_delta", { index: 0, delta: { type: "text_delta", text: "Entiendo que " } });
        sse(res, "content_block_stop", { index: 0 });
        sse(res, "message_delta", {
          delta: {
            stop_reason: "refusal",
            stop_sequence: null,
            stop_details: { type: "refusal", category: "general_harms", explanation: null, fallback_credit_token: null },
          },
          usage: { output_tokens: 3 },
        });
      } else if (freshTurn) {
        const sendAt = new Date(Date.now() + 26 * 3600_000).toISOString();
        // bloque de pensamiento (vacío, con firma), texto, y dos tool_use
        sse(res, "content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
        sse(res, "content_block_delta", { index: 0, delta: { type: "signature_delta", signature: `sig_${n}` } });
        sse(res, "content_block_stop", { index: 0 });
        sse(res, "content_block_start", { index: 1, content_block: { type: "text", text: "" } });
        sse(res, "content_block_delta", { index: 1, delta: { type: "text_delta", text: "Lo anoto. " } });
        sse(res, "content_block_stop", { index: 1 });
        const tools = [
          ["create_goal", { title: "Meditar 10 minutos", why: "bajar la ansiedad" }],
          ["log_checkin", { mood: 4, emotions: ["orgullo", "calma"], summary: "Meditó por primera vez y se sintió en calma." }],
          ["schedule_notification", { title: "Tu pausa de calma", body: "10 minutos para vos: respirá y volvé al centro.", send_at: sendAt }],
          ["update_goal", { goal_id: 9999, progress: 50 }], // error esperado: no existe
          ["create_goal", { why: "sin título" }], // error de validación esperado
        ];
        tools.forEach(([name, input], i) => {
          const index = 2 + i;
          const json = JSON.stringify(input);
          sse(res, "content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${n}_${i}`, name, input: {} } });
          // mandamos el JSON en 2 pedazos, como hace la API con eager streaming
          const cut = Math.floor(json.length / 2);
          sse(res, "content_block_delta", { index, delta: { type: "input_json_delta", partial_json: json.slice(0, cut) } });
          sse(res, "content_block_delta", { index, delta: { type: "input_json_delta", partial_json: json.slice(cut) } });
          sse(res, "content_block_stop", { index });
        });
        sse(res, "message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 180 } });
      } else {
        const results = Array.isArray(last.content) ? last.content.filter((b) => b.type === "tool_result") : [];
        const errors = results.filter((r) => r.is_error).length;
        sse(res, "content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
        sse(res, "content_block_delta", { index: 0, delta: { type: "signature_delta", signature: `sig_${n}` } });
        sse(res, "content_block_stop", { index: 0 });
        sse(res, "content_block_start", { index: 1, content_block: { type: "text", text: "" } });
        for (const piece of ["¡Qué bueno! ", "Anoté tu meta y ", `te lo recuerdo mañana. (${results.length} resultados, ${errors} con error)`]) {
          sse(res, "content_block_delta", { index: 1, delta: { type: "text_delta", text: piece } });
        }
        sse(res, "content_block_stop", { index: 1 });
        sse(res, "message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 40 } });
      }
      sse(res, "message_stop", {});
      const id = n;
      res.on("close", () => {
        if (!res.writableFinished) console.log(`  request ${id}: el cliente cortó la conexión (se dejó de generar)`);
      });
      finish(res);
    });
  })
  .listen(PORT, () => console.log(`mock claude en :${PORT}`));
