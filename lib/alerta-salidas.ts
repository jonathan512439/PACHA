import "server-only";
import type { SalidaBot } from "@/contratos/tipos";
import { db } from "@/lib/supabase";

type Contenido = { message_text: string; audio_ogg_path: string | null; audio_mp3_path: string | null };
const urlAudio = (ruta: string) => db().storage.from("audios").getPublicUrl(ruta).data.publicUrl;

/** Lo que recibe una persona: el texto aprobado y, si hay, su audio. */
export function salidasDeAlerta(a: Contenido): SalidaBot[] {
  const salidas: SalidaBot[] = [{ tipo: "texto", texto: a.message_text }];
  // Para mensajería, OGG/Opus si existe (audio pregenerado del demo); si no, el MP3 generado al aprobar:
  // WhatsApp (audio/mpeg) y Telegram (sendVoice) también aceptan MP3.
  const audio = a.audio_ogg_path ?? a.audio_mp3_path;
  if (audio) salidas.push({ tipo: "audio", oggUrl: urlAudio(audio), ...(a.audio_mp3_path ? { mp3Url: urlAudio(a.audio_mp3_path) } : {}) });
  return salidas;
}

/** Contenido completo de una alerta ya aprobada por una persona (botón "Ver qué hacer" de la plantilla). */
export async function salidasDeAlertaPorId(id: string): Promise<SalidaBot[] | null> {
  const { data, error } = await db().from("alerts").select("status, message_text, audio_ogg_path, audio_mp3_path").eq("id", id).maybeSingle();
  // "aprobada" también vale: el estado pasa a "enviada" recién cuando termina el envío a todos.
  if (error || !data || !["aprobada", "enviada"].includes(data.status as string)) return null;
  return salidasDeAlerta(data as Contenido);
}
