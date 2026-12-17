-- Esquema inicial de Zecond (PostgreSQL).
--
-- Netlify aplica los archivos de esta carpeta, en orden, justo antes de publicar
-- cada deploy. En tu máquina los aplica server/src/db-local.ts sobre PGlite.
-- Regla: nunca edites una migración ya aplicada; agregá un archivo nuevo.
--
-- Todas las fechas se guardan como texto ISO-8601 en UTC
-- (ej. "2026-12-17T11:00:00.000Z"): se comparan bien como strings y se leen
-- igual desde cualquier driver.

CREATE TABLE users (
  id                INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE,
  name              TEXT NOT NULL DEFAULT '',
  password_hash     TEXT NOT NULL,
  timezone          TEXT NOT NULL DEFAULT 'UTC',
  anthropic_key_enc TEXT,                     -- API key de Claude cifrada (AES-256-GCM)
  profile           TEXT NOT NULL DEFAULT '', -- "memoria" de largo plazo que mantiene Claude
  created_at        TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,               -- guardamos el hash, nunca el token
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_by_expiry ON sessions(expires_at);

-- Metas recursivas: cada meta puede tener una meta "padre" (lista de adyacencia).
CREATE TABLE goals (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES goals(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  why         TEXT NOT NULL DEFAULT '',     -- el propósito: "para qué" quiero esto
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'done', 'paused', 'dropped')),
  progress    INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  due_date    TEXT,                          -- 'YYYY-MM-DD' o NULL
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX goals_by_parent ON goals(user_id, parent_id);

-- Cómo se sintió la persona (lo registra Claude durante la charla).
CREATE TABLE checkins (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id    INTEGER REFERENCES goals(id) ON DELETE SET NULL,
  mood       INTEGER NOT NULL CHECK (mood BETWEEN 1 AND 5),
  emotions   TEXT NOT NULL DEFAULT '[]',     -- JSON: ["orgullo", "cansancio"]
  summary    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX checkins_by_user ON checkins(user_id, created_at);

CREATE TABLE conversations (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Modelo fijado para la charla: se completa cuando el modelo principal rechazó
  -- un mensaje y el turno se reintentó con el modelo de respaldo.
  pinned_model TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX conversations_by_user ON conversations(user_id, updated_at);

-- Mensajes en el formato EXACTO de la API de Claude (para reenviarlos tal cual).
-- kind: 'user_text' | 'context' | 'assistant' | 'tool_results'
CREATE TABLE messages (
  id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,
  role            TEXT NOT NULL,
  content         TEXT NOT NULL,             -- JSON
  ui              TEXT,                      -- JSON opcional para mostrar en la app
  created_at      TEXT NOT NULL
);
CREATE INDEX messages_by_conversation ON messages(conversation_id, id);

-- Recordatorios que programa Claude (función apagada por defecto: ver docs/04).
CREATE TABLE notifications (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id    INTEGER REFERENCES goals(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  send_at    TEXT NOT NULL,                  -- UTC ISO
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending', 'sent', 'no_device', 'expired', 'cancelled', 'failed')),
  created_by TEXT NOT NULL DEFAULT 'claude',
  sent_at    TEXT,
  created_at TEXT NOT NULL
);
-- Este índice es lo que hace barato al scheduler: busca solo las pendientes vencidas.
CREATE INDEX notifications_due ON notifications(status, send_at);

CREATE TABLE push_subscriptions (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- Valores sueltos de la app (ej. claves VAPID generadas automáticamente).
CREATE TABLE app_kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Límites de uso (intentos de login, mensajes por día...). Viven en la base y
-- no en memoria porque en Netlify cada función arranca con la memoria vacía.
CREATE TABLE rate_limits (
  key      TEXT PRIMARY KEY,                 -- ej. "login-ip:203.0.113.7"
  count    INTEGER NOT NULL,
  reset_at TEXT NOT NULL                     -- cuándo vuelve a cero (UTC ISO)
);
CREATE INDEX rate_limits_by_reset ON rate_limits(reset_at);
