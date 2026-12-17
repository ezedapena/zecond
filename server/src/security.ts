/**
 * Criptografía de la app, usando solo el módulo nativo `node:crypto`.
 *
 * 1. Contraseñas: scrypt (función de derivación lenta a propósito, resistente a
 *    fuerza bruta). Guardamos "scrypt$<salt>$<hash>", nunca la contraseña.
 *    Usamos la versión asíncrona: la sincrónica bloquearía el servidor entero
 *    durante cada intento de login.
 * 2. Tokens de sesión: 32 bytes aleatorios. En la base guardamos su SHA-256,
 *    así un robo de la base no permite secuestrar sesiones.
 * 3. API keys de Claude de cada usuario: cifradas con AES-256-GCM (cifrado
 *    autenticado) usando una clave derivada de APP_SECRET.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config";

const scrypt = promisify(crypto.scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

// ---------------------------------------------------------------------------
// Contraseñas
// ---------------------------------------------------------------------------

const SCRYPT_KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

/**
 * Hash con el que comparamos cuando el email no existe: así el login tarda lo
 * mismo exista o no la cuenta, y el tiempo de respuesta no revela qué emails hay.
 */
const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(SCRYPT_KEYLEN).toString("base64")}`;

export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [scheme, saltB64, hashB64] = (stored ?? DUMMY_HASH).split("$");
  if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  if (stored === undefined) return false;
  // timingSafeEqual evita filtrar información por el tiempo de comparación.
  return crypto.timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export const newToken = () => crypto.randomBytes(32).toString("base64url");
export const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

// ---------------------------------------------------------------------------
// Cifrado de secretos (API keys)
// ---------------------------------------------------------------------------

/**
 * APP_SECRET: fuera de tu máquina es obligatorio (en Netlify, como variable de
 * entorno). En local, si falta, generamos uno y lo guardamos en
 * server/data/app-secret.txt para que las keys cifradas sigan siendo legibles
 * entre reinicios.
 */
function resolveAppSecret(): string {
  if (config.appSecret) return config.appSecret;
  if (!config.isLocal) {
    throw new Error("Falta APP_SECRET. Generalo con: node -e \"console.log(crypto.randomBytes(32).toString('hex'))\"");
  }
  const file = path.join(config.dataDir, "app-secret.txt");
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const secret = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  console.log("[security] APP_SECRET no definido: generé uno de desarrollo en", file);
  return secret;
}

// Clave de 32 bytes específica para este uso (HKDF). Se calcula la primera vez
// que hace falta: así, si falta APP_SECRET, el error es claro y no rompe la
// función entera al arrancar.
let cachedKey: Buffer | undefined;
function encryptionKey(): Buffer {
  cachedKey ??= Buffer.from(crypto.hkdfSync("sha256", resolveAppSecret(), "zecond", "api-key-encryption", 32));
  return cachedKey;
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12); // GCM usa IV de 12 bytes, nunca repetido
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag(); // detecta cualquier manipulación del cifrado
  return ["v1", iv.toString("base64"), tag.toString("base64"), data.toString("base64")].join(":");
}

export function decryptSecret(payload: string): string {
  const [version, ivB64, tagB64, dataB64] = payload.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || !dataB64) throw new Error("Formato de secreto inválido");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

/** "sk-ant-api03-abc...xyz" -> "sk-ant-…wxyz" para mostrar sin revelar. */
export function maskKey(key: string): string {
  return key.length <= 12 ? "…" : `${key.slice(0, 7)}…${key.slice(-4)}`;
}
