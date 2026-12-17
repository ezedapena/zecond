/**
 * Driver para Netlify Database (Postgres administrado por Netlify).
 *
 * `getDatabase()` lee la conexión de la variable NETLIFY_DB_URL, que Netlify
 * define sola. En las funciones (driver "serverless") usamos el cliente HTTP:
 * cada consulta es un pedido HTTP independiente, sin conexiones abiertas que se
 * rompan cuando la función se "congela" entre invocaciones.
 *
 * Por eso no usamos transacciones interactivas (BEGIN ... COMMIT): cuando algo
 * tiene que ser atómico, lo escribimos como UNA sola sentencia SQL (ver
 * appendMessages en services/conversations.ts).
 */
import { getDatabase } from "@netlify/database";
import type { Driver } from "./db";

interface Rows {
  rows: unknown[];
  rowCount: number | null;
}

export function createNetlifyDriver(): Driver {
  const db = getDatabase();

  if (db.driver === "serverless") {
    const http = db.httpClient;
    return {
      async query<T>(sql: string, params: unknown[]) {
        const r = (await http.query(sql, params, { fullResults: true })) as unknown as Rows;
        return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
      },
    };
  }

  // Driver "server" (pg.Pool): por ejemplo, si algún día corrés en Netlify Server.
  const pool = db.pool;
  return {
    async query<T>(sql: string, params: unknown[]) {
      const r = (await pool.query(sql, params)) as unknown as Rows;
      return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
    },
  };
}
