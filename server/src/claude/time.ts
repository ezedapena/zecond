/**
 * Fechas en la zona horaria del usuario, sin librerías: solo Intl.
 *
 * Claude necesita saber "qué hora es para la persona" para programar
 * recordatorios. Le damos la hora local con su offset (ej. -03:00) y le pedimos
 * que devuelva fechas en ISO 8601 con offset; así no hay ambigüedad.
 */

/** "2026-12-17T10:30:00-03:00" para un instante dado en una zona horaria. */
export function toLocalIso(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset", // -> "GMT-03:00" (o "GMT" para UTC)
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const offset = parts.timeZoneName === "GMT" ? "+00:00" : String(parts.timeZoneName).replace("GMT", "");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

/** "jueves, 17 de diciembre de 2026, 10:30" (para leer). */
export function humanDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** "jue 18 dic, 08:30" (para etiquetas cortas en la interfaz). */
export function shortDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
