/**
 * La API de Zecond: una app Hono con todas las rutas bajo /api.
 *
 * La usan dos "puntos de entrada":
 *  - netlify/functions/api.mts -> en Netlify, como función (una sola para toda la API).
 *  - server/src/dev.ts         -> en tu máquina, con un servidor Node.
 *
 * Este archivo no lee archivos ni abre puertos: solo arma la app. Así el mismo
 * código corre igual en los dos lados.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { secureHeaders } from "hono/secure-headers";
import { type AppEnv, HttpError } from "./http";
import { authRoutes } from "./routes/auth";
import { chatRoutes } from "./routes/chat";
import { goalsRoutes } from "./routes/goals";
import { journalRoutes } from "./routes/journal";
import { pushRoutes } from "./routes/push";
import { settingsRoutes } from "./routes/settings";

/**
 * Defensa extra contra CSRF (además de la cookie SameSite=Lax): un pedido que
 * cambia datos solo se acepta si viene de nuestra propia página. Los
 * navegadores siempre mandan el header Origin en esos pedidos.
 */
const sameOriginOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        // Origin "null" o inválido: no coincide con nada.
      }
      const allowed = new Set(
        [new URL(c.req.url).host, c.req.header("host"), process.env.URL && new URL(process.env.URL).host].filter(Boolean),
      );
      if (!allowed.has(originHost)) throw new HttpError(403, "Origen no permitido");
    }
  }
  await next();
});

export const app = new Hono<AppEnv>().basePath("/api");

// Cabeceras de seguridad (HSTS, nosniff, sin iframes de otros sitios, etc.).
// Las de las pantallas están en netlify.toml: allá no aplican a funciones.
app.use(secureHeaders({ xFrameOptions: "DENY", referrerPolicy: "same-origin" }));
// Nada de la API se guarda en cachés intermedias (son datos personales).
app.use(async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
});
// Ningún pedido legítimo pesa más de 100 KB.
app.use(bodyLimit({ maxSize: 100 * 1024, onError: (c) => c.json({ error: "El pedido es demasiado grande" }, 413) }));
app.use(sameOriginOnly);

app.get("/health", (c) => c.json({ ok: true }));
app.route("/auth", authRoutes);
app.route("/goals", goalsRoutes);
app.route("/chat", chatRoutes);
app.route("/settings", settingsRoutes);
app.route("/push", pushRoutes);
app.route("/journal", journalRoutes);

app.notFound((c) => c.json({ error: "Ruta inexistente" }, 404));

// Manejador global de errores: HttpError -> su código; el resto -> 500 sin detalles.
app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.message }, err.status as 400);
  }
  console.error("[server] error no controlado:", err);
  return c.json({ error: "Error interno del servidor" }, 500);
});
