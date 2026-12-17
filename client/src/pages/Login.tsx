import { type FormEvent, useState } from "react";
import { api, deviceTimezone } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { User } from "../lib/types";

export default function Login() {
  const { setUser } = useAuth();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body =
        mode === "register" ? { name, email, password, timezone: deviceTimezone() } : { email, password };
      const data = await api<{ user: User }>(`/auth/${mode}`, { body });
      setUser(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-card">
        <div className="login-orb" aria-hidden />
        <h1 className="display">Zecond</h1>
        <p className="muted login-tagline">Tu segundo cerebro. Para no perder el rumbo cuando el día se pone ruidoso.</p>

        <form onSubmit={submit} className="stack">
          {mode === "register" && (
            <label className="field">
              <span>Cómo te llamás</span>
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" />
            </label>
          )}
          <label className="field">
            <span>Email</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </label>
          <label className="field">
            <span>Contraseña</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              minLength={8}
              required
            />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="btn btn-primary" disabled={busy}>
            {mode === "login" ? "Entrar" : "Crear cuenta"}
          </button>
        </form>

        <button className="link" onClick={() => setMode(mode === "login" ? "register" : "login")}>
          {mode === "login" ? "¿Primera vez? Creá tu cuenta" : "Ya tengo cuenta"}
        </button>
      </div>
    </div>
  );
}
