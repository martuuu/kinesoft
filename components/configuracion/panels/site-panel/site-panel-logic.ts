/**
 * GA SIT-UE (SIT-D §3.4 y §6; diseño de la corrida 6 §4.1 y §4.8): lógica pura del panel «Sitio web». Sin React ni
 * server: la usan los componentes del panel y los tests de render.
 *
 * - Las bandas y la línea del nivel salen de `siteTierStatus` (`tier`, `source`, `paused`, `keepsUntil`, `hadSite`),
 *   nunca de una fecha guardada: el nivel se calcula (C-SIT1).
 * - Las fechas son días AR `YYYY-MM-DD` (`keepsUntil`) y se muestran «3/8/2027» sin pasar por `Date` del host: así no
 *   corre un día con el TZ del navegador.
 * - Recorte del 21-nov: un solo estilo («Precisa»), sin vista previa con link ni demos.
 */
import { BRAND_NAME } from "@/lib/brand";
import { formatARS } from "@/lib/format";
import {
  SITE_SECTION_TOGGLES,
  type SiteBaseLayout,
  type SiteSectionToggle,
  type SiteTemplate,
} from "@/lib/clinic-site-types";
import type { SiteEditor, SiteSettingsInputValues } from "@/lib/clinic-site-settings-schemas";
import type { SiteTierStatus } from "@/lib/site-tier";

/** `YYYY-MM-DD` → «3/8/2027» (formato de los avisos aprobados en BIL-0). */
export function formatDayKey(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${d}/${m}/${y}`;
}

export const TEMPLATE_LABEL: Record<SiteTemplate, string> = { CALIDA: "Cálida", PRECISA: "Precisa", EDITORIAL: "Editorial" };

export const SITE_TIER_COPY = {
  baseLabel: "Nivel Base · incluido en tu plan",
  baseLead:
    "Tu consultorio ya tiene su página: el logo, el nombre, la frase y los accesos para sacar turno e ingresar. Nunca muestra datos de pacientes.",
  siteLabel: "Sitio · activo",
  siteLead:
    "Tu página es la presentación completa del consultorio, armada con lo que ya cargaste en la app. Nunca muestra datos de pacientes.",
  fallenLabel: "Nivel Base · tu Sitio está guardado",
  requested:
    "Recibimos tu pedido del Sitio. Te escribimos al mail del consultorio para coordinar el pago y la puesta a punto. Mientras tanto, tu página sigue como está.",
} as const;

/** Etiqueta del nivel (arriba del panel). */
export function siteTierLabel(panel: SiteEditor["panel"]): string {
  return panel === "site" ? SITE_TIER_COPY.siteLabel : panel === "fallen" ? SITE_TIER_COPY.fallenLabel : SITE_TIER_COPY.baseLabel;
}

/** Línea bajo «Sitio · activo»: de dónde sale el Sitio. null en Base. */
export function siteSourceLine(t: Pick<SiteTierStatus, "tier" | "source" | "keepsUntil">): string | null {
  if (t.tier !== "SITIO") return null;
  switch (t.source) {
    case "PURCHASE":
      return "Lo compraste: es tuyo y no se vuelve a cobrar.";
    case "ANNUAL_BONUS":
      return "Bonificado con tu pago anual. Lo tenés mientras tu suscripción esté paga.";
    case "LEGACY":
      return "Tu consultorio ya tenía su sitio publicado: quedó como Sitio, sin costo.";
    case "PLATFORM":
      return t.keepsUntil
        ? `Habilitado por ${BRAND_NAME} hasta el ${formatDayKey(t.keepsUntil)}.`
        : `Habilitado por ${BRAND_NAME}.`;
    default:
      return null;
  }
}

export type SiteBand = { tone: "warn" | "info"; text: string };

/**
 * La banda de «hasta cuándo se mantiene y qué se conserva». Con Sitio: solo si tiene fin conocido. Caído: por qué
 * volvió al Base (si es una bonificación en pausa) y que vuelve tal como estaba. null = sin banda.
 */
export function siteTierBand(t: SiteTierStatus, panel: SiteEditor["panel"]): SiteBand | null {
  if (t.tier === "SITIO") {
    if (!t.keepsUntil) return null;
    return {
      tone: "warn",
      text: `Tu Sitio sigue publicado hasta el ${formatDayKey(t.keepsUntil)}. Después tu página vuelve al Base y su contenido queda guardado.`,
    };
  }
  if (panel !== "fallen") return null;
  switch (t.paused) {
    case "unpaid":
      return {
        tone: "warn",
        text: "Tu Sitio volvió al Base porque la suscripción tiene un pago pendiente. Está todo guardado: cuando pagues, vuelve tal como estaba.",
      };
    case "cancelled":
      return {
        tone: "warn",
        text: "Tu Sitio volvió al Base porque la suscripción se dio de baja. Está todo guardado: si volvés, vuelve tal como estaba.",
      };
    case "account":
      return {
        tone: "warn",
        text: "Tu Sitio volvió al Base porque la cuenta del consultorio está suspendida. Está todo guardado: cuando se reactive, vuelve tal como estaba.",
      };
    case "plan":
      return {
        tone: "warn",
        text: "Tu Sitio bonificado volvió al Base porque tu plan es Individual. Está todo guardado: si volvés a Consultorio o Clínica, vuelve tal como estaba.",
      };
    default:
      return {
        tone: "warn",
        text: "Tu Sitio volvió al Base. Está todo guardado: si pagás el año o el Sitio, vuelve tal como estaba.",
      };
  }
}

/** «Guardamos tu estilo (Precisa), la imagen y tus textos.» para la tarjeta del estado «Caído». */
export function siteSavedSummary(content: Pick<SiteEditor["content"], "template" | "instagram" | "visitNote">, hasSideImage: boolean): string {
  const parts: string[] = [];
  parts.push(content.template ? `tu estilo (${TEMPLATE_LABEL[content.template]})` : "tu diseño");
  if (hasSideImage) parts.push("la imagen de tu página");
  parts.push("tus textos y qué secciones mostrar");
  const last = parts.pop() as string;
  return `Guardamos ${parts.join(", ")} y ${last}.`;
}

/** Precio del Sitio para el Drawer y la tarjeta («$ 149.000 por única vez»). */
export function sitePriceLine(cents: number): string {
  return `${formatARS(cents)} por única vez · no es un abono`;
}

// ───────────────────────────── formulario del editor ─────────────────────────────

/** Lo de `TenantSite` (y las indicaciones de las sedes) que edita el panel. Textos como string ("" = vacío). */
export type EditorFormState = {
  baseLayout: SiteBaseLayout;
  template: SiteTemplate | null;
  instagram: string;
  visitNote: string;
  toggles: Record<SiteSectionToggle, boolean>;
  /** locationId → indicación. */
  arrivalNotes: Record<string, string>;
};

export function editorFormFrom(ed: Pick<SiteEditor, "content" | "locations">): EditorFormState {
  const toggles = Object.fromEntries(SITE_SECTION_TOGGLES.map((k) => [k, ed.content[k]])) as Record<SiteSectionToggle, boolean>;
  return {
    baseLayout: ed.content.baseLayout,
    template: ed.content.template,
    instagram: ed.content.instagram ?? "",
    visitNote: ed.content.visitNote ?? "",
    toggles,
    arrivalNotes: Object.fromEntries(ed.locations.map((l) => [l.id, l.arrivalNote ?? ""])),
  };
}

export function editorFormDirty(a: EditorFormState, b: EditorFormState): boolean {
  if (a.baseLayout !== b.baseLayout || a.template !== b.template) return true;
  if (a.instagram.trim() !== b.instagram.trim() || a.visitNote.trim() !== b.visitNote.trim()) return true;
  if (SITE_SECTION_TOGGLES.some((k) => a.toggles[k] !== b.toggles[k])) return true;
  const ids = new Set([...Object.keys(a.arrivalNotes), ...Object.keys(b.arrivalNotes)]);
  return [...ids].some((id) => (a.arrivalNotes[id] ?? "").trim() !== (b.arrivalNotes[id] ?? "").trim());
}

/**
 * Los campos de GA que viajan según el estado del panel. La variante de Base, siempre (Base es de todos). El resto
 * (estilo, Instagram, «Antes de venir», secciones e indicaciones) solo con el Sitio: el server rechaza el estilo en Base
 * y lo demás no se ve. El estilo viaja solo si hay uno elegido (null = clásico: el server no deja volver a él).
 */
export function editorInput(
  e: EditorFormState,
  panel: SiteEditor["panel"]
): Pick<SiteSettingsInputValues, "baseLayout" | "template" | "instagram" | "visitNote" | "arrivalNotes" | SiteSectionToggle> {
  const out: ReturnType<typeof editorInput> = { baseLayout: e.baseLayout };
  if (panel !== "site") return out;
  if (e.template !== null) out.template = e.template as SiteSettingsInputValues["template"];
  out.instagram = e.instagram;
  out.visitNote = e.visitNote;
  for (const k of SITE_SECTION_TOGGLES) out[k] = e.toggles[k];
  out.arrivalNotes = Object.entries(e.arrivalNotes).map(([locationId, arrivalNote]) => ({ locationId, arrivalNote }));
  return out;
}

/** Interruptores de «Secciones» con su copy (prototipo aprobado de SIT-0). `parent` = solo se ve con el padre prendido. */
export const SITE_SECTION_ROWS: { key: SiteSectionToggle; label: string; hint?: string; parent?: SiteSectionToggle }[] = [
  // C6-ZA-3: sin «la foto»: «Precisa» no la pinta. C6-ZA-6: los servicios y la grilla semanal de horarios salen de cada
  // profesional (el DTO los arma dentro de `practitioners`): apagar Profesionales los saca. Servicios cuelga de él; Horarios
  // no, porque también gobierna el resumen de horarios del consultorio, que sigue sin profesionales: lo dice su pista.
  { key: "showPractitioners", label: "Profesionales", hint: "Sale de Equipo: nombre, especialidad y matrícula. Si lo apagás, tampoco se ven los servicios ni la grilla de horarios." },
  { key: "showBios", label: "Mostrar la presentación de cada profesional", parent: "showPractitioners" },
  { key: "showServices", label: "Servicios", hint: "Sale de los profesionales: nombre y duración de lo que atiende cada uno.", parent: "showPractitioners" },
  { key: "showServiceDescriptions", label: "Mostrar la descripción de cada servicio", parent: "showServices" },
  { key: "showPrices", label: "Mostrar los valores", hint: "Se muestran solo los de los profesionales que lo permiten.", parent: "showServices" },
  { key: "showHours", label: "Horarios", hint: "Sale de las agendas de los profesionales. Se actualiza solo. Sin Profesionales queda solo el resumen." },
  { key: "showLocations", label: "Cómo llegar", hint: "Sale de Sedes: dirección y link al mapa." },
  { key: "showCoverages", label: "Obras sociales", hint: "Sale de las obras sociales activas del consultorio. Sin montos." },
];

/** ¿Se ve la fila? Solo si toda su cadena de padres está prendida (Precios → Servicios → Profesionales). */
export function sectionRowVisible(
  row: { parent?: SiteSectionToggle },
  toggles: Record<SiteSectionToggle, boolean>
): boolean {
  let parent = row.parent;
  while (parent) {
    if (!toggles[parent]) return false;
    parent = SITE_SECTION_ROWS.find((r) => r.key === parent)?.parent;
  }
  return true;
}
