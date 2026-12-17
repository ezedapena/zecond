/**
 * Driver local: PGlite, Postgres compilado a WebAssembly que corre dentro de
 * Node. No hay que instalar Postgres: los datos quedan en server/data/pglite.
 *
 * Al arrancar aplica las migraciones de netlify/database/migrations/ que falten,
 * igual que hace Netlify antes de cada deploy. Lleva la cuenta en su propia
 * tabla (zecond_local_migrations).
 *
 * Solo lo importa dev.ts: el código de PGlite nunca entra en la función de Netlify.
 */
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";
import type { Driver } from "./db";

export async function createLocalDriver(opts: { dataDir: string; migrationsDir: string }): Promise<Driver> {
  const dir = path.join(opts.dataDir, "pglite");
  fs.mkdirSync(dir, { recursive: true });
  const pg = await PGlite.create(dir);
  await migrate(pg, opts.migrationsDir);
  return {
    async query<T>(sql: string, params: unknown[]) {
      const r = await pg.query<T>(sql, params);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    },
  };
}

/** Migraciones: un archivo `<número>_<nombre>.sql` o una carpeta con `migration.sql`. */
function listMigrations(dir: string): { name: string; file: string }[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      if (entry.isFile() && entry.name.endsWith(".sql")) return { name: entry.name, file: path.join(dir, entry.name) };
      const nested = path.join(dir, entry.name, "migration.sql");
      if (entry.isDirectory() && fs.existsSync(nested)) return { name: entry.name, file: nested };
      return null;
    })
    .filter((m): m is { name: string; file: string } => m !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function migrate(pg: PGlite, dir: string): Promise<void> {
  await pg.exec("CREATE TABLE IF NOT EXISTS zecond_local_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set(
    (await pg.query<{ name: string }>("SELECT name FROM zecond_local_migrations")).rows.map((r) => r.name),
  );
  for (const m of listMigrations(dir)) {
    if (done.has(m.name)) continue;
    const sql = fs.readFileSync(m.file, "utf8");
    // Cada migración en una transacción: o se aplica entera o nada.
    await pg.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("INSERT INTO zecond_local_migrations (name, applied_at) VALUES ($1, $2)", [m.name, new Date().toISOString()]);
    });
    console.log(`[db] migración aplicada: ${m.name}`);
  }
}
