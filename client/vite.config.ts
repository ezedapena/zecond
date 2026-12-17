import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// En desarrollo, Vite sirve la app en :5173 y reenvía todo lo que empiece con
// /api al servidor Node (por defecto en :3001). Así el navegador ve un solo
// origen (las cookies de sesión funcionan sin configurar CORS).
export default defineConfig(({ mode }) => {
  // Leemos ZECOND_PORT del .env de la raíz del repo, el mismo que usa el servidor.
  const env = loadEnv(mode, "..", "ZECOND_");
  const apiPort = process.env.ZECOND_PORT || env.ZECOND_PORT || "3001";
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        "/api": { target: `http://localhost:${apiPort}`, changeOrigin: false },
      },
    },
  };
});
