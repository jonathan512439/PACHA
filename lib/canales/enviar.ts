import "server-only";
import type { Canal, SalidaBot } from "@/contratos/tipos";
import { enviarSalidasTelegram } from "@/lib/canales/telegram";
import { enviarSalidasWhatsApp } from "@/lib/canales/whatsapp";
import type { EnvioPlantilla } from "@/lib/canales/plantillas";
import { enviarSalidasWhapi, whapiActivo } from "@/lib/canales/whapi";

export class CanalSinEnvio extends Error {}

/**
 * Envía mensajes por iniciativa del sistema al canal de la persona.
 * El canal web (/probar) no tiene forma de recibir mensajes sin que la persona escriba: lanza CanalSinEnvio.
 * `plantilla`: lo que se manda por WhatsApp (Meta) si la persona no escribió en las últimas 24 h.
 * Devuelve el id del mensaje cuando el canal informa después la entrega (solo WhatsApp por Meta); si no, null.
 */
export async function enviarPorCanal(canal: Canal, usuarioId: string, salidas: SalidaBot[], plantilla?: EnvioPlantilla): Promise<string | null> {
  if (canal === "telegram") { await enviarSalidasTelegram(usuarioId, salidas); return null; }
  // Con WHAPI_TOKEN, WhatsApp sale por whapi.cloud (demo); si no, por la Cloud API de Meta.
  if (canal === "whatsapp" && whapiActivo()) { await enviarSalidasWhapi(usuarioId, salidas); return null; }
  if (canal === "whatsapp") return enviarSalidasWhatsApp(usuarioId, salidas, plantilla);
  throw new CanalSinEnvio("El canal web no recibe mensajes iniciados por el sistema");
}

/** TECNICA_CONTACTO = "telegram:<chat_id>" o "whatsapp:<número>". Devuelve null si no está configurado. */
export function contactoTecnica(): { canal: Canal; id: string } | null {
  const v = process.env.TECNICA_CONTACTO?.trim();
  const m = v?.match(/^(telegram|whatsapp):(.+)$/);
  return m ? { canal: m[1] as Canal, id: m[2].trim() } : null;
}
