/**
 * Autenticación con sesiones en base de datos + cookie httpOnly.
 *
 * Flujo:
 *  - Al hacer login generamos un token aleatorio, guardamos su hash en la tabla
 *    `sessions` y mandamos el token en una cookie httpOnly (JavaScript del
 *    navegador no puede leerla -> protege contra robo por XSS).
 *  - En cada request, el middleware `requireAuth` lee la cookie, busca la
 *    sesión y deja el usuario disponible con c.get("user").
 *
 * ¿Por qué no JWT? Las sesiones en base se pueden revocar al instante (logout
 * real) y son más fáciles de entender. Para esta escala no hay diferencia de costo.
 */
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { config } from "./config";
import { one, run } from "./db";
import { type AppEnv, type Ctx, HttpError } from "./http";
import { newToken, sha256 } from "./security";
import { getUserById } from "./services/users";

export const SESSION_COOKIE = "zecond_session";
const SESSION_DAYS = 30;

export async function startSession(c: Ctx, userId: number): Promise<void> {
  const token = newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await run("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", sha256(token), userId, expires.toISOString());
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax", // el navegador no la manda en POSTs desde otros sitios (mitiga CSRF)
    secure: !config.isLocal, // fuera de tu máquina, solo por HTTPS
    expires,
    path: "/",
  });
}

export async function endSession(c: Ctx): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await run("DELETE FROM sessions WHERE token_hash = $1", sha256(token));
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: !config.isLocal });
}

/** Middleware: exige sesión válida. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) throw new HttpError(401, "No autenticado");
  const session = await one<{ user_id: number; expires_at: string }>(
    "SELECT user_id, expires_at FROM sessions WHERE token_hash = $1",
    sha256(token),
  );
  if (!session || session.expires_at < new Date().toISOString()) throw new HttpError(401, "Sesión vencida");
  const user = await getUserById(session.user_id);
  if (!user) throw new HttpError(401, "Usuario inexistente");
  c.set("user", user);
  await next();
});

/**
 * Limpieza de sesiones vencidas. En Netlify no hay un proceso de fondo que la
 * haga cada tanto, así que la corremos en cada login (es una consulta indexada).
 */
export async function purgeExpiredSessions(): Promise<void> {
  await run("DELETE FROM sessions WHERE expires_at < $1", new Date().toISOString());
}
