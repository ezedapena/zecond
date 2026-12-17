/**
 * Cliente HTTP mínimo sobre fetch().
 * La sesión viaja sola en una cookie httpOnly: no hay tokens que guardar acá.
 */
import type { TurnEvent } from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const res = await fetch(`/api${path}`, {
    method: options.method ?? (hasBody ? "POST" : "GET"),
    headers: hasBody ? { "Content-Type": "application/json" } : undefined,
    body: hasBody ? JSON.stringify(options.body) : undefined,
    credentials: "same-origin",
    signal: options.signal,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Error ${res.status}`);
  return data as T;
}

/** Zona horaria IANA del dispositivo, ej. "America/Argentina/Buenos_Aires". */
export const deviceTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Envía un mensaje a Zecond y procesa la respuesta en streaming.
 *
 * El servidor responde NDJSON: una línea JSON por evento. Leemos el cuerpo de a
 * pedazos, los juntamos en un buffer y cada vez que aparece un "\n" tenemos un
 * evento completo para procesar.
 */
export async function streamChat(
  body: { text: string; conversationId?: number; timezone: string },
  onEvent: (event: TurnEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/chat/message", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? `Error ${res.status}`);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onEvent(JSON.parse(line) as TurnEvent);
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer) as TurnEvent);
}
