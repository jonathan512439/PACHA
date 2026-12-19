// Plantillas de WhatsApp (Cloud API de Meta). Puro: lo usan el adaptador y `npm run whatsapp -- plantillas`.
//
// Por qué: WhatsApp solo deja escribir libremente durante las 24 h siguientes al último mensaje de la persona.
// Fuera de ese plazo hay que usar un texto aprobado antes por Meta. Cada plantilla es corta y trae un botón:
// al tocarlo la persona "escribe", se abre la ventana y el bot manda el contenido completo con su audio.
//
// Si se cambia un texto hay que volver a enviarlo a revisión con OTRO nombre (p. ej. pacha_aviso_clima_v2).
// Reglas de Meta: las variables no llevan saltos de línea y el cuerpo no puede empezar ni terminar con una variable.

export const IDIOMA_PLANTILLAS = "es";

export const PLANTILLAS = {
  aviso: {
    nombre: "pacha_aviso_clima_v1",
    cuerpo: "Aviso de {{1}} del Senamhi para {{2}}, del {{3}}.\n\nEl documento oficial dice: «{{4}}»\n\n" +
      "Recibes este mensaje porque te suscribiste a los avisos de PACHA. Toca el botón para leer el aviso completo, escucharlo y saber qué hacer.",
    ejemplo: ["helada", "Altiplano Central", "14 al 23 de noviembre de 2026", "Helada puntual y mínimas cercanas al punto de congelación"],
    botones: ["Ver qué hacer", "No recibir más"],
  },
  entrega: {
    nombre: "pacha_entrega_llego_v1",
    cuerpo: "Se registró una entrega para la comunidad {{1}}: {{2}}.\n\n¿Llegó? Tu respuesta queda en el tablero público de entregas.",
    ejemplo: ["Kantuta Pampa", "1 cisterna de agua"],
    botones: ["Sí, llegó", "No llegó"],
  },
  recomendacion: {
    nombre: "pacha_recomendacion_v1",
    cuerpo: "Tu comunidad reportó este problema: {{1}}.\n\nHay una recomendación verificada: «{{2}}». Toca el botón para recibirla con su audio.",
    ejemplo: ["Pozo o vertiente seca", "Cuida el agua que queda"],
    botones: ["Ver recomendación", "No recibir más"],
  },
  tecnica: {
    nombre: "pacha_revisar_alerta_v1",
    cuerpo: "Hay un documento nuevo del Senamhi ({{1}}) y una alerta en borrador que espera tu revisión. Entra al panel de PACHA para aprobarla o descartarla.",
    ejemplo: ["14 al 23 de noviembre de 2026"],
    botones: [],
  },
} as const satisfies Record<string, { nombre: string; cuerpo: string; ejemplo: readonly string[]; botones: readonly string[] }>;

export type TipoPlantilla = keyof typeof PLANTILLAS;

/** Un envío con plantilla: valores de {{1}}, {{2}}… y el id de botón del bot que devuelve cada botón. */
export type EnvioPlantilla = { tipo: TipoPlantilla; variables: string[]; botones?: string[] };

/** Cuerpo `template` para POST /{phone-number-id}/messages. */
export function cuerpoPlantilla({ tipo, variables, botones = [] }: EnvioPlantilla) {
  const p = PLANTILLAS[tipo];
  if (variables.length !== p.ejemplo.length || botones.length !== p.botones.length) throw new Error(`Plantilla ${p.nombre}: faltan o sobran datos`);
  return {
    name: p.nombre,
    language: { code: IDIOMA_PLANTILLAS },
    components: [
      { type: "body", parameters: variables.map((v) => ({ type: "text", text: v.replace(/\s+/g, " ").trim() || "—" })) },
      ...botones.map((payload, i) => ({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] })),
    ],
  };
}

/** Definición para crearla en Meta: POST /{waba-id}/message_templates. */
export function definicionPlantilla(tipo: TipoPlantilla) {
  const p = PLANTILLAS[tipo];
  return {
    name: p.nombre,
    language: IDIOMA_PLANTILLAS,
    category: "UTILITY",
    components: [
      { type: "BODY", text: p.cuerpo, example: { body_text: [[...p.ejemplo]] } },
      ...(p.botones.length ? [{ type: "BUTTONS", buttons: p.botones.map((text) => ({ type: "QUICK_REPLY", text })) }] : []),
    ],
  };
}
