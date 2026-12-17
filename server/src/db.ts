/**
 * Base de datos: PostgreSQL.
 *
 *  - En Netlify: Netlify Database (Postgres administrado). Ver db-netlify.ts.
 *  - En tu máquina: PGlite, un Postgres completo que corre dentro de Node (sin
 *    instalar nada) y guarda los datos en server/data/pglite. Ver db-local.ts.
 *
 * El resto de la app no sabe cuál de los dos está usando: solo llama a `all`,
 * `one` y `run` con SQL de Postgres y parámetros numerados ($1, $2...). Los
 * parámetros SIEMPRE van aparte del texto SQL: así es imposible una inyección SQL.
 *
 * El esquema vive en netlify/database/migrations/ (un archivo .sql por cambio).
 */

export type Param = string | number | null | undefined;

/** Lo mínimo que necesitamos de un driver: ejecutar una consulta con parámetros. */
export interface Driver {
  query<T>(sql: string, params: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
}

let driver: Driver | undefined;

/** Lo llama dev.ts para usar PGlite en local. En Netlify no se llama. */
export function useDriver(d: Driver): void {
  driver = d;
}

async function getDriver(): Promise<Driver> {
  if (!driver) {
    // Import dinámico: el código de Netlify Database solo se carga en Netlify.
    const { createNetlifyDriver } = await import("./db-netlify");
    driver = createNetlifyDriver();
  }
  return driver;
}

const clean = (params: Param[]) => params.map((p) => (p === undefined ? null : p));

async function query<T>(sql: string, params: Param[]) {
  return (await getDriver()).query<T>(sql, clean(params));
}

/** Devuelve todas las filas. */
export async function all<T>(sql: string, ...params: Param[]): Promise<T[]> {
  return (await query<T>(sql, params)).rows;
}

/** Devuelve la primera fila o undefined. */
export async function one<T>(sql: string, ...params: Param[]): Promise<T | undefined> {
  return (await query<T>(sql, params)).rows[0];
}

/**
 * Ejecuta un INSERT/UPDATE/DELETE. `changes` = filas afectadas.
 * Para obtener el id de una fila nueva, usá `INSERT ... RETURNING id` con `one`.
 */
export async function run(sql: string, ...params: Param[]): Promise<{ changes: number }> {
  return { changes: (await query(sql, params)).rowCount };
}

export const nowIso = () => new Date().toISOString();
