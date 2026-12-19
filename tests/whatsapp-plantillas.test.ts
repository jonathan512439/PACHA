import { beforeEach, describe, expect, it, vi } from "vitest";
import { BaseFalsa } from "./_base-falsa";

// WhatsApp oficial fuera de la ventana de 24 h: plantillas, estados de entrega y personas sin teléfono visible.
let base = new BaseFalsa();
const procesarMensaje = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ db: () => base }));
vi.mock("@/lib/bot/procesar", () => ({ procesarMensaje: (...a: unknown[]) => procesarMensaje(...a) }));
vi.mock("@/lib/gemini", () => ({ sintetizarVoz: vi.fn(), extraerAviso: vi.fn(), GeminiNoDisponible: class extends Error {} }));
vi.mock("@/lib/tarjetas", () => ({ obtenerTarjeta: async () => null }));

const { estadosDelWebhook, manejarMensaje, registrarEstadoAlerta } = await import("@/lib/canales/whatsapp");
const { enviarPorCanal } = await import("@/lib/canales/enviar");
const { enviarAlerta, plantillaDeAlerta } = await import("@/lib/alertas");
const { PLANTILLAS, cuerpoPlantilla, definicionPlantilla } = await import("@/lib/canales/plantillas");

const TEL = "59170000001", BSUID = "BO.1349120865530274";
const hace = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
let enviados: Record<string, unknown>[] = [];
const ALERTA = {
  id: "0f0f0f0f-0000-4000-8000-000000000001", status: "aprobada", station_id: "oruro-ciudad", bulletin_id: "b1", message_text: "Texto completo",
  audio_ogg_path: null, audio_mp3_path: "alertas/1.mp3", hazard: "sequia" as const, zona: "Altiplano Central",
  valid_from: "2026-12-14", valid_to: "2026-12-23", cita_evento: "Déficit hídrico severo:\nlluvias muy escasas",
};
const persona = (id: string, tel: string, horas: number) => ({
  id, channel: "whatsapp", channel_user_id: tel, last_inbound_at: hace(horas), activo: true, estado: "listo", "communities.station_id": "oruro-ciudad", contexto: {},
});

beforeEach(() => {
  base = new BaseFalsa();
  enviados = [];
  procesarMensaje.mockReset().mockResolvedValue([{ tipo: "texto", texto: "ok" }]);
  vi.stubEnv("WHATSAPP_TOKEN", "t"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "1"); vi.stubEnv("WHAPI_TOKEN", "");
  vi.stubGlobal("fetch", vi.fn(async (_u: string, o: { body: string }) => {
    const b = JSON.parse(o.body);
    if (b.status !== "read") enviados.push(b);
    return Response.json({ messages: [{ id: `wamid.${enviados.length}` }] });
  }));
});

describe("plantillas", () => {
  it.each(Object.entries(PLANTILLAS))("%s cumple las reglas de Meta", (tipo, p) => {
    expect(p.nombre).toMatch(/^[a-z0-9_]+$/);
    expect(p.cuerpo.length).toBeLessThanOrEqual(1024 - 400); // margen para las variables (cita de hasta 200)
    expect(p.cuerpo).not.toMatch(/^\s*\{\{|\}\}\s*$/);
    const vars = [...p.cuerpo.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(vars).toEqual(p.ejemplo.map((_, i) => i + 1));
    for (const b of p.botones) expect(b.length).toBeLessThanOrEqual(25);
    expect(definicionPlantilla(tipo as keyof typeof PLANTILLAS)).toMatchObject({ category: "UTILITY", language: "es" });
  });

  it("las variables van en una sola línea y exige todos los datos", () => {
    const c = cuerpoPlantilla(plantillaDeAlerta(ALERTA, false));
    expect(c.components[0].parameters[3]).toEqual({ type: "text", text: "Déficit hídrico severo: lluvias muy escasas" });
    expect(() => cuerpoPlantilla({ tipo: "aviso", variables: ["x"], botones: ["a", "b"] })).toThrow("faltan o sobran");
  });

  it("los botones caben en el límite del bot y un simulacro siempre lo dice", () => {
    const p = plantillaDeAlerta(ALERTA, true);
    for (const b of p.botones!) expect(b.length).toBeLessThanOrEqual(64);
    expect(p.variables[0]).toContain("SIMULACRO");
    expect(plantillaDeAlerta(ALERTA, false).variables[0]).toBe("sequía");
  });
});

describe("ventana de 24 horas", () => {
  const plantilla = plantillaDeAlerta(ALERTA, false);
  const salidas = [{ tipo: "texto" as const, texto: "Texto completo" }];

  it("escribió hace poco: recibe el contenido completo; hace más de un día o nunca: la plantilla", async () => {
    base.tablas.subscribers = [persona("s1", TEL, 2)];
    expect(await enviarPorCanal("whatsapp", TEL, salidas, plantilla)).toBe("wamid.1");
    expect(enviados[0]).toMatchObject({ type: "text", to: TEL });
    base.t("subscribers")[0].last_inbound_at = hace(30);
    await enviarPorCanal("whatsapp", TEL, salidas, plantilla);
    await enviarPorCanal("whatsapp", "59179999999", salidas, plantilla);
    expect(enviados.slice(1).map((e) => e.type)).toEqual(["template", "template"]);
    expect(enviados[1].template).toMatchObject({ name: PLANTILLAS.aviso.nombre, language: { code: "es" } });
  });

  it("una alerta sale por el medio que toca a cada persona, guarda el id y anota la entrega", async () => {
    base.tablas.alerts = [{ ...ALERTA }];
    base.tablas.bulletins = [{ id: "b1", is_example: false }];
    base.tablas.subscribers = [persona("s1", TEL, 1), persona("s2", "59170000002", 100)];
    expect(await enviarAlerta(ALERTA.id)).toMatchObject({ enviados: 2, fallidos: 0 });
    expect(enviados.map((e) => e.type).sort()).toEqual(["audio", "template", "text"]);
    const fila = base.t("alert_deliveries").find((d) => d.subscriber_id === "s2")!;
    expect(fila).toMatchObject({ status: "enviado", delivered_at: null });
    const id = fila.provider_message_id as string;

    await registrarEstadoAlerta({ id, status: "read", timestamp: "1797600000" });
    expect(fila.read_at).toBe(fila.delivered_at);
    const leido = fila.read_at;
    await registrarEstadoAlerta({ id, status: "delivered", timestamp: "1797600099" }); // llega tarde: no pisa nada
    expect(fila.delivered_at).toBe(leido);
  });

  it("si WhatsApp avisa después que falló, queda en fallido y se puede reintentar", async () => {
    base.tablas.alerts = [{ ...ALERTA }];
    base.tablas.bulletins = [{ id: "b1", is_example: false }];
    base.tablas.subscribers = [persona("s1", TEL, 100)];
    await enviarAlerta(ALERTA.id);
    const fila = base.t("alert_deliveries")[0];
    await registrarEstadoAlerta({ id: fila.provider_message_id as string, status: "failed", errors: [{ code: 131026, title: "Undeliverable" }] });
    expect(fila).toMatchObject({ status: "fallido", error: "WhatsApp 131026 Undeliverable" });
    expect(await enviarAlerta(ALERTA.id)).toMatchObject({ enviados: 1, yaEnviados: 0 });
    expect(fila.status).toBe("enviado");
  });

  it("sin la migración, la entrega se guarda igual (no se reenvía a quien ya la recibió)", async () => {
    base.tablas.alerts = [{ ...ALERTA }];
    base.tablas.bulletins = [{ id: "b1", is_example: false }];
    base.tablas.subscribers = [persona("s1", TEL, 1)];
    base.fallas.alert_deliveries = { message: "column provider_message_id does not exist" };
    await enviarAlerta(ALERTA.id);
    expect(base.t("alert_deliveries")[0].status).toBe("enviado");
    expect(await enviarAlerta(ALERTA.id)).toMatchObject({ enviados: 0, yaEnviados: 1 });
  });
});

describe("personas con nombre de usuario (Meta no manda el teléfono)", () => {
  const mensaje = (o: object) => ({ id: "wamid.x", type: "text", text: { body: "hola" }, ...o });

  it("recuerda el identificador y reconoce a la misma persona cuando ya no llega su teléfono", async () => {
    base.tablas.subscribers = [persona("s1", TEL, 1)];
    await manejarMensaje(mensaje({ from: TEL, from_user_id: BSUID }));
    expect(base.t("subscribers")[0].contexto).toEqual({ bsuid: BSUID });
    await manejarMensaje(mensaje({ from_user_id: BSUID }));
    expect(procesarMensaje.mock.calls.map((c) => c[0].usuarioId)).toEqual([TEL, TEL]);
  });

  it("si es nueva, se le responde por su identificador", async () => {
    await manejarMensaje(mensaje({ from_user_id: BSUID }));
    expect(procesarMensaje.mock.calls[0][0].usuarioId).toBe(BSUID);
    expect(enviados[0]).toMatchObject({ recipient: BSUID });
    expect(enviados[0]).not.toHaveProperty("to");
  });
});

it("el botón de una plantilla llega al bot con su id; los estados se leen todos", async () => {
  await manejarMensaje({ id: "w", from: TEL, type: "button", button: { payload: `alerta:${ALERTA.id}`, text: "Ver qué hacer" } });
  expect(procesarMensaje.mock.calls[0][0]).toMatchObject({ tipo: "boton", botonId: `alerta:${ALERTA.id}` });
  const w = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "1" }, statuses: [{ status: "read" }, { status: "failed" }] } }] }] };
  expect(estadosDelWebhook(w)).toHaveLength(2);
});
