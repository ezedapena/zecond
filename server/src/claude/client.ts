/**
 * Cómo obtenemos un cliente de Claude para cada usuario.
 *
 * Modelo "trae tu propia key" (BYOK): cada usuario pega su API key de la
 * Claude Console en Ajustes; la guardamos cifrada y creamos un cliente con ella.
 * Así cada uno paga su propio uso y Zecond no intermedia facturación.
 *
 * Además está el modo "credenciales del servidor": si la persona no cargó key,
 * usamos `new Anthropic()` sin argumentos, que resuelve credenciales solo, en
 * este orden: ANTHROPIC_API_KEY -> ANTHROPIC_AUTH_TOKEN -> perfil de `ant auth login`.
 *
 * SEGURIDAD: las credenciales del servidor son TU saldo. Solo las pueden usar
 * los dueños (ZECOND_OWNER_EMAILS); ver canUseServerCredentials en config.ts.
 */
import Anthropic from "@anthropic-ai/sdk";
import { canUseServerCredentials, config } from "../config";
import { type User, getClaudeKey } from "../services/users";

export type CredentialSource = "user" | "server" | "none";

export async function credentialSource(user: User): Promise<CredentialSource> {
  if (await getClaudeKey(user.id)) return "user";
  return canUseServerCredentials(user.email) ? "server" : "none";
}

/** Devuelve un cliente listo para usar, o null si la persona no tiene credenciales. */
export async function claudeClientFor(user: User): Promise<Anthropic | null> {
  const apiKey = await getClaudeKey(user.id);
  if (apiKey) return newClient(apiKey);
  if (canUseServerCredentials(user.email)) return newClient();
  return null;
}

/**
 * - Con apiKey: usa esa key (la del usuario).
 * - Sin apiKey: el SDK busca credenciales en el entorno del servidor.
 * - maxRetries: el SDK reintenta solo los errores transitorios (429, 5xx, red).
 * - baseURL explícita: ver config.claude.baseURL.
 */
export function newClient(apiKey?: string): Anthropic {
  return new Anthropic({ ...(apiKey ? { apiKey } : {}), baseURL: config.claude.baseURL, maxRetries: 2 });
}

/**
 * Verifica credenciales con una llamada gratuita (no consume tokens):
 * pedir los datos del modelo que vamos a usar.
 */
export async function testClaudeKey(client: Anthropic): Promise<{ ok: true; model: string } | { ok: false; error: string }> {
  try {
    const model = await client.models.retrieve(config.claude.model);
    return { ok: true, model: model.display_name ?? model.id };
  } catch (err) {
    return { ok: false, error: describeClaudeError(err) };
  }
}

/**
 * Traduce los errores tipados del SDK a mensajes para la persona.
 * Regla: chequear de la clase más específica a la más general, nunca comparar
 * strings del mensaje de error.
 */
export function describeClaudeError(err: unknown): string {
  // Sin key y sin credenciales en el entorno: el SDK no sabe cómo autenticarse.
  if (err instanceof Anthropic.CredentialsError) {
    return "No hay credenciales de Claude: cargá tu API key en Ajustes (o, en el servidor, definí ANTHROPIC_API_KEY; en local también sirve `ant auth login`).";
  }
  if (err instanceof Anthropic.AuthenticationError) return "La API key de Claude no es válida (401). Revisala en Ajustes.";
  if (err instanceof Anthropic.PaymentRequiredError) return "La cuenta de Claude no tiene crédito disponible (402). Cargalo en la Claude Console.";
  if (err instanceof Anthropic.PermissionDeniedError) return "Tu cuenta de Claude no tiene permiso para este modelo (403).";
  if (err instanceof Anthropic.NotFoundError) return `El modelo ${config.claude.model} no está disponible para tu cuenta (404).`;
  if (err instanceof Anthropic.RateLimitError) return "Claude está limitando las requests (429). Probá de nuevo en un momento.";
  if (err instanceof Anthropic.BadRequestError) return `Claude rechazó la request (400): ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "No se pudo conectar con Claude. ¿Hay internet?";
  if (err instanceof Anthropic.APIError) return `Error de la API de Claude (${err.status ?? "?"}): ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}
