import { beforeEach, describe, expect, it, vi } from "vitest";
import { BaseFalsa } from "./_base-falsa";

// Revisión del boletín de punta a punta con una base en memoria: lo que falla se reintenta y nada se duplica.
let base = new BaseFalsa();
const extraerAviso = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ db: () => base }));
vi.mock("@/lib/gemini", () => ({ extraerAviso: (...a: unknown[]) => extraerAviso(...a), GeminiNoDisponible: class extends Error {} }));
vi.mock("@/lib/tarjetas", () => ({ obtenerTarjeta: async () => null }));
vi.mock("@/lib/canales/enviar", () => ({ contactoTecnica: () => null, enviarPorCanal: vi.fn() }));
const { buscarYProcesar } = await import("@/lib/boletin");
const { leerLatido, revisionAtrasada } = await import("@/lib/latido");

const PAGINA = `<a href="https://senamhi.gob.bo/../agromet/boletines_agrometeorologia/boletines_decenales/2026/DICIEMBRE/2 DECENA/1 BOLETíN ALTIPLANO 2026-12-2.pdf">x</a>`;
const SEQUIA = {
  encontrado: true, zona: "Altiplano Central", estacion: null, periodo_inicio: "2026-12-14", periodo_fin: "2026-12-23", fenomeno: "sequia",
  temp_minima_c: null, cita_evento: "Déficit hídrico severo: Lluvias muy escasas (0,7 a 5 mm en 10 días)",
  cita_riesgo: "MEDIO - ALTO Marchitez y pérdida de plántulas por balance hídrico negativo", riesgo: "alto", riesgo_helada: null, nivel_senamhi: null, confianza: 0.9,
};
const boletin = () => base.t("bulletins")[0];
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-18T15:00:00Z") });
  base = new BaseFalsa();
  extraerAviso.mockReset().mockResolvedValue({ datos: SEQUIA, origen: "gemini" });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).includes("agromet-decenal") ? new Response(PAGINA) : new Response("%PDF-1.7 x")));
});

describe("buscarYProcesar", () => {
  it("un boletín nuevo con sequía en riesgo alto deja UNA alerta en borrador", async () => {
    expect((await buscarYProcesar()).estado).toBe("alerta_creada");
    expect(base.t("alerts")).toHaveLength(1);
    expect(base.t("alerts")[0]).toMatchObject({ hazard: "sequia", risk_level: "alto", status: "borrador" });
    expect(boletin()).toMatchObject({ status: "procesado", error: null });
    expect((await buscarYProcesar()).estado).toBe("sin_novedad");
    expect(extraerAviso).toHaveBeenCalledTimes(1);
  });

  it("si la lectura falla, la siguiente revisión lo reintenta sobre la misma fila (antes se perdía)", async () => {
    extraerAviso.mockRejectedValueOnce(new Error("respuesta inválida"));
    expect((await buscarYProcesar()).estado).toBe("error");
    expect(boletin().status).toBe("error");
    expect((await buscarYProcesar()).estado).toBe("alerta_creada");
    expect(base.t("bulletins")).toHaveLength(1);
    expect(boletin()).toMatchObject({ status: "procesado", error: null });
  });

  it("si falla al guardar la alerta, el boletín no queda como procesado", async () => {
    base.fallas.alerts = { message: "caída" };
    expect((await buscarYProcesar()).estado).toBe("error");
    expect(boletin().status).toBe("error");
    expect((await buscarYProcesar()).estado).toBe("alerta_creada");
    expect(base.t("alerts")).toHaveLength(1);
  });

  it("retoma el que quedó a medias hace más de 10 minutos, pero no el que se está leyendo ahora", async () => {
    await buscarYProcesar();
    base.tablas.alerts = [];
    Object.assign(boletin(), { status: "descargado", processed_at: hace(3) });
    expect((await buscarYProcesar()).estado).toBe("sin_novedad");
    Object.assign(boletin(), { processed_at: hace(11) });
    expect((await buscarYProcesar()).estado).toBe("alerta_creada");
  });

  it("dos revisiones a la vez no crean dos alertas", async () => {
    extraerAviso.mockRejectedValueOnce(new Error("x"));
    await buscarYProcesar();
    boletin().processed_at = hace(30);
    const r = await Promise.all([buscarYProcesar(), buscarYProcesar()]);
    expect(r.map((x) => x.estado).sort()).toEqual(["alerta_creada", "sin_novedad"]);
    expect(base.t("alerts")).toHaveLength(1);
  });

  it("si ya había alerta viva de un intento anterior, no la duplica", async () => {
    await buscarYProcesar();
    boletin().status = "error";
    expect((await buscarYProcesar()).estado).toBe("sin_novedad");
    expect(base.t("alerts")).toHaveLength(1);
    expect(boletin().status).toBe("procesado");
  });

  it("volver a leer: crea la alerta que faltaba; con una alerta viva no hace nada", async () => {
    extraerAviso.mockResolvedValueOnce({ datos: { ...SEQUIA, cita_riesgo: null, riesgo: null }, origen: "gemini" });
    expect((await buscarYProcesar()).estado).toBe("sin_alerta");
    expect((await buscarYProcesar()).estado).toBe("sin_novedad");
    expect((await buscarYProcesar({ releer: true })).estado).toBe("alerta_creada");
    expect((await buscarYProcesar({ releer: true })).estado).toBe("sin_novedad");
    expect(base.t("alerts")).toHaveLength(1);
  });

  it("un PDF de un periodo viejo no prepara alerta: avisa, y se vuelve a mirar cada 6 horas", async () => {
    extraerAviso.mockResolvedValueOnce({ datos: { ...SEQUIA, periodo_inicio: "2026-10-04", periodo_fin: "2026-10-13" }, origen: "gemini" });
    expect(await buscarYProcesar()).toMatchObject({ estado: "error", error: "El PDF publicado es de un periodo que ya terminó (4 al 13 de octubre de 2026)." });
    expect(base.t("alerts")).toHaveLength(0);
    expect((await buscarYProcesar()).estado).toBe("sin_novedad");
    boletin().processed_at = hace(361); // el Senamhi ya corrigió el archivo
    expect((await buscarYProcesar()).estado).toBe("alerta_creada");
  });

  it("deja el latido: un fallo no borra la última revisión correcta", async () => {
    await buscarYProcesar();
    const ok = (await leerLatido())!;
    expect(ok).toMatchObject({ ok: true, detalle: "alerta_creada" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    await expect(buscarYProcesar()).rejects.toThrow("503");
    const mal = (await leerLatido())!;
    expect(mal.ok).toBe(false);
    expect(mal.ultimaOk).toBe(ok.ultimaOk);
    expect(revisionAtrasada(mal)).toBe(false);
    expect(revisionAtrasada({ ...mal, ultimaOk: hace(27 * 60) })).toBe(true);
  });

  it("sin la tabla del latido (migración pendiente) la revisión funciona igual", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    base.fallas.heartbeats = { message: "relation does not exist" };
    expect((await buscarYProcesar()).estado).toBe("alerta_creada");
  });
});
