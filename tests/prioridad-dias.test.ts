import { beforeEach, describe, expect, it, vi } from "vitest";
import { diasSinRecursoHoy, prioridadComunidad, prioridadReporte, type ReporteParaPrioridad } from "@/contratos/prioridad";
import { BaseFalsa } from "./_base-falsa";

let base = new BaseFalsa();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ db: () => base }));
vi.mock("@/lib/tarjetas", () => ({ obtenerTarjeta: async () => null }));
const { confirmarEntrega } = await import("@/lib/bot/datos");
const { reportesPanel } = await import("@/lib/datos-publicos");

const AHORA = new Date("2026-12-18T12:00:00Z");
const hace = (d: number) => new Date(AHORA.getTime() - d * 86_400_000);
const rep = (o: Partial<ReporteParaPrioridad> = {}): ReporteParaPrioridad => ({
  id: "r", type: "agua", status: "confirmado", createdAt: hace(0), confirmedAt: hace(0), diasSinRecurso: 5, familias: 32, animales: null, ...o,
});

describe("los días sin agua o forraje siguen corriendo", () => {
  it("suma los días que pasaron desde el reporte", () => {
    expect(diasSinRecursoHoy(rep({ createdAt: hace(27) }), AHORA)).toBe(32);
    expect(diasSinRecursoHoy(rep({ type: "forraje", createdAt: hace(2) }), AHORA)).toBe(7);
  });
  it("si no los dijo: neutro al inicio, y los transcurridos cuando ya superan el neutro", () => {
    expect(diasSinRecursoHoy(rep({ diasSinRecurso: null, createdAt: hace(3) }), AHORA)).toBeNull();
    expect(diasSinRecursoHoy(rep({ diasSinRecurso: null, createdAt: hace(6) }), AHORA)).toBe(6);
  });
  it("en daños no se suma nada", () => {
    expect(diasSinRecursoHoy(rep({ type: "dano", diasSinRecurso: null, createdAt: hace(20) }), AHORA)).toBeNull();
  });
  it("Wila Qullu: 5 días dichos hace 27 días pasa de 64 a 77 puntos", () => {
    const r = rep({ createdAt: hace(27), confirmedAt: hace(27) }), com = { families: 32, animals: 1200 };
    expect(prioridadReporte({ ...r, type: "dano" }, com, AHORA).score).toBeCloseTo(64.1, 0);
    expect(prioridadReporte(r, com, AHORA).score).toBeCloseTo(77, 0);
    const c = prioridadComunidad([r], com, AHORA);
    expect(c.estado === "activa" && c.resultado.score).toBe(prioridadReporte(r, com, AHORA).score);
  });
});

describe("orden de los reportes en el panel", () => {
  it("primero lo que no llegó y luego por prioridad, aunque haya otros estados en medio", async () => {
    base = new BaseFalsa();
    const fila = (id: string, status: string, dias: number, llego?: boolean) => ({
      id, status, type: "agua", community_id: "c", confirmed_at: new Date().toISOString(), created_at: new Date().toISOString(), priority_score: 1,
      payload: { dias_sin_recurso: dias }, communities: { name: "X", families: 10, animals: 10 }, deliveries: llego === undefined ? [] : [{ confirmed_by_community: llego }],
    });
    base.tablas.reports = [fila("a", "confirmado", 1), fila("x", "atendido", 7), fila("b", "confirmado", 6), fila("y", "descartado", 2), fila("c", "confirmado", 3), fila("d", "confirmado", 0, false)];
    const r = await reportesPanel();
    expect(r.filter((x) => x.status === "confirmado").map((x) => x.id)).toEqual(["d", "b", "c", "a"]);
    expect(r.find((x) => x.id === "d")!.noLlego).toBe(true);
    expect(r.find((x) => x.id === "x")!.priority_score).toBe(1); // los atendidos conservan su puntaje guardado
  });
});

describe("«No llegó» vuelve a abrir el reporte", () => {
  beforeEach(() => {
    base = new BaseFalsa();
    base.tablas.reports = [{ id: "r1", status: "atendido", attended_at: "2026-12-10" }];
    base.tablas.deliveries = [{ id: "d1", community_id: "c1", report_id: "r1", confirmed_by_community: null }];
  });
  const reporte = () => base.t("reports")[0];

  it("no llegó: el reporte vuelve a confirmado", async () => {
    expect(await confirmarEntrega("d1", "c1", false)).toEqual({ ok: true, reabierto: true });
    expect(reporte()).toMatchObject({ status: "confirmado", attended_at: null });
  });
  it("llegó: sigue atendido; la segunda respuesta no cambia nada", async () => {
    expect(await confirmarEntrega("d1", "c1", true)).toEqual({ ok: true, reabierto: false });
    expect(await confirmarEntrega("d1", "c1", false)).toEqual({ ok: false, reabierto: false });
    expect(reporte().status).toBe("atendido");
  });
  it("si otra entrega llegó o está en espera, no se reabre", async () => {
    base.t("deliveries").push({ id: "d2", community_id: "c1", report_id: "r1", confirmed_by_community: null });
    expect((await confirmarEntrega("d1", "c1", false)).reabierto).toBe(false);
    expect(reporte().status).toBe("atendido");
    expect((await confirmarEntrega("d2", "c1", false)).reabierto).toBe(true);
  });
  it("otra comunidad no puede responder, y una entrega sin reporte no falla", async () => {
    expect((await confirmarEntrega("d1", "c2", false)).ok).toBe(false);
    base.t("deliveries")[0].report_id = null;
    expect(await confirmarEntrega("d1", "c1", false)).toEqual({ ok: true, reabierto: false });
  });
});
