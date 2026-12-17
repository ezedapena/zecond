/**
 * Utilidades HTTP compartidas por las rutas (Hono).
 *
 * ¿Por qué Hono y no Express? Hono usa las clases estándar de la web (Request y
 * Response), las mismas que usan las funciones de Netlify. El mismo código corre
 * en Netlify y en tu máquina (con @hono/node-server), y las respuestas en
 * streaming funcionan igual en los dos lados.
 */
import type { Context as NetlifyContext } from "@netlify/functions";
import type { Context } from "hono";
import type { IncomingMessage } from "node:http";
import type { z } from "zod";
import type { User } from "./services/users";

/** Tipos del "entorno" de Hono: qué hay en c.env y qué guardamos con c.set(). */
export type AppEnv = {
  Bindings: {
    /** En Netlify: el contexto de la función (ip, geo...). */
    context?: NetlifyContext;
    /** En local (@hono/node-server): el request de Node. */
    incoming?: IncomingMessage;
  };
  Variables: { user: User };
};

export type Ctx = Context<AppEnv>;

/** Error con código HTTP: el manejador global lo convierte en respuesta JSON. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Lee el cuerpo JSON y lo valida contra un esquema zod; si falla, responde 400. */
export async function parseBody<S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, "El cuerpo del pedido tiene que ser JSON");
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new HttpError(400, first ? `${first.path.join(".") || "body"}: ${first.message}` : "Datos inválidos");
  }
  return result.data;
}

/** Lee un parámetro numérico de la URL (ej. /goals/:id). */
export function idParam(c: Ctx, name = "id"): number {
  const id = Number(c.req.param(name));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, `Parámetro ${name} inválido`);
  return id;
}

/** Devuelve el usuario autenticado (lo agrega el middleware requireAuth). */
export function currentUser(c: Ctx): User {
  const user = c.get("user");
  if (!user) throw new HttpError(401, "No autenticado");
  return user;
}

/**
 * IP de quien hace el pedido, para los límites de intentos. La sacamos de la
 * plataforma (Netlify o el socket de Node), nunca de un header como
 * X-Forwarded-For, que cualquiera puede inventar.
 */
export function clientIp(c: Ctx): string {
  return c.env?.context?.ip ?? c.env?.incoming?.socket?.remoteAddress ?? "desconocida";
}
