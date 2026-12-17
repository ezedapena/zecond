/**
 * /api/settings: conexión con Claude y perfil (memoria) del usuario.
 */
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../auth";
import { claudeClientFor, credentialSource, describeClaudeError, newClient, testClaudeKey } from "../claude/client";
import { canUseServerCredentials, config } from "../config";
import { type AppEnv, HttpError, currentUser, parseBody } from "../http";
import { countSubscriptions, vapidPublicKey } from "../push/webpush";
import { maskKey } from "../security";
import { HOUR, enforce } from "../services/ratelimit";
import { PROFILE_MAX_CHARS, type User, getClaudeKey, getUserById, setClaudeKey, setProfile } from "../services/users";

export const settingsRoutes = new Hono<AppEnv>();
settingsRoutes.use(requireAuth);

async function settingsFor(current: User) {
  const user = (await getUserById(current.id))!;
  const key = await getClaudeKey(user.id);
  const notifications = config.notifications.enabled;
  return {
    claude: {
      source: await credentialSource(user), // "user" | "server" | "none"
      keyHint: key ? maskKey(key) : null,
      model: config.claude.model,
      escalationModel: config.claude.escalationModel || null,
      effort: config.claude.effort,
      serverCredentialsAllowed: canUseServerCredentials(user.email),
    },
    push: {
      enabled: notifications,
      vapidPublicKey: notifications ? await vapidPublicKey() : null,
      devices: notifications ? await countSubscriptions(user.id) : 0,
    },
    limits: config.limits,
    profile: user.profile,
    profileMaxChars: PROFILE_MAX_CHARS,
  };
}

/** Probar una key llama a la API de Claude: lo limitamos para que no se abuse. */
const limitKeyTests = (userId: number) =>
  enforce(`key-test:${userId}`, 10, HOUR, "Demasiadas pruebas de credenciales, esperá un rato.");

settingsRoutes.get("/", async (c) => c.json(await settingsFor(currentUser(c))));

/** Guardar la API key: primero la probamos, y solo si funciona la guardamos cifrada. */
settingsRoutes.put("/claude-key", async (c) => {
  const user = currentUser(c);
  const { apiKey } = await parseBody(c, z.object({ apiKey: z.string().trim().min(20).max(300) }));
  await limitKeyTests(user.id);
  const test = await testClaudeKey(newClient(apiKey));
  if (!test.ok) throw new HttpError(400, test.error);
  await setClaudeKey(user.id, apiKey);
  return c.json({ ...(await settingsFor(user)), test });
});

settingsRoutes.delete("/claude-key", async (c) => {
  const user = currentUser(c);
  await setClaudeKey(user.id, null);
  return c.json(await settingsFor(user));
});

/** Probar las credenciales actuales (las del usuario o las del servidor). */
settingsRoutes.post("/claude-test", async (c) => {
  const user = currentUser(c);
  await limitKeyTests(user.id);
  let client;
  try {
    client = await claudeClientFor(user);
  } catch (err) {
    return c.json({ ok: false, error: describeClaudeError(err) });
  }
  if (!client) return c.json({ ok: false, error: "No hay credenciales configuradas." });
  return c.json(await testClaudeKey(client));
});

/** La persona puede ver y editar lo que Zecond recuerda de ella. */
settingsRoutes.put("/profile", async (c) => {
  const user = currentUser(c);
  const { profile } = await parseBody(c, z.object({ profile: z.string().max(PROFILE_MAX_CHARS) }));
  await setProfile(user.id, profile);
  return c.json(await settingsFor(user));
});
