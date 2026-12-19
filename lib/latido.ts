import "server-only";
import { db } from "@/lib/supabase";

/*
 * Latido de la revisión del boletín: cuándo se revisó por última vez la página del Senamhi y cómo terminó.
 * Sirve para que el panel diga la verdad ("Última revisión: hace X") y avise si el cron dejó de correr.
 * Tabla `heartbeats` (migración 2026-12-18). Si aún no está aplicada, todo sigue funcionando sin este dato.
 */

const NOMBRE = "boletin_senamhi";
/** El boletín sale cada 10 días y Vercel revisa una vez al día: más de 26 h sin revisión es una falla. */
export const HORAS_SIN_REVISION = 26;

export type Latido = { ultima: string; ok: boolean; detalle: string | null; ultimaOk: string | null };

/** Nunca lanza: registrar el latido no puede romper la revisión. */
export async function anotarLatido(ok: boolean, detalle: string): Promise<void> {
  const ahora = new Date().toISOString();
  try {
    const { error } = await db().from("heartbeats").upsert(
      { name: NOMBRE, last_at: ahora, ok, detail: detalle.slice(0, 500), ...(ok ? { last_ok_at: ahora } : {}) },
      { onConflict: "name" },
    );
    if (error) console.warn("latido", error.message);
  } catch (e) { console.warn("latido", e); }
}

/** null si nunca se registró o si falta la migración. */
export async function leerLatido(): Promise<Latido | null> {
  const { data, error } = await db().from("heartbeats").select("last_at, ok, detail, last_ok_at").eq("name", NOMBRE).maybeSingle();
  if (error || !data) return null;
  return { ultima: data.last_at as string, ok: data.ok as boolean, detalle: data.detail as string | null, ultimaOk: data.last_ok_at as string | null };
}

export function revisionAtrasada(l: Latido, ahora = new Date()): boolean {
  return !l.ultimaOk || ahora.getTime() - new Date(l.ultimaOk).getTime() > HORAS_SIN_REVISION * 3_600_000;
}
