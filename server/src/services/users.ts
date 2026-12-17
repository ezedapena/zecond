/**
 * Usuarios: alta, búsqueda, zona horaria, API key de Claude y perfil (memoria).
 */
import { canRegister } from "../config";
import { nowIso, one, run } from "../db";
import { HttpError } from "../http";
import { decryptSecret, encryptSecret, hashPassword } from "../security";

export interface User {
  id: number;
  email: string;
  name: string;
  timezone: string;
  profile: string;
  hasClaudeKey: boolean;
}

interface UserRow {
  id: number;
  email: string;
  name: string;
  timezone: string;
  profile: string;
  anthropic_key_enc: string | null;
  password_hash: string;
}

const toUser = (row: UserRow): User => ({
  id: row.id,
  email: row.email,
  name: row.name,
  timezone: row.timezone,
  profile: row.profile,
  hasClaudeKey: Boolean(row.anthropic_key_enc),
});

export const PROFILE_MAX_CHARS = 4000;

export async function getUserById(id: number): Promise<User | undefined> {
  const row = await one<UserRow>("SELECT * FROM users WHERE id = $1", id);
  return row ? toUser(row) : undefined;
}

export async function getUserRowByEmail(email: string): Promise<UserRow | undefined> {
  return one<UserRow>("SELECT * FROM users WHERE email = $1", email.trim().toLowerCase());
}

export async function createUser(input: { email: string; password: string; name: string; timezone?: string }): Promise<User> {
  const email = input.email.trim().toLowerCase();
  // Zecond es de uso personal: solo los dueños (ZECOND_OWNER_EMAILS) pueden registrarse.
  if (!canRegister(email)) throw new HttpError(403, "El registro está cerrado: esta instalación de Zecond es de uso personal.");
  if (await getUserRowByEmail(email)) throw new HttpError(409, "Ya existe una cuenta con ese email");
  const row = await one<{ id: number }>(
    "INSERT INTO users (email, name, password_hash, timezone, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    email,
    input.name.trim(),
    await hashPassword(input.password),
    safeTimezone(input.timezone),
    nowIso(),
  );
  return (await getUserById(row!.id))!;
}

/** Valida un nombre de zona horaria IANA (ej. "America/Argentina/Buenos_Aires"). */
export function safeTimezone(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

export async function updateTimezone(userId: number, tz: string | undefined): Promise<string> {
  const timezone = safeTimezone(tz);
  await run("UPDATE users SET timezone = $1 WHERE id = $2", timezone, userId);
  return timezone;
}

export async function setClaudeKey(userId: number, apiKey: string | null): Promise<void> {
  await run("UPDATE users SET anthropic_key_enc = $1 WHERE id = $2", apiKey ? encryptSecret(apiKey) : null, userId);
}

export async function getClaudeKey(userId: number): Promise<string | null> {
  const row = await one<{ anthropic_key_enc: string | null }>("SELECT anthropic_key_enc FROM users WHERE id = $1", userId);
  if (!row?.anthropic_key_enc) return null;
  try {
    return decryptSecret(row.anthropic_key_enc);
  } catch {
    // Cambió APP_SECRET y ya no podemos descifrarla: el usuario tendrá que cargarla de nuevo.
    return null;
  }
}

export async function setProfile(userId: number, profile: string): Promise<string> {
  const clean = profile.trim().slice(0, PROFILE_MAX_CHARS);
  await run("UPDATE users SET profile = $1 WHERE id = $2", clean, userId);
  return clean;
}
