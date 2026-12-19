// WhatsApp oficial (Cloud API de Meta), desde la terminal del equipo:
//   npm run whatsapp -- revisar      Solo lee: dice si el número, la cuenta, el webhook y las plantillas están listos.
//   npm run whatsapp -- plantillas   Envía a revisión de Meta las plantillas que falten (lib/canales/plantillas.ts).
//   npm run whatsapp -- suscribir    Conecta la app a la cuenta de WhatsApp (sin esto no llegan los mensajes).
// Variables (.env): WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID. Nunca imprime el token.
import { cargarEntorno, falla } from "./_comun";
import { PLANTILLAS, definicionPlantilla, type TipoPlantilla } from "../lib/canales/plantillas";

cargarEntorno();
const env = (k: string) => process.env[k]?.trim() || falla(`Falta ${k} en .env`);
const GRAPH = `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION?.trim() || "v23.0"}`;

type Respuesta = Record<string, unknown> & { error?: { code?: number; message?: string; error_user_msg?: string } };
async function graph(ruta: string, cuerpo?: unknown): Promise<Respuesta> {
  const r = await fetch(`${GRAPH}/${ruta}`, {
    method: cuerpo === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${env("WHATSAPP_TOKEN")}`, "content-type": "application/json" },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(20_000),
  });
  return (await r.json().catch(() => ({ error: { code: r.status, message: "respuesta ilegible" } }))) as Respuesta;
}
const motivo = (r: Respuesta) => `${r.error?.code ?? ""} ${r.error?.error_user_msg ?? r.error?.message ?? ""}`.trim();
const linea = (ok: boolean, t: string) => console.log(`${ok ? "✔" : "✖"} ${t}`);

type Remota = { name: string; status: string; category: string; rejected_reason?: string };
async function plantillasRemotas(): Promise<Map<string, Remota>> {
  const r = await graph(`${env("WHATSAPP_WABA_ID")}/message_templates?fields=name,status,category,rejected_reason&limit=200`);
  if (r.error) falla(`No se pudieron leer las plantillas: ${motivo(r)}`);
  return new Map((r.data as Remota[]).map((p) => [p.name, p]));
}

type Salud = {
  can_send_message?: string;
  entities?: { entity_type: string; can_send_message?: string; errors?: { error_code: number; error_description: string; possible_solution?: string }[] }[];
};

async function revisar() {
  const num = await graph(`${env("WHATSAPP_PHONE_NUMBER_ID")}?fields=display_phone_number,verified_name,name_status,quality_rating,health_status`);
  if (num.error) linea(false, `Número: ${motivo(num)}${num.error.code === 190 ? " → el token venció o no es válido" : ""}`);
  else {
    const salud = (num.health_status as Salud) ?? {};
    linea(true, `Número: ${num.display_phone_number} · nombre «${num.verified_name}» (${num.name_status}) · calidad ${num.quality_rating}`);
    linea(salud.can_send_message === "AVAILABLE", `Puede enviar: ${salud.can_send_message ?? "sin dato"}`);
    // Solo lo que impide enviar (Meta también lista avisos de llamadas SIP, que PACHA no usa).
    for (const e of (salud.entities ?? []).filter((x) => x.can_send_message !== "AVAILABLE"))
      for (const x of e.errors ?? []) console.log(`    ${e.entity_type} ${x.error_code}: ${x.error_description}\n      → ${x.possible_solution ?? ""}`);
  }
  const limite = await graph(`${env("WHATSAPP_PHONE_NUMBER_ID")}?fields=whatsapp_business_manager_messaging_limit`);
  if (!limite.error) console.log(`  Límite de personas por día fuera de la ventana de 24 h: ${limite.whatsapp_business_manager_messaging_limit ?? "sin dato"}`);

  const apps = await graph(`${env("WHATSAPP_WABA_ID")}/subscribed_apps`);
  if (apps.error) return linea(false, `Cuenta de WhatsApp: ${motivo(apps)}`);
  const nombres = (apps.data as { whatsapp_business_api_data?: { name?: string } }[]).map((a) => a.whatsapp_business_api_data?.name ?? "?");
  linea(nombres.length > 0, `Apps conectadas al webhook: ${nombres.join(", ") || "ninguna → npm run whatsapp -- suscribir"}`);

  const precio = await graph(`${env("WHATSAPP_WABA_ID")}?fields=service_pricing_policy_info`);
  if (!precio.error) console.log(`  Tarifa de las respuestas: ${JSON.stringify(precio.service_pricing_policy_info ?? "sin dato")} (PAID_EXEMPT = gratis para gobiernos y ONG)`);

  const remotas = await plantillasRemotas();
  for (const { nombre } of Object.values(PLANTILLAS)) {
    const p = remotas.get(nombre);
    const rechazo = p?.rejected_reason && p.rejected_reason !== "NONE" ? ` · ${p.rejected_reason}` : "";
    linea(p?.status === "APPROVED" && p.category === "UTILITY",
      `Plantilla ${nombre}: ${p ? `${p.status} · ${p.category}${rechazo}` : "no existe → npm run whatsapp -- plantillas"}`);
  }
}

async function plantillas() {
  const remotas = await plantillasRemotas();
  for (const tipo of Object.keys(PLANTILLAS) as TipoPlantilla[]) {
    const { nombre } = PLANTILLAS[tipo];
    const ya = remotas.get(nombre);
    if (ya) { console.log(`= ${nombre}: ya existe (${ya.status})`); continue; }
    const r = await graph(`${env("WHATSAPP_WABA_ID")}/message_templates`, definicionPlantilla(tipo));
    linea(!r.error, `${nombre}: ${r.error ? motivo(r) : `${r.status} · ${r.category}`}`);
  }
  console.log("\nLa revisión puede tardar hasta 24 horas. Comprobar con: npm run whatsapp -- revisar");
}

async function suscribir() {
  const r = await graph(`${env("WHATSAPP_WABA_ID")}/subscribed_apps`, {});
  linea(!r.error, r.error ? motivo(r) : "La app recibe los mensajes de esta cuenta de WhatsApp");
}

const ordenes: Record<string, () => Promise<void>> = { revisar, plantillas, suscribir };
const orden = ordenes[process.argv[2] ?? ""] ?? falla("Uso: npm run whatsapp -- revisar | plantillas | suscribir");
orden().catch((e) => falla(e instanceof Error ? e.message : String(e)));
