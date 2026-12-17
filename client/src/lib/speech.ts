/**
 * Voz en el propio navegador, con la Web Speech API (gratis, sin servidores extra):
 *
 *  - Voz -> texto: SpeechRecognition (Chrome, Edge, Safari). Firefox no la trae.
 *    Ojo con la privacidad: Chrome y Edge mandan el audio a los servidores de
 *    Google/Microsoft para transcribirlo; Safari usa los de Apple (o el dispositivo).
 *  - Texto -> voz: speechSynthesis (todos los navegadores modernos).
 *
 * Ver docs/05-voz.md.
 */
import { useCallback, useEffect, useRef, useState } from "react";

// La API no está en los tipos estándar de TypeScript: declaramos lo mínimo que usamos.
interface RecognitionResultEvent {
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

const ERRORS: Record<string, string> = {
  "not-allowed": "No hay permiso para usar el micrófono. Habilitalo en la configuración del navegador.",
  "service-not-allowed": "El navegador no permite el dictado en este contexto.",
  "audio-capture": "No se encontró un micrófono.",
  network: "El dictado necesita conexión a internet.",
};

/**
 * Hook de dictado. `onFinished(texto)` se llama cuando termina la escucha, ya
 * sea porque la persona tocó el botón o porque el navegador cortó solo tras
 * un silencio (Safari lo hace). `cancel()` corta sin llamar a `onFinished`:
 * la grabación se descarta, como deslizar para cancelar en WhatsApp.
 */
export function useSpeechRecognition(onFinished: (text: string) => void) {
  const recRef = useRef<Recognition | null>(null);
  const textRef = useRef("");
  const cancelledRef = useRef(false);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const supported = typeof window !== "undefined" && Boolean(recognitionCtor());

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || recRef.current) return;
    const rec = new Ctor();
    rec.lang = navigator.language || "es-AR";
    rec.continuous = true; // seguir escuchando entre pausas cortas
    rec.interimResults = true; // ir mostrando lo que entiende

    textRef.current = "";
    cancelledRef.current = false;
    setTranscript("");
    setError(null);

    rec.onresult = (event) => {
      // `results` acumula toda la sesión: reconstruimos el texto completo.
      let text = "";
      for (let i = 0; i < event.results.length; i++) text += event.results[i]![0].transcript;
      textRef.current = text.trim();
      setTranscript(textRef.current);
    };
    rec.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      setError(ERRORS[event.error] ?? `Error de dictado: ${event.error}`);
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      if (cancelledRef.current) {
        // Cancelada: descartamos lo dictado y no se envía nada.
        textRef.current = "";
        setTranscript("");
        return;
      }
      finishedRef.current(textRef.current);
    };

    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch (err) {
      recRef.current = null;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const stop = useCallback(() => recRef.current?.stop(), []);

  /** Cortar la escucha y descartar lo dictado (no se envía). */
  const cancel = useCallback(() => {
    if (!recRef.current) return;
    cancelledRef.current = true;
    recRef.current.abort(); // abort(): corta ya, sin esperar el último resultado
  }, []);

  useEffect(() => () => recRef.current?.abort(), []);

  return { supported, listening, transcript, error, start, stop, cancel };
}

/**
 * Lector en voz alta "en streaming": a medida que llega texto de Claude, apenas
 * se completa una oración la encolamos en speechSynthesis. Así la voz arranca
 * antes de que termine toda la respuesta.
 */
export class Speaker {
  enabled = true;
  private buffer = "";
  private active = 0;

  constructor(private onSpeakingChange: (speaking: boolean) => void) {}

  static get supported() {
    return typeof window !== "undefined" && "speechSynthesis" in window;
  }

  /**
   * iOS solo deja hablar si la primera llamada ocurre dentro de un gesto de la
   * persona (un toque). Llamamos esto en el toque del micrófono.
   */
  unlock() {
    if (!Speaker.supported) return;
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    speechSynthesis.speak(u);
  }

  push(delta: string) {
    if (!this.enabled || !Speaker.supported) return;
    this.buffer += delta;
    // Todo hasta el último fin de oración seguido de espacio.
    const match = this.buffer.match(/^([\s\S]*[.!?…:;\n])\s+/);
    if (match) {
      this.say(match[1]!);
      this.buffer = this.buffer.slice(match[0].length);
    }
  }

  /** Fin de la respuesta: decimos lo que quedó en el buffer. */
  flush() {
    if (this.enabled && this.buffer.trim()) this.say(this.buffer);
    this.buffer = "";
  }

  /** Callar ya y descartar lo pendiente. */
  reset() {
    this.buffer = "";
    if (Speaker.supported) speechSynthesis.cancel();
    this.active = 0;
    this.onSpeakingChange(false);
  }

  private say(text: string) {
    const clean = text.trim();
    if (!clean) return;
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = navigator.language || "es-AR";
    const voice = pickVoice(u.lang);
    if (voice) u.voice = voice;
    u.rate = 1.03;
    u.onstart = () => {
      this.active++;
      this.onSpeakingChange(true);
    };
    const done = () => {
      this.active = Math.max(0, this.active - 1);
      if (this.active === 0 && !speechSynthesis.pending) this.onSpeakingChange(false);
    };
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  }
}

function pickVoice(lang: string): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices();
  const base = lang.split("-")[0]!;
  return voices.find((v) => v.lang === lang) ?? voices.find((v) => v.lang.startsWith(base));
}
