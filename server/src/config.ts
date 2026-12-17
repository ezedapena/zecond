/**
 * Configuración central del servidor. Todo sale de variables de entorno.
 *
 *  - En tu máquina, dev.ts lee el archivo `.env` de la raíz antes de cargar esto
 *    y marca ZECOND_LOCAL=1.
 *  - En Netlify, las variables se cargan en el panel (Site configuration →
 *    Environment variables) o con `netlify env:set`. Ojo: las que pongas en
 *    netlify.toml NO llegan a las funciones.
 *
 * Regla de seguridad: todo lo que no sea local se trata como producción.
 */

// Una línea vacía en .env (ej. "ANTHROPIC_API_KEY=") define la variable como "".
// La borramos para que el SDK siga buscando credenciales (ej. `ant auth login`).
for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
  if (process.env[name]?.trim() === "") delete process.env[name];
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return ["1", "true", "yes", "si", "sí"].includes(value.trim().toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value?.trim());
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function effort(value: string | undefined): Effort {
  const v = (value ?? "low").trim() as Effort;
  return EFFORTS.includes(v) ? v : "low";
}

/** Lista separada por comas, en minúsculas y sin espacios. */
function emails(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

const isLocal = process.env.ZECOND_LOCAL === "1";

/**
 * Modelos que aceptan `fallbacks: "default"` (fallback del lado del servidor ante
 * rechazos). Haiku 5.5 no: con él usamos nuestro propio respaldo (escalationModel).
 */
const SERVER_FALLBACK_MODELS = /^claude-(opus-5|opus-5-5|sonnet-5-5|fable-5-[12]|mythos-5-[12])$/;
export const supportsServerFallback = (model: string) => SERVER_FALLBACK_MODELS.test(model);

export const config = {
  /** true solo cuando corre en tu máquina con `npm run dev` (lo marca dev.ts). */
  isLocal,
  /** Puerto de la API local. Ignoramos PORT: algunas herramientas lo definen para Vite. */
  port: int(process.env.ZECOND_PORT, 3001),
  /** Secreto para cifrar las API keys de los usuarios. Ver security.ts. */
  appSecret: process.env.APP_SECRET?.trim() ?? "",
  /** Carpeta de datos local (PGlite, secreto de desarrollo). En Netlify no se usa. */
  dataDir: process.env.DATA_DIR ?? "server/data",

  /**
   * Dueños de esta instalación (ZECOND_OWNER_EMAILS, separados por coma).
   * - Solo ellos pueden crear una cuenta.
   * - Solo ellos pueden usar las credenciales de Claude del servidor.
   * Si la lista está vacía: en local cualquiera puede registrarse (para probar);
   * fuera de local el registro queda cerrado y nadie usa la key del servidor.
   */
  ownerEmails: emails(process.env.ZECOND_OWNER_EMAILS),

  /** Límites de uso por persona (se guardan en la base, ver services/ratelimit.ts). */
  limits: {
    /** Mensajes a Claude por cada 24 h. Es el tope de gasto principal. */
    messagesPerDay: int(process.env.ZECOND_MESSAGES_PER_DAY, 100),
    /** Mensajes a Claude por minuto (frena ráfagas). */
    messagesPerMinute: int(process.env.ZECOND_MESSAGES_PER_MINUTE, 6),
  },

  // Nota: las variables propias llevan prefijo ZECOND_ para no chocar con otras
  // herramientas (por ejemplo Claude Code define CLAUDE_EFFORT en su entorno).
  claude: {
    /**
     * Modelo principal. Claude Haiku 5.5: el más rápido y económico, suficiente
     * para charlas cortas por voz con herramientas simples.
     */
    model: process.env.ZECOND_MODEL?.trim() || "claude-haiku-5-5",
    /**
     * Modelo de respaldo: si el principal rechaza un mensaje (stop_reason
     * "refusal"), el turno se reintenta con este y la charla queda fijada en él.
     * Vacío = sin respaldo. Ver docs/02-integracion-claude.md §12.
     */
    escalationModel: process.env.ZECOND_ESCALATION_MODEL?.trim() ?? "claude-opus-5-5",
    /**
     * "Esfuerzo" = cuánto piensa el modelo antes de responder. En una charla por
     * voz importa la latencia, así que arrancamos en `low`.
     */
    effort: effort(process.env.ZECOND_EFFORT),
    /** Techo de tokens por respuesta (incluye el "pensamiento" interno). */
    maxTokens: int(process.env.ZECOND_MAX_TOKENS, 16000),
    /**
     * Tiempo máximo de un turno. Netlify corta las funciones a los 60 s: paramos
     * antes para cerrar prolijo (y guardar lo que Claude ya haya hecho).
     */
    turnTimeoutMs: int(process.env.ZECOND_TURN_TIMEOUT_MS, 50_000),
    /**
     * Fallback del lado del servidor ante rechazos de seguridad ("refusal"). Se
     * manda solo a los modelos que lo soportan (ver supportsServerFallback).
     */
    serverFallback: bool(process.env.ZECOND_SERVER_FALLBACK, true),
    /**
     * URL de la API. La fijamos a propósito en vez de heredar ANTHROPIC_BASE_URL
     * del entorno: las API keys solo deben viajar a la API oficial.
     */
    baseURL: process.env.ZECOND_ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com",
    /**
     * ¿Se pueden usar las credenciales del servidor (ANTHROPIC_API_KEY o
     * `ant auth login`) cuando la persona no cargó su propia key? Aun en true,
     * solo valen para los dueños (ver ownerEmails y claude/client.ts).
     */
    allowServerCredentials: bool(process.env.ALLOW_SERVER_CREDENTIALS, true),
  },

  /**
   * Notificaciones push. APAGADAS por defecto: en Netlify gratis no hay un
   * proceso siempre prendido que las mande (ver docs/04-notificaciones.md).
   * El código sigue completo: ZECOND_NOTIFICATIONS=true las vuelve a activar.
   */
  notifications: {
    enabled: bool(process.env.ZECOND_NOTIFICATIONS, false),
    /** Contacto que exige el estándar VAPID: un mailto: o una URL tuya. */
    subject: process.env.VAPID_SUBJECT?.trim() || "mailto:admin@zecond.local",
    publicKey: process.env.VAPID_PUBLIC_KEY?.trim() ?? "",
    privateKey: process.env.VAPID_PRIVATE_KEY?.trim() ?? "",
    /** Cada cuánto revisa el scheduler local si hay notificaciones para enviar. */
    schedulerIntervalMs: int(process.env.SCHEDULER_INTERVAL_MS, 30_000),
  },
};

/** ¿Este email es de un dueño? */
export function isOwner(email: string): boolean {
  return config.ownerEmails.includes(email.trim().toLowerCase());
}

/** ¿Este email puede crear una cuenta? */
export function canRegister(email: string): boolean {
  return config.ownerEmails.length ? isOwner(email) : config.isLocal;
}

/** ¿Esta persona puede usar las credenciales de Claude del servidor? */
export function canUseServerCredentials(email: string): boolean {
  if (!config.claude.allowServerCredentials) return false;
  return config.ownerEmails.length ? isOwner(email) : config.isLocal;
}
