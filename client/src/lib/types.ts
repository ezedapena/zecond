/** Tipos de los datos que devuelve la API (espejo de lo que define el servidor). */

export interface User {
  id: number;
  email: string;
  name: string;
  timezone: string;
  profile: string;
  hasClaudeKey: boolean;
}

export type GoalStatus = "active" | "done" | "paused" | "dropped";

export interface GoalNode {
  id: number;
  parent_id: number | null;
  title: string;
  description: string;
  why: string;
  status: GoalStatus;
  progress: number;
  due_date: string | null;
  computed_progress: number;
  children: GoalNode[];
}

export interface Checkin {
  id: number;
  goal_id: number | null;
  goal_title: string | null;
  mood: number;
  emotions: string[];
  summary: string;
  created_at: string;
}

export interface ScheduledNotification {
  id: number;
  goal_id: number | null;
  title: string;
  body: string;
  send_at: string;
  status: "pending" | "sent" | "no_device" | "expired" | "cancelled" | "failed";
  created_by: "claude" | "user";
}

export interface Action {
  label: string;
  ok: boolean;
}

/** Mensaje tal como lo devuelve GET /api/chat/current. */
export interface ServerUiMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  actions: Action[];
}

export interface Usage {
  /** Modelo que dio la respuesta final del turno. */
  model: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** Eventos del stream NDJSON de POST /api/chat/message. */
export type TurnEvent =
  | { type: "start"; conversationId: number }
  | { type: "iteration" }
  | { type: "text"; delta: string }
  | { type: "retry" }
  | { type: "committed" }
  | { type: "action"; label: string; ok: boolean }
  | { type: "notice"; message: string }
  | { type: "done"; usage: Usage; stopReason: string | null }
  | { type: "error"; message: string };

export interface Settings {
  claude: {
    source: "user" | "server" | "none";
    keyHint: string | null;
    model: string;
    escalationModel: string | null;
    effort: string;
    serverCredentialsAllowed: boolean;
  };
  /** Notificaciones: apagadas por defecto en el servidor (ZECOND_NOTIFICATIONS). */
  push: { enabled: boolean; vapidPublicKey: string | null; devices: number };
  /** Topes de uso por persona. */
  limits: { messagesPerDay: number; messagesPerMinute: number };
  profile: string;
  profileMaxChars: number;
}
