import { describe, expect, it } from "vitest";
import { AvisoGemini, decidirAlerta, nivelAlertaDeAviso, recortarCita, riesgoDesdeCita } from "@/contratos/tipos";

const base = {
  encontrado: true, zona: "Altiplano Central", estacion: null, periodo_inicio: "2026-12-14", periodo_fin: "2026-12-23",
  temp_minima_c: null, cita_evento: "Déficit hídrico severo: Lluvias muy escasas", nivel_senamhi: null, confianza: 0.9,
};
const aviso = (o: Record<string, unknown>) => AvisoGemini.parse({ ...base, fenomeno: "sequia", cita_riesgo: null, ...o });

describe("riesgo de cualquier fenómeno desde la cita literal", () => {
  it("lee el formato de diciembre de 2026: el nivel en mayúsculas al inicio de la celda", () => {
    expect(riesgoDesdeCita("MEDIO - ALTO • Marchitez y pérdida de plántulas por balance hídrico negativo", "sequia")).toBe("alto");
    expect(riesgoDesdeCita("MEDIO – ALTO Déficit hídrico", "sequia")).toBe("alto");
    expect(riesgoDesdeCita("BAJO Sequía leve", "sequia")).toBe("bajo");
  });
  it("sigue leyendo el formato anterior", () => {
    expect(riesgoDesdeCita("Riesgo MEDIO por helada tardía")).toBe("medio");
    expect(riesgoDesdeCita("Riesgo MEDIO A ALTO por helada")).toBe("alto");
    expect(riesgoDesdeCita("Riesgo medio-alto por sequía", "sequia")).toBe("alto");
  });
  it("no toma la fila de otra amenaza ni palabras que no son un nivel", () => {
    expect(riesgoDesdeCita("Riesgo ALTO por viento", "sequia")).toBeNull();
    expect(riesgoDesdeCita("Riesgo ALTO por helada", "sequia")).toBeNull();
    expect(riesgoDesdeCita("bajo vigor por déficit hídrico", "sequia")).toBeNull();
    expect(riesgoDesdeCita("Alto consumo de agua por sequía", "sequia")).toBeNull();
    expect(riesgoDesdeCita("ALTOS valores de déficit hídrico", "sequia")).toBeNull();
    expect(riesgoDesdeCita("MEDIO déficit", "ninguno")).toBeNull();
  });
});

describe("decidirAlerta con sequía y nevada", () => {
  it("alerta con riesgo medio o alto (el boletín 14–23 dic salía «sin alerta»)", () => {
    const a = aviso({ cita_riesgo: "MEDIO - ALTO Marchitez y pérdida de plántulas por balance hídrico negativo", riesgo: "alto" });
    expect(decidirAlerta(a)).toMatchObject({ alertar: true, riesgo: "alto", motivo: "El boletín asigna riesgo alto de sequía." });
    expect(nivelAlertaDeAviso(a)).toBe("roja");
    expect(decidirAlerta(aviso({ fenomeno: "nevada", cita_riesgo: "Riesgo MEDIO por nevadas" })).alertar).toBe(true);
  });
  it("no alerta con riesgo bajo ni sin nivel", () => {
    expect(decidirAlerta(aviso({ cita_riesgo: "BAJO Sequía leve", riesgo: "bajo" })).alertar).toBe(false);
    expect(decidirAlerta(aviso({})).alertar).toBe(false);
  });
  it("la cita manda sobre el campo de Gemini, y si solo hay campo lo avisa", () => {
    expect(decidirAlerta(aviso({ cita_riesgo: "BAJO Sequía leve", riesgo: "alto" })).alertar).toBe(false);
    expect(decidirAlerta(aviso({ riesgo: "alto" })).motivo).toContain("comprobar en el PDF");
  });
  it("riesgo_helada (boletines guardados antes) solo vale para helada", () => {
    expect(decidirAlerta(aviso({ riesgo_helada: "alto" })).alertar).toBe(false);
    expect(decidirAlerta(aviso({ fenomeno: "helada", riesgo_helada: "alto" })).alertar).toBe(true);
  });
});

describe("recortarCita", () => {
  it("no toca las cortas y corta las largas en una palabra completa, hasta 200", () => {
    expect(recortarCita("Se prevén  heladas.\n")).toBe("Se prevén heladas.");
    const r = recortarCita("palabra ".repeat(60))!;
    expect(r.length).toBeLessThanOrEqual(200);
    expect(r.endsWith("palabra…")).toBe(true);
    expect(recortarCita("x".repeat(400))!.length).toBe(200);
    expect(recortarCita("  ")).toBeNull();
    expect(recortarCita(null)).toBeNull();
    expect(AvisoGemini.safeParse({ ...base, fenomeno: "sequia", cita_riesgo: r }).success).toBe(true);
  });
});
