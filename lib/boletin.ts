import "server-only";
import {
  AvisoGemini as AvisoGeminiEsquema,
  construirMensajeAlerta,
  decidirAlerta,
  rangoFechas,
  tarjetaParaAlerta,
  type AvisoGemini,
  type DecisionAlerta,
} from "@/contratos/tipos";
import { db } from "@/lib/supabase";
import { extraerAviso, GeminiNoDisponible } from "@/lib/gemini";
import { obtenerTarjeta } from "@/lib/tarjetas";
import { permitirBorrador, puedePublicarse } from "@/lib/tarjeta-publica";
import { contactoTecnica, enviarPorCanal } from "@/lib/canales/enviar";
import { urlApp } from "@/lib/url";
import { anotarLatido } from "@/lib/latido";
import { hoyBolivia } from "@/components/ui/formato";
export { urlApp };

/*
 * Boletín del Senamhi -> alerta en BORRADOR (nunca se envía sola: la aprueba una persona).
 *   1. buscarBoletinNuevo(): lee la página de boletines decenales y toma el enlace ALTIPLANO más reciente.
 *   2. procesarBoletin(): guarda el PDF, Gemini extrae (AvisoGemini), el CÓDIGO decide (decidirAlerta)
 *      y, si corresponde, crea la alerta con la plantilla y avisa a la técnica.
 * Las alertas de color del Senamhi viven en una app interna sin API documentada: NO se leen aquí.
 *   3. crearAlertaManual(): comunicado de última hora cargado por la técnica en el panel (texto literal + enlace
 *      oficial). No usa IA: el aviso se arma con los datos del formulario y sigue el mismo camino (borrador →
 *      aprobación → envío). Con "simulacro", el texto y el audio lo dicen.
 */

/** Los comunicados cargados a mano no tienen PDF: su pdf_path empieza con este prefijo (no existe en Storage). */
export const PREFIJO_MANUAL = "manual-texto/";
export const esComunicadoManual = (pdfPath: string | null | undefined) => !!pdfPath?.startsWith(PREFIJO_MANUAL);

const PAGINA_DECENALES = "https://senamhi.gob.bo/meteorologia/agromet-decenal";
const MESES = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
const PDF_MAX_BYTES = 20 * 1024 * 1024;

export type EnlaceBoletin = { url: string; anio: number; mes: number; decena: number; clave: string };

const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();

/**
 * Enlaces a boletines ALTIPLANO de la página del Senamhi.
 * Formato observado (sáb 21/11): .../boletines_decenales/2026/NOVIEMBRE/2 DECENA/1 BOLETíN ALTIPLANO 2026-11-2.pdf
 * (los hrefs traen "https://senamhi.gob.bo/../agromet/...": new URL lo normaliza y codifica espacios y tildes).
 */
export function enlacesAltiplano(html: string): EnlaceBoletin[] {
  const vistos = new Set<string>();
  const salida: EnlaceBoletin[] = [];
  for (const [, crudo] of html.matchAll(/href="([^"]+?\.pdf)"/gi)) {
    const href = crudo.replace(/&amp;/g, "&");
    if (!/ALTIPLANO/i.test(href)) continue;
    const m = sinTildes(decodeURIComponent(href)).match(/BOLETINES_DECENALES\/(\d{4})\/([A-Z]+)\/(\d)\s*DECENA\//);
    if (!m) continue;
    const mes = m[2] === "SETIEMBRE" ? 9 : MESES.indexOf(m[2]) + 1;
    if (mes < 1) continue;
    let url: string;
    try { url = new URL(href, PAGINA_DECENALES).href; } catch { continue; }
    if (vistos.has(url)) continue;
    vistos.add(url);
    const anio = Number(m[1]), decena = Number(m[3]);
    salida.push({ url, anio, mes, decena, clave: `altiplano-${anio}-${String(mes).padStart(2, "0")}-${decena}` });
  }
  return salida;
}

export const masReciente = (enlaces: EnlaceBoletin[]): EnlaceBoletin | null =>
  enlaces.reduce<EnlaceBoletin | null>((max, e) =>
    !max || e.anio * 1000 + e.mes * 10 + e.decena > max.anio * 1000 + max.mes * 10 + max.decena ? e : max, null);

/** El boletín ALTIPLANO más reciente publicado, o null si la página no tiene ninguno reconocible. */
export async function ultimoBoletinPublicado(): Promise<EnlaceBoletin | null> {
  const r = await fetch(PAGINA_DECENALES, { headers: { "user-agent": "PACHA-bot/1.0" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`Senamhi respondió HTTP ${r.status}`);
  return masReciente(enlacesAltiplano(await r.text()));
}

export async function descargarPdf(url: string): Promise<Uint8Array> {
  const r = await fetch(url, { headers: { "user-agent": "PACHA-bot/1.0" }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`Descarga del boletín falló: HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > PDF_MAX_BYTES) throw new Error("El PDF supera 20 MB");
  if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") throw new Error("El archivo descargado no es un PDF");
  return bytes;
}


const hoy = () => new Date().toISOString().slice(0, 10);

/** Estación de la alerta: el boletín habla por zona; hoy solo cubrimos Oruro (Altiplano Central). */
const estacionDe = (): string => "oruro-ciudad";

/** ¿Hay audio pregenerado para la alerta de este boletín? (bucket 'audios', carpeta alertas/<clave>.ogg|mp3) */
async function audiosPregenerados(clave: string): Promise<{ ogg: string | null; mp3: string | null }> {
  const { data } = await db().storage.from("audios").list("alertas", { search: clave });
  const nombres = new Set((data ?? []).map((f) => f.name));
  return { ogg: nombres.has(`${clave}.ogg`) ? `alertas/${clave}.ogg` : null, mp3: nombres.has(`${clave}.mp3`) ? `alertas/${clave}.mp3` : null };
}

/** Mensaje de la alerta (v2, por nivel) con la tarjeta de la regla, si ya es publicable. */
export async function mensajeDeAlerta(
  aviso: AvisoGemini,
  esEjemplo: boolean,
  opciones: { boletinUrl?: string | null; conAudio?: boolean; simulacro?: boolean; comunicado?: boolean } = {},
) {
  if (aviso.fenomeno === "ninguno") throw new Error("Sin fenómeno no hay alerta");
  const lessonId = tarjetaParaAlerta(aviso.fenomeno);
  const tarjeta = await obtenerTarjeta(lessonId);
  const publicable = !!tarjeta && puedePublicarse(tarjeta, permitirBorrador());
  return {
    texto: construirMensajeAlerta({ aviso, tarjeta: publicable ? tarjeta : null, boletinEsEjemplo: esEjemplo, ...opciones }),
    tarjeta: publicable ? tarjeta : null,
    lessonId: tarjeta ? lessonId : null, // la FK exige que exista
    publicable,
    lessonEsperada: lessonId,
  };
}

export type ResultadoBoletin =
  | { estado: "sin_novedad"; clave: string }
  | { estado: "error"; boletinId: string | null; error: string }
  | { estado: "sin_alerta"; boletinId: string; decision: DecisionAlerta; origen: string }
  | { estado: "alerta_creada"; boletinId: string; alertaId: string; decision: DecisionAlerta; origen: string; tecnicaNotificada: boolean; tarjetaLista: boolean };

/** Pipeline completo de un PDF ya descargado (también para la subida manual). */
export async function procesarBoletin(p: { pdf: Uint8Array; sourceUrl: string | null; clave: string; esEjemplo: boolean }): Promise<ResultadoBoletin> {
  const ruta = `${p.clave}.pdf`;
  const sub = await db().storage.from("boletines").upload(ruta, p.pdf, { contentType: "application/pdf", upsert: true });
  if (sub.error) return { estado: "error", boletinId: null, error: `Storage: ${sub.error.message}` };

  const ins = await db().from("bulletins")
    .insert({ region: "altiplano", source_url: p.sourceUrl, pdf_path: ruta, status: "descargado", is_example: p.esEjemplo })
    .select("id").single();
  if (ins.error?.code === "23505") return { estado: "sin_novedad", clave: p.clave }; // otro proceso lo tomó
  if (ins.error) return { estado: "error", boletinId: null, error: ins.error.message };
  const boletinId = ins.data.id as string;

  return leerYDecidir({ boletinId, pdf: p.pdf, sourceUrl: p.sourceUrl, clave: p.clave, esEjemplo: p.esEjemplo });
}

const PDF_VENCIDO = "El PDF publicado es de un periodo que ya terminó";
class PdfVencido extends Error {}

/** Una alerta en borrador, aprobada o enviada de ese boletín (las descartadas no cuentan). */
async function tieneAlertaViva(boletinId: string): Promise<boolean> {
  const { data, error } = await db().from("alerts").select("id").eq("bulletin_id", boletinId).neq("status", "descartada").limit(1);
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/**
 * Lee el PDF, decide y crea la alerta sobre una fila que ya existe en `bulletins`.
 * El boletín pasa a "procesado" SOLO al final: si algo falla en el camino queda en "error" y la próxima
 * revisión lo vuelve a intentar (el 7/12/2026 un boletín se perdió porque nadie lo reintentaba).
 */
async function leerYDecidir(p: { boletinId: string; pdf: Uint8Array; sourceUrl: string | null; clave: string; esEjemplo: boolean }): Promise<ResultadoBoletin> {
  const { boletinId } = p;
  const actualizar = async (cambios: Record<string, unknown>) => {
    const { error } = await db().from("bulletins").update({ processed_at: new Date().toISOString(), ...cambios }).eq("id", boletinId);
    if (error) throw new Error(`Boletín: ${error.message}`);
  };
  try {
    const { datos: aviso, origen } = await extraerAviso(p.pdf);
    // Pasó en diciembre de 2026: el enlace de la 1.ª decena de diciembre llevaba al boletín del 4 al 13 de OCTUBRE.
    // Queda en "error" (el panel lo avisa) y se vuelve a leer cada tanto por si el Senamhi corrige el archivo.
    if (!p.esEjemplo && aviso.periodo_fin && aviso.periodo_fin < hoyBolivia()) {
      throw new PdfVencido(`${PDF_VENCIDO} (${rangoFechas(aviso.periodo_inicio ?? aviso.periodo_fin, aviso.periodo_fin)}).`);
    }
    const leido = { extracted: aviso, period_start: aviso.periodo_inicio, period_end: aviso.periodo_fin };
    const listo = { ...leido, status: "procesado", error: null };
    const decision = decidirAlerta(aviso);
    if (!decision.alertar || aviso.fenomeno === "ninguno") {
      await actualizar(listo);
      return { estado: "sin_alerta", boletinId, decision, origen };
    }
    if (await tieneAlertaViva(boletinId)) { // un intento anterior alcanzó a crearla
      await actualizar(listo);
      return { estado: "sin_novedad", clave: p.clave };
    }
    const r = await crearAlertaDesdeAviso({ boletinId, aviso, decision, origen, esEjemplo: p.esEjemplo, sourceUrl: p.sourceUrl, clave: p.clave, avisarTecnica: true });
    await actualizar(r.estado === "error" ? { ...leido, status: "error", error: r.error } : listo);
    return r;
  } catch (e) {
    const error = e instanceof GeminiNoDisponible || e instanceof PdfVencido ? e.message : String(e);
    await db().from("bulletins").update({ status: "error", error, processed_at: new Date().toISOString() }).eq("id", boletinId);
    return { estado: "error", boletinId, error };
  }
}

/** Crea la alerta en BORRADOR para un aviso ya decidido (boletín o comunicado manual) y, si se pide, avisa a la técnica. */
async function crearAlertaDesdeAviso(p: {
  boletinId: string; aviso: AvisoGemini; decision: DecisionAlerta; origen: string;
  esEjemplo: boolean; sourceUrl: string | null; clave: string; avisarTecnica: boolean;
  comunicado?: boolean; simulacro?: boolean;
}): Promise<ResultadoBoletin> {
  const { boletinId, aviso, decision, origen } = p;
  if (aviso.fenomeno === "ninguno") return { estado: "sin_alerta", boletinId, decision, origen };
  const audios = await audiosPregenerados(p.clave);
  const m = await mensajeDeAlerta(aviso, p.esEjemplo, {
    boletinUrl: p.sourceUrl, conAudio: !!(audios.ogg || audios.mp3), comunicado: p.comunicado, simulacro: p.simulacro,
  });
  const alerta = await db().from("alerts").insert({
    bulletin_id: boletinId,
    station_id: estacionDe(),
    zona: aviso.zona,
    hazard: aviso.fenomeno,
    risk_level: decision.riesgo,
    senamhi_level: aviso.nivel_senamhi,
    min_temp_c: aviso.temp_minima_c,
    cita_evento: aviso.cita_evento,
    cita_riesgo: aviso.cita_riesgo,
    decision_reason: decision.motivo + (m.publicable ? "" : ` Falta la tarjeta ${m.lessonEsperada} publicable: no se puede aprobar todavía.`),
    valid_from: aviso.periodo_inicio ?? hoy(),
    valid_to: aviso.periodo_fin ?? aviso.periodo_inicio ?? hoy(),
    message_text: m.texto,
    lesson_id: m.lessonId,
    audio_ogg_path: audios.ogg,
    audio_mp3_path: audios.mp3,
    status: "borrador",
  }).select("id").single();
  if (alerta.error) return { estado: "error", boletinId, error: `Alerta: ${alerta.error.message}` };

  // Aviso a la técnica (si falla, la alerta igual queda en el panel).
  let tecnicaNotificada = false;
  const tecnica = p.avisarTecnica ? contactoTecnica() : null;
  if (tecnica) {
    const periodo = aviso.periodo_inicio && aviso.periodo_fin ? rangoFechas(aviso.periodo_inicio, aviso.periodo_fin) : "sin fecha";
    try {
      await enviarPorCanal(tecnica.canal, tecnica.id, [{ tipo: "texto", texto:
        `Nuevo boletín del Senamhi (${periodo}). ${decision.motivo}\nHay una alerta en borrador para revisar y aprobar: ${urlApp()}/panel/alertas` }],
        { tipo: "tecnica", variables: [periodo] });
      tecnicaNotificada = true;
    } catch (e) { console.error("aviso a la técnica", e); }
  }
  return { estado: "alerta_creada", boletinId, alertaId: alerta.data.id as string, decision, origen, tecnicaNotificada, tarjetaLista: m.publicable };
}

export type ComunicadoManual = {
  fenomeno: "helada" | "nevada" | "sequia";
  nivel: "amarillo" | "naranja" | "rojo";
  zona: string;
  desde: string;           // AAAA-MM-DD
  hasta: string;
  texto: string;           // copiado tal cual del comunicado oficial (máx. 200)
  enlace: string;          // comunicado oficial (Senamhi u otra institución)
  simulacro: boolean;
};

/** Comunicado de última hora cargado por la técnica: crea la alerta en borrador (sin IA, sin PDF). */
export async function crearAlertaManual(c: ComunicadoManual, usuario: string): Promise<ResultadoBoletin> {
  const aviso = AvisoGeminiEsquema.parse({
    encontrado: true, zona: c.zona, estacion: null, periodo_inicio: c.desde, periodo_fin: c.hasta, fenomeno: c.fenomeno,
    temp_minima_c: null, cita_evento: c.texto, cita_riesgo: null, riesgo_helada: null, nivel_senamhi: c.nivel, confianza: 1,
  });
  const decision = decidirAlerta(aviso);
  if (!decision.alertar) return { estado: "error", boletinId: null, error: decision.motivo };
  const clave = `${PREFIJO_MANUAL}${Date.now()}`;
  const ins = await db().from("bulletins").insert({
    region: "altiplano", source_url: c.enlace, pdf_path: clave, status: "procesado", is_example: c.simulacro,
    extracted: aviso, processed_at: new Date().toISOString(), period_start: c.desde, period_end: c.hasta,
  }).select("id").single();
  if (ins.error?.code === "23505") return { estado: "error", boletinId: null, error: "Ese enlace ya se usó en otra alerta. Revisa la lista de abajo." };
  if (ins.error) return { estado: "error", boletinId: null, error: ins.error.message };
  return crearAlertaDesdeAviso({
    boletinId: ins.data.id as string, aviso, origen: "manual", esEjemplo: c.simulacro, sourceUrl: c.enlace, clave, avisarTecnica: false,
    comunicado: true, simulacro: c.simulacro,
    decision: { ...decision, motivo: `Comunicado cargado a mano por ${usuario}${c.simulacro ? " (SIMULACRO)" : ""}. ${decision.motivo}` },
  });
}

/** Un boletín "descargado" hace más de esto quedó a medias (la función se cortó): se retoma. */
const MINUTOS_A_MEDIAS = 10;
/** Un PDF de un periodo viejo se vuelve a mirar cada 6 h, no en cada revisión. */
const MINUTOS_PDF_VENCIDO = 360;

/**
 * Busca el boletín más reciente y lo lee si es nuevo, si falló o si quedó a medias.
 * `releer`: lo lee otra vez aunque ya esté procesado, siempre que no tenga una alerta viva.
 */
async function revisar(releer: boolean): Promise<ResultadoBoletin & { url?: string }> {
  const ultimo = await ultimoBoletinPublicado();
  if (!ultimo) return { estado: "error", boletinId: null, error: "No se encontró ningún boletín ALTIPLANO en la página del Senamhi (¿cambió el formato?)" };
  const { url, clave } = ultimo;
  const sinNovedad = { estado: "sin_novedad", clave, url } as const;

  const { data: existente, error } = await db().from("bulletins")
    .select("id, status, error, is_example, processed_at, created_at").eq("source_url", url).maybeSingle();
  if (error) throw new Error(error.message);
  if (!existente) {
    const pdf = await descargarPdf(url);
    return { ...(await procesarBoletin({ pdf, sourceUrl: url, clave, esEjemplo: false })), url };
  }

  const boletinId = existente.id as string;
  const marca = existente.processed_at as string | null;
  const minutos = (Date.now() - new Date(marca ?? (existente.created_at as string)).getTime()) / 60_000;
  const vencido = (existente.error as string | null)?.startsWith(PDF_VENCIDO);
  const pendiente = existente.status === "error" ? !vencido || minutos > MINUTOS_PDF_VENCIDO
    : existente.status === "descargado" && minutos > MINUTOS_A_MEDIAS;
  const aPedido = releer && existente.status !== "descargado" && !(await tieneAlertaViva(boletinId));
  if (!pendiente && !aPedido) return sinNovedad;

  // Primero el PDF: si la descarga falla, la fila queda como estaba y se reintenta en la próxima revisión.
  const pdf = await descargarPdf(url);
  // Tomar la fila solo si nadie la tocó desde que se leyó (el cron y el botón pueden coincidir).
  const tomar = db().from("bulletins").update({ status: "descargado", error: null, processed_at: new Date().toISOString() })
    .eq("id", boletinId).eq("status", existente.status as string);
  const tomada = await (marca ? tomar.eq("processed_at", marca) : tomar.is("processed_at", null)).select("id");
  if (tomada.error) throw new Error(tomada.error.message);
  if ((tomada.data ?? []).length === 0) return sinNovedad;
  return { ...(await leerYDecidir({ boletinId, pdf, sourceUrl: url, clave, esEjemplo: existente.is_example === true })), url };
}

/** Lo que hacen el cron y el botón "Buscar boletín ahora" (o "Volver a leer"). Deja el latido para el panel. */
export async function buscarYProcesar({ releer = false }: { releer?: boolean } = {}): Promise<ResultadoBoletin & { url?: string }> {
  try {
    const r = await revisar(releer);
    await anotarLatido(r.estado !== "error", r.estado === "error" ? r.error : r.estado);
    return r;
  } catch (e) {
    await anotarLatido(false, String(e));
    throw e;
  }
}
