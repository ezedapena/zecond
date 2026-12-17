/**
 * La API de Zecond en Netlify: UNA función que atiende todo /api/*.
 *
 * Netlify llama a esta función con un Request estándar y espera un Response.
 * Le pasamos el pedido a la app Hono (server/src/app.ts), que es la misma que
 * corre en tu máquina. El `context` de Netlify (ip, geo...) queda en c.env.context.
 *
 * Límites del plan gratuito: 60 s por pedido (las respuestas en streaming
 * también) y 1 GB de memoria. Ver docs/08-netlify.md.
 */
import type { Config, Context } from "@netlify/functions";
import { app } from "../../server/src/app";

export default (req: Request, context: Context) => app.fetch(req, { context });

export const config: Config = {
  path: ["/api", "/api/*"],
};
