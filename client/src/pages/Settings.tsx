/**
 * Ajustes: conectar Claude, activar notificaciones, voz, memoria y cuenta.
 */
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAuth, useStoredState } from "../lib/auth";
import { currentSubscription, disablePush, enablePush, isIos, isStandalone, pushSupported } from "../lib/push";
import type { Settings as SettingsData } from "../lib/types";

export default function Settings() {
  const { user, logout } = useAuth();
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<SettingsData>("/settings")
      .then(setSettings)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="display">Ajustes</h1>
      </header>
      {error && <p className="error">{error}</p>}
      {settings && (
        <div className="stack-lg">
          <ClaudeCard settings={settings} onChange={setSettings} />
          {/* Las notificaciones están apagadas en el servidor salvo que se activen (ZECOND_NOTIFICATIONS). */}
          {settings.push.enabled && <PushCard settings={settings} onChange={load} />}
          <VoiceCard />
          <ProfileCard settings={settings} onChange={setSettings} />
          <div className="card">
            <h2 className="card-title">Cuenta</h2>
            <p className="muted">
              {user?.email} · zona horaria {user?.timezone}
            </p>
            <button className="btn btn-ghost" onClick={() => void logout()}>
              Cerrar sesión
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function ClaudeCard({ settings, onChange }: { settings: SettingsData; onChange: (s: SettingsData) => void }) {
  const [apiKey, setApiKey] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { claude } = settings;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const data = await api<SettingsData & { test: { model: string } }>("/settings/claude-key", {
        method: "PUT",
        body: { apiKey },
      });
      onChange(data);
      setApiKey("");
      setStatus({ ok: true, text: `Conectado. Modelo disponible: ${data.test.model}` });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    const r = await api<{ ok: boolean; model?: string; error?: string }>("/settings/claude-test", { method: "POST" });
    setStatus(r.ok ? { ok: true, text: `Funciona. Modelo: ${r.model}` } : { ok: false, text: r.error ?? "Error" });
    setBusy(false);
  }

  async function removeKey() {
    onChange(await api<SettingsData>("/settings/claude-key", { method: "DELETE" }));
    setStatus(null);
  }

  const sourceText = {
    user: `Usando tu API key (${claude.keyHint}).`,
    server: "Usando las credenciales del servidor (modo desarrollo). Cargá tu propia key para usar tu cuenta.",
    none: "Sin conexión: cargá tu API key para empezar a hablar con Zecond.",
  }[claude.source];

  return (
    <div className="card">
      <h2 className="card-title">Claude</h2>
      <p className="muted">{sourceText}</p>
      <p className="muted small">
        Modelo {claude.model}
        {claude.escalationModel ? ` (respaldo: ${claude.escalationModel})` : ""} · esfuerzo {claude.effort}. La key se prueba antes de guardarse y se guarda cifrada. Creala en{" "}
        <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">
          la Claude Console
        </a>
        ; el uso se factura a tu cuenta de la Console (es aparte de la suscripción de claude.ai).
      </p>
      <form className="row wrap" onSubmit={save}>
        <input
          className="grow"
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="sk-ant-…"
          autoComplete="off"
          aria-label="API key de Claude"
        />
        <button className="btn btn-primary" disabled={busy || apiKey.trim().length < 20}>
          Guardar key
        </button>
      </form>
      <div className="row">
        <button className="btn btn-ghost btn-sm" onClick={() => void test()} disabled={busy || claude.source === "none"}>
          Probar conexión
        </button>
        {claude.source === "user" && (
          <button className="btn btn-ghost btn-sm" onClick={() => void removeKey()}>
            Quitar mi key
          </button>
        )}
      </div>
      {status && <p className={status.ok ? "ok" : "error"}>{status.text}</p>}
    </div>
  );
}

function PushCard({ settings, onChange }: { settings: SettingsData; onChange: () => void }) {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = pushSupported();
  const needsInstall = isIos() && !isStandalone();

  useEffect(() => {
    currentSubscription()
      .then((s) => setSubscribed(Boolean(s)))
      .catch(() => setSubscribed(false));
  }, []);

  async function toggle() {
    setBusy(true);
    setMessage(null);
    try {
      if (subscribed) {
        await disablePush();
        setSubscribed(false);
      } else {
        await enablePush(settings.push.vapidPublicKey ?? "");
        setSubscribed(true);
        setMessage({ ok: true, text: "Listo: en este dispositivo vas a recibir los recordatorios." });
      }
      onChange();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    try {
      await api("/push/test", { method: "POST" });
      setMessage({ ok: true, text: "Enviada. Debería llegarte en unos segundos." });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <div className="card">
      <h2 className="card-title">Notificaciones</h2>
      <p className="muted">
        Zecond decide cuándo y qué recordarte según lo que hablan. Activas en {settings.push.devices} dispositivo(s).
      </p>
      {needsInstall ? (
        <p className="notice">
          En iPhone/iPad las notificaciones solo funcionan con la app instalada: tocá Compartir → «Agregar a pantalla de
          inicio», abrí Zecond desde ese ícono y volvé a esta pantalla.
        </p>
      ) : !supported ? (
        <p className="notice">Este navegador no soporta notificaciones push.</p>
      ) : Notification.permission === "denied" && !subscribed ? (
        <p className="notice">
          Las notificaciones están bloqueadas para este sitio. Habilitalas desde el candado de la barra de direcciones (o la
          configuración del navegador) y recargá la página.
        </p>
      ) : (
        <div className="row">
          <button className="btn btn-primary" onClick={() => void toggle()} disabled={busy || subscribed === null}>
            {subscribed ? "Desactivar en este dispositivo" : "Activar en este dispositivo"}
          </button>
          {subscribed && (
            <button className="btn btn-ghost" onClick={() => void test()}>
              Probar
            </button>
          )}
        </div>
      )}
      {message && <p className={message.ok ? "ok" : "error"}>{message.text}</p>}
    </div>
  );
}

function VoiceCard() {
  const [readAloud, setReadAloud] = useStoredState("zecond.readAloud", false);
  const [showUsage, setShowUsage] = useStoredState("zecond.showUsage", false);
  return (
    <div className="card">
      <h2 className="card-title">Voz y detalles</h2>
      <label className="toggle-line">
        <input type="checkbox" checked={readAloud} onChange={(e) => setReadAloud(e.target.checked)} />
        Leer las respuestas en voz alta (lo hace tu navegador, no gasta tokens)
      </label>
      <label className="toggle-line">
        <input type="checkbox" checked={showUsage} onChange={(e) => setShowUsage(e.target.checked)} />
        Mostrar consumo de tokens bajo cada respuesta (para aprender cómo funciona)
      </label>
      <p className="muted small">
        El dictado usa el reconocimiento de voz del navegador. En Chrome/Edge el audio se procesa en servidores de
        Google/Microsoft; en Safari, de Apple. Si tu navegador no lo soporta, usá el micrófono del teclado.
      </p>
    </div>
  );
}

function ProfileCard({ settings, onChange }: { settings: SettingsData; onChange: (s: SettingsData) => void }) {
  const [profile, setProfile] = useState(settings.profile);
  const [saved, setSaved] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    onChange(await api<SettingsData>("/settings/profile", { method: "PUT", body: { profile } }));
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <form className="card" onSubmit={save}>
      <h2 className="card-title">Lo que Zecond sabe de vos</h2>
      <p className="muted small">
        Es la memoria de largo plazo que Zecond va escribiendo mientras hablan, y que lee en cada charla. Podés corregirla o
        borrarla cuando quieras.
      </p>
      <textarea
        value={profile}
        onChange={(e) => setProfile(e.target.value)}
        rows={8}
        maxLength={settings.profileMaxChars}
        placeholder="Todavía vacío. Se va a ir completando a medida que charlen."
      />
      <div className="row">
        <button className="btn btn-primary btn-sm">Guardar</button>
        <span className="muted small">
          {profile.length}/{settings.profileMaxChars}
        </span>
        {saved && <span className="ok small">Guardado</span>}
      </div>
    </form>
  );
}
