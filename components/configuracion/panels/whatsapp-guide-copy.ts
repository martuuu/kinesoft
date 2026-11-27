/**
 * [GA-GO-WAG] (GO-A5, salida a prod) · Copy del instructivo «Cómo configurar WhatsApp» de Configuración, pestaña
 * WhatsApp (variante `clinic`) y de «Mi WhatsApp» (variante `own`). Módulo puro: lo arma `whatsappGuide()` y lo pinta
 * `whatsapp-guide.tsx`; el test lo lee entero para cuidar el vocabulario.
 *
 * Por qué existe: el primer alta real con Meta dejó claro que la ventana de Meta no explica qué elegir, y que lo que más
 * falla pasa ANTES (número ya usado en otra cuenta, número en el WhatsApp común) o DESPUÉS (plantillas en revisión, sin
 * medio de pago, la app del celular sin abrir en coexistencia). La base es la guía del consultorio redactada para Meta,
 * revisada contra el código:
 *   - los rótulos citados son los reales (`WA_U1_COPY`, `MY_WA_COPY`, `WA2_PANEL_COPY`, `WA_ACCOUNT_STATUS_LABEL`:
 *     ACTIVE = «Conectado», `WA_TEMPLATE_STATUS_LABEL`: «En revisión de Meta» / «Aprobada»);
 *   - la UI no muestra un contador «Plantillas 7/7»: lista las 7 plantillas (`lib/whatsapp/templates.ts`) con su estado,
 *     así que se dice eso. «Mi WhatsApp» no tiene esa lista ni el botón «Abrir WhatsApp Manager»: la variante propia no
 *     los nombra;
 *   - la casilla de coexistencia solo aparece con `coexistenceAvailable` (o si la cuenta ya está en coexistencia): sin
 *     eso, el instructivo no la promete (regla de no prometer lo apagado).
 * Vocabulario: sin «API», «WABA» ni «E.164»; sin «›» ni «→» (ratchet `cf5-path-separators`); voseo.
 */

import { BRAND_NAME } from "@/lib/brand";

export type WaGuideVariant = "clinic" | "own";

export type WaGuideSection = {
  id: "before" | "meta" | "after" | "patients" | "problems";
  title: string;
  /** `steps` = pasos numerados (`<ol>`); `tips` = viñetas (`<ul>`). */
  kind: "steps" | "tips";
  items: string[];
};

export type WaGuide = {
  title: string;
  /** Una línea debajo del título, a la vista aunque esté plegado. */
  lead: string;
  sections: WaGuideSection[];
};

export const WA_GUIDE_TITLE = "Cómo configurar WhatsApp";

/** Días que Meta tolera sin abrir la app en coexistencia (el instructivo dice «cada 14 días» para dejar margen). */
export const WA_COEXISTENCE_APP_DAYS = 14;

/** Palabras que el instructivo no usa (jerga): el test las busca en todo el texto. */
export const WA_GUIDE_FORBIDDEN = [/\bAPI\b/i, /\bWABA\b/i, /E\.164/i, /›/, /→/] as const;

export function whatsappGuide(o: { variant: WaGuideVariant; coexistence: boolean }): WaGuide {
  const own = o.variant === "own";
  const coex = o.coexistence;
  const where = own ? "«Mi WhatsApp», en Configuración" : "Configuración, en la pestaña WhatsApp";
  const number = own ? "tu número" : "el número del consultorio";
  // «Conectar» a secas también en la variante propia: el botón dice «Conectar mi WhatsApp», pero el instructivo se ve en
  // modo lectura (sin botón) y no tiene que parecer uno (lo fija `ga-wa2-u-mine`).
  const connectLabel = "«Conectar»";

  const before: string[] = [
    own
      ? "Usá un celular con tu número. Si el consultorio ya tiene número propio, los avisos salen por ese y el tuyo queda de respaldo."
      : "Elegí el número que van a ver tus pacientes y tené el celular con ese número a mano.",
    `Ese número no puede estar conectado en otra cuenta de ${BRAND_NAME} (ni de este consultorio ni de otro): si lo está, primero desconectalo allá.`,
    coex
      ? "Si ya usás ese número en la app WhatsApp Business, podés seguir usándolo ahí: actualizá la app a la última versión antes de empezar. Si está en el WhatsApp común, pasalo primero a WhatsApp Business (es gratis)."
      : "El número no puede estar en uso en ninguna app de WhatsApp. Si no tenés uno libre, usá un número nuevo.",
    "Tené a mano tu cuenta de Facebook personal y los datos del negocio: nombre, mail, país y sitio web si tenés.",
    `Te vamos a pedir el código de la verificación en dos pasos de tu cuenta de ${BRAND_NAME}.`,
  ];

  const meta: string[] = [
    coex
      ? `Entrá a ${where}. Si querés seguir usando el número en el celular, tildá «Usar el número que ya tengo en la app WhatsApp Business». Después tocá ${connectLabel}.`
      : `Entrá a ${where} y tocá ${connectLabel}.`,
    "Si te lo pide, tocá «Abrir la ventana de Meta». Iniciá sesión con Facebook y aceptá los permisos: dejalos todos tildados, si destildás uno la conexión falla.",
    "Elegí tu cuenta de negocio de Meta o creá una nueva con el nombre " + (own ? "con el que te conocen tus pacientes." : "del consultorio."),
    coex
      ? `Escribí ${number} con el código de área, sin 0 ni 15. Meta te muestra el perfil del negocio: confirmá que es el correcto.`
      : `Escribí ${number} con el código de área, sin 0 ni 15, e ingresá el código que te manda Meta por mensaje o llamada.`,
    ...(coex
      ? ["Meta te muestra un código QR: escanealo desde la app WhatsApp Business del celular. Si te pregunta si querés compartir el historial de chats, elegí no compartirlo."]
      : []),
    "Elegí la zona horaria, aceptá los términos de Meta y tocá «Finalizar». La ventana se cierra y la conexión sigue sola acá.",
  ];

  const after: string[] = [
    own
      ? "Arriba vas a ver «Conectado» y tu número. Meta revisa los mensajes antes de que salgan: tarda de unas horas a 2 días."
      : "Arriba vas a ver «Conectado» y el número. En «Plantillas de mensajes» aparecen los 7 mensajes «En revisión de Meta»: tarda de unas horas a 2 días. Cuando los 7 dicen «Aprobada», están listos.",
    own
      ? "Cargá una tarjeta en Meta (Meta Business Suite, en Facturación y pagos) y asignala a tu cuenta de WhatsApp. Meta cobra cada aviso entregado; nosotros no cobramos nada por esto. Sin tarjeta, los avisos no salen."
      : "Cargá el medio de pago: tocá «Abrir WhatsApp Manager», agregá una tarjeta y asignala a la cuenta de WhatsApp del consultorio. Meta cobra cada aviso entregado; nosotros no cobramos nada por esto. Sin tarjeta, los avisos no salen.",
    "Probalo: escribí tu celular y tocá «Enviar prueba» (hasta 5 por día). Después dale un turno de prueba a alguien que haya aceptado los avisos.",
    "En «Avisos automáticos» elegís qué se manda: el aviso del turno agendado, el recordatorio del día anterior y la respuesta automática.",
  ];

  const patients: string[] = [
    "Un mensaje desde " + (own ? "tu número" : "el número del consultorio") + " cuando se agenda, se reprograma o se cancela un turno, y un recordatorio a las 18 h del día anterior con los botones «Confirmo» y «No puedo ir».",
    "Solo les escribimos a los pacientes que aceptaron recibir avisos por WhatsApp. Los mensajes no incluyen datos de salud.",
    "Al pie de cada mensaje dice «Respondé BAJA para no recibir más avisos». Si un paciente responde BAJA, no le escribimos más.",
    coex
      ? "Si un paciente escribe, el mensaje lo leés y lo contestás vos en la app WhatsApp Business, como siempre."
      : "Si un paciente escribe, le contestamos con los datos de contacto del consultorio (una vez por día).",
  ];

  const problems: string[] = [
    "«Ese número de WhatsApp ya está conectado en otra cuenta»: desconectalo en la otra cuenta o usá otro número.",
    ...(coex
      ? [
          `Con el número en la app WhatsApp Business, abrí la app del celular al menos una vez cada ${WA_COEXISTENCE_APP_DAYS} días. Si no, Meta corta la conexión y tenés que tocar «Volver a conectar».`,
        ]
      : []),
    ...(own
      ? []
      : ["Si Meta rechaza una plantilla, el motivo aparece debajo de ella. Escribinos desde Soporte con ese motivo: la corregimos y el resto de los avisos sigue saliendo."]),
    "Si falta el medio de pago, los avisos quedan sin enviar y lo ves en el turno. Cargá o actualizá la tarjeta en Meta y se vuelven a intentar.",
    "Si la calidad baja, es porque muchos pacientes bloquearon el número: mandá avisos solo a quien los aceptó. Si das muchos turnos por día, verificá tu negocio en Meta para subir el límite.",
    coex
      ? "Para dejar de usarlo, tocá «Desconectar». Para cortarlo también en el celular: en WhatsApp Business entrá a Configuración, después a Cuenta y a Plataforma comercial."
      : "Para dejar de usarlo, tocá «Desconectar»: se dejan de mandar avisos y lo podés volver a conectar cuando quieras.",
  ];

  return {
    title: WA_GUIDE_TITLE,
    lead: own
      ? "Qué tener listo, qué elegir en la ventana de Meta y qué pasa después de conectar tu número."
      : "Qué tener listo, qué elegir en la ventana de Meta y qué pasa después de conectar el número del consultorio.",
    sections: [
      { id: "before", title: "Antes de conectar", kind: "tips", items: before },
      { id: "meta", title: "En la ventana de Meta", kind: "steps", items: meta },
      { id: "after", title: "Después de conectar", kind: "steps", items: after },
      { id: "patients", title: "Qué ven tus pacientes", kind: "tips", items: patients },
      { id: "problems", title: "Si algo sale mal", kind: "tips", items: problems },
    ],
  };
}

/** Todo el texto del instructivo, para el test de vocabulario. */
export function whatsappGuideText(g: WaGuide): string {
  return [g.title, g.lead, ...g.sections.flatMap((s) => [s.title, ...s.items])].join("\n");
}
