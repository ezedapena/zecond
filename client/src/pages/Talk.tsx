/**
 * Pantalla principal: hablar con Zecond.
 *
 * Flujo de voz:
 *   tocar el orbe -> el navegador transcribe -> tocar de nuevo (o hacer una
 *   pausa) -> se envía el texto -> la respuesta llega en streaming y, si la
 *   persona activó "Leer respuestas en voz alta", se lee oración por oración.
 *
 * Cancelar:
 *   - Mientras graba: la papelera (o Esc) descarta el audio sin enviarlo.
 *   - Mientras Claude responde: "Detener" (o Esc, o tocar el orbe) corta la
 *     respuesta. Si Claude todavía no había hecho nada, el mensaje vuelve al
 *     cuadro de texto para corregirlo, y no queda en la memoria de la charla.
 */
import { type FormEvent, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../components/Icon";
import { api, deviceTimezone, streamChat } from "../lib/api";
import { useAuth, useStoredState } from "../lib/auth";
import { Speaker, useSpeechRecognition } from "../lib/speech";
import type { Action, ServerUiMessage, Usage } from "../lib/types";

interface ChatMessage {
  key: string;
  role: "user" | "assistant";
  text: string;
  actions: Action[];
  notices: string[];
  error?: string;
  pending?: boolean;
  usage?: Usage;
}

const SUGGESTIONS = [
  "Quiero definir una meta nueva",
  "Te cuento cómo me fue hoy",
  "Ayudame a partir una meta grande en pasos",
];

/** Máximo alto del cuadro de texto antes de mostrar scroll (≈ 6 renglones). */
const COMPOSER_MAX_HEIGHT = 168;

/**
 * En computadora, Enter envía y Shift+Enter agrega un renglón. En pantallas
 * táctiles no hay Shift cómodo: ahí Enter agrega un renglón y se envía con el botón.
 */
const enterSends = () => !window.matchMedia("(pointer: coarse)").matches;

/** Motivo de cancelación que usamos para distinguir "Detener" de otros cortes. */
const STOPPED_BY_USER = "stopped-by-user";

const fromServer = (m: ServerUiMessage): ChatMessage => ({
  key: `s${m.id}`,
  role: m.role,
  text: m.text,
  actions: m.actions,
  notices: [],
});

export default function Talk() {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [speaking, setSpeaking] = useState(false);
  // Leer las respuestas en voz alta: opcional y apagado por defecto. No gasta
  // tokens: lo hace el navegador con las voces del sistema (ver lib/speech.ts).
  const [readAloud, setReadAloud] = useStoredState("zecond.readAloud", false);
  const [showUsage] = useStoredState("zecond.showUsage", false);

  const conversationRef = useRef<number | null>(null);
  // Candado síncrono contra doble envío: el estado `busy` tarda un render en
  // actualizarse, y dos Enter seguidos alcanzarían a mandar el mensaje dos veces.
  const sendingRef = useRef(false);
  // Después de detener una respuesta, devolver el foco al cuadro de texto.
  const refocusRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const speaker = useMemo(() => new Speaker(setSpeaking), []);

  // El dictado llama a sendRef.current (siempre la última versión de send).
  const sendRef = useRef<(text: string) => void>(() => {});
  const recognition = useSpeechRecognition((text) => {
    if (text.trim()) sendRef.current(text.trim());
  });

  // Cargar la conversación abierta (si hay una reciente).
  useEffect(() => {
    api<{ conversationId: number | null; messages: ServerUiMessage[] }>("/chat/current")
      .then((data) => {
        conversationRef.current = data.conversationId;
        setMessages(data.messages.map(fromServer));
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
    return () => {
      abortRef.current?.abort();
      speaker.reset();
    };
  }, [speaker]);

  // El cuadro de texto crece con el contenido (hasta COMPOSER_MAX_HEIGHT).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > COMPOSER_MAX_HEIGHT ? "auto" : "hidden";
  }, [draft]);

  useEffect(() => {
    if (!busy && refocusRef.current) {
      refocusRef.current = false;
      const el = inputRef.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    }
  }, [busy]);

  // Auto-scroll al último mensaje.
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, recognition.transcript]);

  async function send(text: string) {
    if (sendingRef.current || !text.trim()) return;
    sendingRef.current = true;
    speaker.reset();
    speaker.enabled = readAloud;

    const userKey = crypto.randomUUID();
    const assistantKey = crypto.randomUUID();
    setMessages((ms) => [
      ...ms,
      { key: userKey, role: "user", text, actions: [], notices: [] },
      { key: assistantKey, role: "assistant", text: "", actions: [], notices: [], pending: true },
    ]);
    setBusy(true);
    setDraft("");

    const update = (fn: (m: ChatMessage) => ChatMessage) =>
      setMessages((ms) => ms.map((m) => (m.key === assistantKey ? fn(m) : m)));

    // Texto acumulado de toda la respuesta (puede abarcar varias requests).
    let full = "";
    let iterationStart = 0;
    let needsSeparator = false;
    // ¿El servidor ya va a guardar este turno aunque lo detengamos?
    let committed = false;

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamChat(
        { text, conversationId: conversationRef.current ?? undefined, timezone: deviceTimezone() },
        (event) => {
          switch (event.type) {
            case "start":
              conversationRef.current = event.conversationId;
              break;
            case "committed":
              committed = true;
              break;
            case "iteration":
              iterationStart = full.length;
              needsSeparator = full.length > 0;
              break;
            case "text":
              if (needsSeparator) {
                full += "\n\n";
                needsSeparator = false;
              }
              full += event.delta;
              speaker.push(event.delta);
              update((m) => ({ ...m, text: full }));
              break;
            case "retry":
              // El stream se cortó y el servidor reintenta: descartamos lo parcial.
              full = full.slice(0, iterationStart);
              needsSeparator = full.length > 0;
              speaker.reset();
              update((m) => ({ ...m, text: full }));
              break;
            case "action":
              update((m) => ({ ...m, actions: [...m.actions, { label: event.label, ok: event.ok }] }));
              break;
            case "notice":
              update((m) => ({ ...m, notices: [...m.notices, event.message] }));
              break;
            case "error":
              update((m) => ({ ...m, error: event.message }));
              break;
            case "done":
              update((m) => ({ ...m, usage: event.usage }));
              break;
          }
        },
        controller.signal,
      );
      speaker.flush();
    } catch (err) {
      if (!controller.signal.aborted) update((m) => ({ ...m, error: err instanceof Error ? err.message : String(err) }));
    } finally {
      update((m) => ({ ...m, pending: false }));
      setBusy(false);
      sendingRef.current = false;
    }

    if (controller.signal.reason === STOPPED_BY_USER) {
      if (!committed) {
        // Claude no llegó a hacer nada y el servidor no guardó el turno: sacamos
        // el mensaje de la charla y lo devolvemos al cuadro para corregirlo.
        setMessages((ms) => ms.filter((m) => m.key !== userKey && m.key !== assistantKey));
        setDraft(text);
      } else {
        update((m) => ({
          ...m,
          notices: [...m.notices, "Detuviste la respuesta. Lo que ya alcanzó a hacer (arriba) quedó hecho."],
        }));
      }
      refocusRef.current = true;
    }
  }
  sendRef.current = (text) => void send(text);

  /** Cortar la respuesta en curso: cancela el fetch y el servidor cancela a Claude. */
  function stopReply() {
    abortRef.current?.abort(STOPPED_BY_USER);
    speaker.reset();
  }

  function onOrb() {
    if (recognition.listening) return recognition.stop(); // al terminar, se envía solo
    if (busy) return stopReply(); // tocar mientras piensa = detener
    if (speaking) return speaker.reset(); // tocar mientras habla = callar
    speaker.unlock();
    recognition.start();
  }

  // Esc: descarta la grabación, detiene la respuesta o calla la voz.
  const escapeRef = useRef<() => void>(() => {});
  escapeRef.current = () => {
    if (recognition.listening) recognition.cancel();
    else if (busy) stopReply();
    else if (speaking) speaker.reset();
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") escapeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function newConversation() {
    abortRef.current?.abort();
    speaker.reset();
    const data = await api<{ conversationId: number }>("/chat/new", { method: "POST" });
    conversationRef.current = data.conversationId;
    setMessages([]);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (readAloud) speaker.unlock(); // iOS: habilitar la voz dentro del gesto
    void send(draft);
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // isComposing: no enviar mientras se arma un carácter (acentos, teclados asiáticos).
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !enterSends()) return;
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  }

  function toggleReadAloud(on: boolean) {
    setReadAloud(on);
    speaker.enabled = on; // aplica también a la respuesta que está llegando
    if (on) speaker.unlock();
    else speaker.reset();
  }

  const orbState = recognition.listening ? "listening" : speaking ? "speaking" : busy ? "thinking" : "idle";
  const orbHint = {
    listening: "Te escucho… tocá para enviar",
    speaking: "Tocá para silenciar",
    thinking: "Pensando… tocá para detener",
    idle: recognition.supported ? "Tocá para hablar" : "Tu navegador no tiene dictado: escribí abajo",
  }[orbState];

  return (
    <section className="talk">
      <div className="talk-toolbar">
        <button className="btn btn-ghost btn-sm" onClick={newConversation} disabled={busy}>
          <Icon name="refresh" size={16} /> Nueva charla
        </button>
        {Speaker.supported && (
          <label className="toggle-line read-aloud">
            <input type="checkbox" checked={readAloud} onChange={(e) => toggleReadAloud(e.target.checked)} />
            Leer respuestas en voz alta
          </label>
        )}
      </div>

      <div className="messages" ref={listRef} aria-live="polite">
        {loaded && messages.length === 0 && (
          <div className="empty">
            <h1 className="display">¿Cómo venís hoy{user?.name ? `, ${user.name}` : ""}?</h1>
            <p className="muted">Contame qué querés lograr o cómo te fue. Yo me ocupo de ordenar y recordarte.</p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chip" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <article key={m.key} className={`msg msg-${m.role}`}>
            {m.actions.length > 0 && (
              <ul className="actions">
                {m.actions.map((a, i) => (
                  <li key={i} className={a.ok ? "action" : "action action-fail"}>
                    <Icon name={a.ok ? "check" : "stop"} size={14} />
                    {a.label}
                  </li>
                ))}
              </ul>
            )}
            {m.text && <p className="msg-text">{m.text}</p>}
            {m.pending && !m.text && (
              <span className="typing" aria-label="Zecond está pensando">
                <i />
                <i />
                <i />
              </span>
            )}
            {m.notices.map((n, i) => (
              <p key={i} className="notice">
                {n}
              </p>
            ))}
            {m.error && (
              <p className="error">
                {m.error} {/credencial|API key|Ajustes/i.test(m.error) && <Link to="/ajustes">Ir a Ajustes</Link>}
              </p>
            )}
            {showUsage && m.usage && (
              <p className="usage">
                {m.usage.model} · {m.usage.requests} req · in {m.usage.input_tokens} (caché {m.usage.cache_read_input_tokens}) · out{" "}
                {m.usage.output_tokens}
              </p>
            )}
          </article>
        ))}

        {recognition.listening && (
          <article className="msg msg-user msg-live">
            <p className="msg-text">{recognition.transcript || "…"}</p>
          </article>
        )}
      </div>

      <div className="composer">
        <div className="orb-wrap">
          <div className="orb-row">
            {recognition.listening && (
              <button
                type="button"
                className="btn btn-ghost orb-cancel"
                onClick={recognition.cancel}
                aria-label="Cancelar grabación sin enviar"
                title="Cancelar sin enviar (Esc)"
              >
                <Icon name="trash" size={20} />
              </button>
            )}
            <button
              className="orb"
              data-state={orbState}
              onClick={onOrb}
              disabled={!recognition.supported && orbState === "idle"}
              aria-label={orbHint}
            >
              <Icon name={recognition.listening || busy ? "stop" : "mic"} size={30} />
            </button>
          </div>
          <span className="orb-hint">{orbHint}</span>
          {recognition.error && <span className="error">{recognition.error}</span>}
        </div>

        <form className="type-row" onSubmit={submit}>
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onComposerKeyDown}
            placeholder="O escribí acá… (Shift+Enter: nuevo renglón)"
            aria-label="Mensaje"
            disabled={busy}
          />
          {busy ? (
            <button
              type="button"
              className="btn btn-icon btn-stop"
              onClick={stopReply}
              aria-label="Detener respuesta"
              title="Detener respuesta (Esc)"
            >
              <Icon name="stop" />
            </button>
          ) : (
            <button className="btn btn-icon" disabled={!draft.trim()} aria-label="Enviar">
              <Icon name="send" />
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
