/**
 * Servidor LOCAL de Zecond (`npm run dev`). En Netlify no se usa: allá la API
 * corre como función (netlify/functions/api.mts).
 *
 * Imita lo que hace Netlify:
 *  - /api/*  -> la app Hono (app.ts), igual que la función.
 *  - el resto -> la app React compilada (client/dist), si existe. En desarrollo
 *    las pantallas las sirve Vite en :5173 y reenvía /api acá.
 *
 * La base es PGlite (Postgres dentro de Node) en server/data/pglite.
 *
 * Los imports son dinámicos a propósito: primero cargamos el .env y marcamos
 * ZECOND_LOCAL, y recién después config.ts lee las variables.
 */
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

try {
  process.loadEnvFile(path.join(ROOT, ".env")); // nativo de Node >= 21.7
} catch {
  // No hay .env: seguimos con los valores por defecto.
}
process.env.ZECOND_LOCAL = "1";
process.env.DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR ?? "server/data");

const { config } = await import("./config");
const { useDriver } = await import("./db");
const { createLocalDriver } = await import("./db-local");
useDriver(
  await createLocalDriver({
    dataDir: config.dataDir,
    migrationsDir: path.join(ROOT, "netlify", "database", "migrations"),
  }),
);
const { app } = await import("./app");

// Las pantallas compiladas (lo mismo que publica Netlify), con las mismas
// cabeceras de seguridad que define netlify.toml.
const site = new Hono();
const clientDist = path.join(ROOT, "client", "dist");
if (fs.existsSync(clientDist)) {
  const root = path.relative(process.cwd(), clientDist);
  site.use("*", async (c, next) => {
    await next();
    c.res.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
        "manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    c.res.headers.set("X-Frame-Options", "DENY");
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  });
  site.use("*", serveStatic({ root }));
  site.get("*", serveStatic({ path: path.join(root, "index.html") })); // ruteo de React
}

serve(
  {
    fetch: (req, env) => (new URL(req.url).pathname.startsWith("/api") ? app.fetch(req, env) : site.fetch(req, env)),
    port: config.port,
  },
  () => {
    const owners = config.ownerEmails.length ? config.ownerEmails.join(", ") : "(ninguno: registro abierto solo en local)";
    console.log(`[server] Zecond API local en http://localhost:${config.port}`);
    console.log(`[server] Modelo: ${config.claude.model} · effort: ${config.claude.effort} · dueños: ${owners}`);
    console.log(`[server] Notificaciones: ${config.notifications.enabled ? "activadas" : "apagadas"}`);
  },
);

if (config.notifications.enabled) {
  const { startScheduler } = await import("./push/scheduler");
  startScheduler();
}
