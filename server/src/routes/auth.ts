/**
 * /api/auth: registro, login, logout y "quién soy".
 */
import { Hono } from "hono";
import { z } from "zod";
import { endSession, purgeExpiredSessions, requireAuth, startSession } from "../auth";
import { type AppEnv, HttpError, clientIp, currentUser, parseBody } from "../http";
import { verifyPassword } from "../security";
import { HOUR, MINUTE, enforce } from "../services/ratelimit";
import { createUser, getUserById, getUserRowByEmail } from "../services/users";

export const authRoutes = new Hono<AppEnv>();

const credentials = z.object({
  email: z.email("Email inválido").max(200),
  password: z.string().min(8, "La contraseña debe tener al menos 8 caracteres").max(200),
});

authRoutes.post("/register", async (c) => {
  await enforce(`register-ip:${clientIp(c)}`, 5, HOUR, "Demasiados intentos de registro, probá más tarde");
  const body = await parseBody(
    c,
    credentials.extend({ name: z.string().trim().max(80).default(""), timezone: z.string().max(64).optional() }),
  );
  const user = await createUser(body); // rechaza a quien no sea dueño (ZECOND_OWNER_EMAILS)
  await startSession(c, user.id);
  return c.json({ user }, 201);
});

authRoutes.post("/login", async (c) => {
  // Dos límites: por IP (frena a un atacante) y por cuenta (frena un ataque
  // repartido entre muchas IPs contra tu email).
  await enforce(`login-ip:${clientIp(c)}`, 10, MINUTE, "Demasiados intentos, esperá un minuto");
  const body = await parseBody(c, credentials);
  await enforce(`login-email:${body.email.trim().toLowerCase()}`, 10, 15 * MINUTE, "Demasiados intentos con esta cuenta, esperá 15 minutos");

  const row = await getUserRowByEmail(body.email);
  // Siempre verificamos (aunque no exista el email) y con el mismo mensaje de
  // error: ni el texto ni el tiempo de respuesta revelan qué emails tienen cuenta.
  const ok = await verifyPassword(body.password, row?.password_hash);
  if (!row || !ok) throw new HttpError(401, "Email o contraseña incorrectos");

  await purgeExpiredSessions();
  await startSession(c, row.id);
  return c.json({ user: await getUserById(row.id) });
});

authRoutes.post("/logout", async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

authRoutes.get("/me", requireAuth, (c) => c.json({ user: currentUser(c) }));
