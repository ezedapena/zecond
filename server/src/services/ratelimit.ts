/**
 * Límites de uso, guardados en la base.
 *
 * ¿Por qué no en memoria (un Map), como antes? En Netlify cada función puede
 * arrancar en una máquina distinta y con la memoria vacía: un contador en
 * memoria se reiniciaría todo el tiempo y no frenaría nada.
 *
 * Funciona por "ventana fija": la primera vez se crea el contador con una fecha
 * de vencimiento; cada intento suma 1; cuando vence, vuelve a empezar en 1.
 * Todo en UNA sentencia (INSERT ... ON CONFLICT DO UPDATE), así dos pedidos
 * simultáneos no pueden pisarse.
 */
import { one, run } from "../db";
import { HttpError } from "../http";

/**
 * Cuenta un intento para `key` y devuelve true si todavía está dentro del límite.
 * Ej.: hit("login-ip:203.0.113.7", 10, 60_000) -> máximo 10 por minuto.
 */
export async function hit(key: string, max: number, windowMs: number): Promise<boolean> {
  const now = new Date();
  const row = await one<{ count: number }>(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES ($1, 1, $2)
     ON CONFLICT (key) DO UPDATE SET
       count    = CASE WHEN rate_limits.reset_at <= $3 THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= $3 THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
     RETURNING count`,
    key,
    new Date(now.getTime() + windowMs).toISOString(),
    now.toISOString(),
  );
  // Limpieza ocasional de contadores vencidos (no hay un proceso de fondo que lo haga).
  if (Math.random() < 0.02) await run("DELETE FROM rate_limits WHERE reset_at <= $1", now.toISOString());
  return row!.count <= max;
}

/** Igual que hit(), pero corta la request con un 429 si se pasó del límite. */
export async function enforce(key: string, max: number, windowMs: number, message: string): Promise<void> {
  if (!(await hit(key, max, windowMs))) throw new HttpError(429, message);
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
