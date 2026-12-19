import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SalidaBot } from "@/contratos/tipos";
import { BaseFalsa } from "./_base-falsa";

// Registro con muchas comunidades, botones de las plantillas y salida hacia una persona.
let base = new BaseFalsa();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ db: () => base }));
vi.mock("@/lib/gemini", () => ({ interpretarMensaje: vi.fn(), GeminiNoDisponible: class extends Error {} }));
vi.mock("@/lib/tarjetas", () => ({ obtenerTarjeta: async () => null, tarjetasEnviables: async () => [], salidaTarjeta: async () => null }));
const { procesarMensaje } = await import("@/lib/bot/procesar");

let n = 0;
const decir = (o: { texto?: string; botonId?: string }) =>
  procesarMensaje({ canal: "whatsapp", usuarioId: "591700", mensajeId: `m${++n}`, tipo: o.botonId ? "boton" : "texto", ...o });
const filas = (s: SalidaBot[]) => { const l = s[0]; if (l.tipo !== "lista") throw new Error(`no es lista: ${l.tipo}`); return l.filas; };
const suscriptor = () => base.t("subscribers")[0];
const NOMBRES = ["Kantuta Pampa", "Thola Pampa", ...Array.from({ length: 21 }, (_, i) => `Comunidad ${String(i + 1).padStart(2, "0")}`)];

beforeEach(() => {
  base = new BaseFalsa();
  base.tablas.communities = NOMBRES.map((name, i) => ({ id: `c${i}`, name, families: 10, animals: 10, is_test: false }));
  base.tablas.subscribers = [{ id: "s1", channel: "whatsapp", channel_user_id: "591700", estado: "esperando_comunidad", community_id: null, contexto: {}, activo: true }];
});

describe("elegir comunidad cuando hay más de 10", () => {
  it("se pueden recorrer todas por páginas, sin pasar de 10 filas", async () => {
    const vistas = new Set<string>();
    let lista = filas(await decir({ texto: "hola" }));
    for (let i = 0; i < 3; i++) {
      expect(lista.length).toBeLessThanOrEqual(10);
      for (const f of lista) if (f.id.startsWith("com:")) vistas.add(f.id);
      lista = filas(await decir({ botonId: lista.at(-1)!.id }));
    }
    expect(vistas.size).toBe(NOMBRES.length);
  });

  it("escribir un nombre que coincide con varias no adivina: las ofrece", async () => {
    expect(filas(await decir({ texto: "pampa" })).map((f) => f.titulo)).toEqual(["Kantuta Pampa", "Thola Pampa"]);
    expect(suscriptor().community_id).toBeNull();
    await decir({ texto: "thola" });
    expect(suscriptor()).toMatchObject({ community_id: "c1", estado: "listo" });
  });

  it("un saludo no registra a nadie: «hola» no es «Thola Pampa»", async () => {
    expect((await decir({ texto: "Hola" }))[0].tipo).toBe("lista");
    expect(suscriptor().community_id).toBeNull();
  });

  it("con 10 o menos la lista va entera, sin 'Ver más'", async () => {
    base.tablas.communities = base.t("communities").slice(0, 10);
    const l = filas(await decir({ texto: "hola" }));
    expect(l).toHaveLength(10);
    expect(l.every((f) => f.id.startsWith("com:"))).toBe(true);
  });
});

describe("botones de las plantillas de WhatsApp", () => {
  const ID = "0f0f0f0f-0000-4000-8000-000000000001";
  beforeEach(() => { Object.assign(suscriptor(), { estado: "listo", community_id: "c0" }); });

  it("'Ver qué hacer' trae la alerta aprobada con su audio, nunca un borrador", async () => {
    base.tablas.alerts = [{ id: ID, status: "enviada", message_text: "Aviso completo", audio_ogg_path: null, audio_mp3_path: "a.mp3" }];
    const r = await decir({ botonId: `alerta:${ID}` });
    expect(r.map((x) => x.tipo)).toEqual(["texto", "audio"]);
    base.t("alerts")[0].status = "borrador";
    expect((await decir({ botonId: `alerta:${ID}` }))[0]).toMatchObject({ texto: expect.stringContaining("ya no está disponible") });
  });

  it("'No recibir más' da de baja", async () => {
    await decir({ botonId: "baja" });
    expect(suscriptor()).toMatchObject({ activo: false, estado: "baja" });
  });

  it("PERSONA da el contacto configurado del municipio", async () => {
    vi.stubEnv("CONTACTO_MUNICIPIO", "Gestión de Riesgos, 5252525");
    expect(await decir({ texto: "Persona" })).toEqual([{ tipo: "texto", texto: "Para hablar con una persona: Gestión de Riesgos, 5252525." }]);
    vi.stubEnv("CONTACTO_MUNICIPIO", "");
    expect((await decir({ texto: "ayuda" }))[0]).toMatchObject({ texto: expect.stringContaining("gestión de riesgos") });
  });
});
