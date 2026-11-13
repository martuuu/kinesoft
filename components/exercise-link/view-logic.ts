/**
 * F1 EJ-UL · lógica pura del link público `/e/<code>` (C-EJ6, C-EJ7, C-EJ8). Sin React ni server: la usan la página,
 * la vista y la imagen OG, y la testea `tests/unit/ej-ul-link.test.tsx`.
 *
 * Todo sale del DTO cerrado `ExercisePublicView` (allow-list de C-EJ7): acá no entra nada que no esté ahí, así que
 * nada de esto puede filtrar al paciente ni al profesional (D-EJ-6).
 */
import type { Metadata } from "next";
import { BRAND_NAME } from "@/lib/brand";
import { formatRest, formatWeight } from "@/lib/exercise-link-logic";
import type { ExercisePublicPrescription, ExercisePublicView } from "@/lib/exercise-share-types";

export const EXERCISE_LINK_COPY = {
  eyebrow: "Ejercicio",
  /** Título de la pestaña y de la vista previa cuando el link no sirve: el MISMO para todo caso negativo (C-EJ6). */
  genericTitle: "Ejercicio compartido",
  genericDescription: `Un ejercicio que te compartió tu consultorio con ${BRAND_NAME}.`,
  /** ZB-4: «Cómo hacerlo» quedaba encima de «Cómo se hace» (los pasos) y se leían como el mismo título. */
  doseHeading: "Cuánto hacer",
  frequency: "Frecuencia",
  instructionsHeading: "Indicaciones",
  howToHeading: "Cómo se hace",
  videoHeading: "Video",
  videoTitle: (name: string) => `Video de ${name}`,
  /** Solo en la hoja impresa: el iframe no se imprime, el link sí sirve para tipearlo o escanearlo después. */
  videoPrintLead: "Mirá el video en",
  sharedOn: (label: string) => `Compartido el ${label}`,
  print: "Imprimir",
  credit: "Compartido con",
} as const;

// ─── Prescripción ──────────────────────────────────────────────────────────────────────────────────────────────────

export type DoseItem = { key: "sets" | "reps" | "duration" | "weight" | "rest"; label: string; value: string };

const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * Las «fichitas» de la dosis, en el orden en que se hace el ejercicio: series → repeticiones/tiempo → peso → descanso.
 * A diferencia de los chips del portal (donde el tiempo reemplaza a las repeticiones), acá van las dos si el profesional
 * cargó las dos: cada valor tiene su rótulo, así que «12 repeticiones» y «Duración 5 s» no se confunden, y el paciente
 * que abre el link desde WhatsApp no tiene otra pantalla donde ver lo que falta.
 */
export function exerciseLinkDose(p: ExercisePublicPrescription): DoseItem[] {
  const out: DoseItem[] = [];
  if (positive(p.sets)) out.push({ key: "sets", label: p.sets === 1 ? "Serie" : "Series", value: String(p.sets) });
  if (positive(p.reps)) out.push({ key: "reps", label: p.reps === 1 ? "Repetición" : "Repeticiones", value: String(p.reps) });
  if (positive(p.durationSeconds)) out.push({ key: "duration", label: "Duración", value: formatRest(p.durationSeconds) });
  const w = formatWeight(p.weightGrams);
  if (w) out.push({ key: "weight", label: "Peso", value: w });
  const r = formatRest(p.restSeconds);
  if (r) out.push({ key: "rest", label: "Descanso", value: r });
  return out;
}

/** Frecuencia con mayúscula inicial («todos los días» → «Todos los días»); vacía → null. */
export function frequencyLabel(f: string | null | undefined): string | null {
  const t = f?.trim();
  return t ? t.charAt(0).toLocaleUpperCase("es-AR") + t.slice(1) : null;
}

/**
 * `og:description` (C-EJ8): resumen de la indicación SIN el paciente. Solo dosis, peso y descanso: ningún texto libre
 * (ni la indicación ni la frecuencia, que también es libre, hasta 80 caracteres; ZA-6), porque la vista previa queda en
 * el chat de WhatsApp aunque después se revoque el compartido (§G) y ese texto puede traer datos clínicos (D-EJ-5). La
 * página sí muestra la frecuencia. Tope de 200 caracteres (las vistas previas cortan antes).
 */
export function exerciseLinkSummary(view: Pick<ExercisePublicView, "clinicName" | "prescription">): string {
  const p = view.prescription;
  const parts: string[] = [];
  if (positive(p.sets)) parts.push(p.sets === 1 ? "1 serie" : `${p.sets} series`);
  if (positive(p.reps)) parts.push(p.reps === 1 ? "1 repetición" : `${p.reps} repeticiones`);
  if (positive(p.durationSeconds)) parts.push(formatRest(p.durationSeconds));
  const w = formatWeight(p.weightGrams);
  if (w) parts.push(w);
  const r = formatRest(p.restSeconds);
  if (r) parts.push(`descanso ${r}`);
  const text = parts.length > 0 ? parts.join(" · ") : `Ejercicio compartido por ${view.clinicName}`;
  const cap = text.charAt(0).toLocaleUpperCase("es-AR") + text.slice(1);
  return cap.length > 200 ? `${cap.slice(0, 199)}…` : cap;
}

/** «{ejercicio} · {consultorio}» (C-EJ8): título de la pestaña y `og:title`. */
export function exerciseLinkTitle(view: Pick<ExercisePublicView, "exerciseName" | "clinicName">): string {
  return `${view.exerciseName} · ${view.clinicName}`;
}

// ─── Metadata ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** C-EJ6: `noindex, nofollow` SIEMPRE (también en el 404). El header `X-Robots-Tag` lo pone la config (handoff). */
export const EXERCISE_LINK_ROBOTS = { index: false, follow: false } as const;

/**
 * Metadata de `/e/<code>`. Con `view = null` (todo caso negativo: desconocido, revocado, rate limit…) devuelve SIEMPRE
 * la misma, sin nombre de ejercicio ni de consultorio: el título no puede ser un oráculo.
 *
 * - `title.absolute`: «{ejercicio} · {consultorio}» sin el sufijo «· <marca>» del template del root (el link es
 *   del consultorio, no de la app).
 * - `metadataBase`: sin esto Next arma la URL absoluta de `og:image` con localhost y WhatsApp no la puede bajar.
 * - Sin `og:url`: llevaría el código a un atributo fuera de la URL (C-EJ6 «nunca … en un título/atributo»).
 * - Sin `referrer`: queda el global (C-EJ6: `no-referrer` rompe el embed de YouTube con «Error 153»).
 */
export function exerciseLinkMetadata(view: ExercisePublicView | null, appUrl: string): Metadata {
  const metadataBase = new URL(appUrl);
  if (!view) {
    return {
      title: { absolute: `${EXERCISE_LINK_COPY.genericTitle} · ${BRAND_NAME}` },
      description: EXERCISE_LINK_COPY.genericDescription,
      robots: EXERCISE_LINK_ROBOTS,
      metadataBase,
      openGraph: { title: EXERCISE_LINK_COPY.genericTitle, description: EXERCISE_LINK_COPY.genericDescription, locale: "es_AR", type: "website" },
      twitter: { card: "summary_large_image" },
    };
  }
  const title = exerciseLinkTitle(view);
  const description = exerciseLinkSummary(view);
  return {
    title: { absolute: title },
    description,
    robots: EXERCISE_LINK_ROBOTS,
    metadataBase,
    openGraph: { title, description, siteName: view.clinicName, locale: "es_AR", type: "article" },
    twitter: { card: "summary_large_image", title, description },
  };
}

// ─── Fechas y video ────────────────────────────────────────────────────────────────────────────────────────────────

const SHARED_ON_FMT = new Intl.DateTimeFormat("es-AR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "America/Argentina/Buenos_Aires",
});

/**
 * `sharedOn` (`YYYY-MM-DD`, día AR de `toARDateKey`) → «12 de noviembre de 2026». Se arma el mediodía AR de ese día y
 * se formatea en AR: ni el host en UTC ni un corrimiento de horas lo mueven de día. Un valor raro → "".
 */
export function sharedOnLabel(key: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return "";
  const d = new Date(`${key}T12:00:00-03:00`);
  return Number.isNaN(d.getTime()) ? "" : SHARED_ON_FMT.format(d);
}

/**
 * URL para la hoja impresa a partir del embed nocookie del DTO (`https://www.youtube-nocookie.com/embed/<id>`). Solo
 * se aceptan ids de YouTube (`[A-Za-z0-9_-]`): cualquier otra forma → null (no se imprime nada).
 */
export function youtubeWatchUrl(embed: string | null | undefined): string | null {
  const m = embed ? /^https:\/\/www\.youtube-nocookie\.com\/embed\/([A-Za-z0-9_-]{6,32})$/.exec(embed) : null;
  return m ? `youtube.com/watch?v=${m[1]}` : null;
}

/**
 * Columnas de la galería en la hoja impresa (C-EJ6 «una hoja»): la galería trae su grilla de 2 para imprimir, que con
 * 10 fotos 4:5 son cinco filas y se va a una segunda hoja. Acá nunca más de dos filas: hasta 3 fotos en una fila de 3
 * (una foto sola la acota la vista), hasta 8 en filas de 4 y 9-10 en filas de 5 (~37 × 46 mm por foto en A4, se
 * siguen leyendo los pasos).
 */
export function printColumns(n: number): number {
  if (n <= 3) return 3;
  if (n <= 8) return 4;
  return 5;
}
