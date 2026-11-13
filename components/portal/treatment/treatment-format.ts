/**
 * [PP-UI-TRT] Lógica pura de «Tratamiento» del portal (plan §33 §5.1, prototipo `design_source/pp0/consultorio.html`
 * pantallas «tratamiento», «ejercicio» y «documento»). Sin React ni server: la usan las pages (server) y la testea
 * `tests/unit/pp-ui-trt.test.ts`.
 *
 * Qué resuelve:
 *  - el resumen del plan (hechas / por hacer, quién atiende, próximas sesiones con turno) a partir de `PortalPlanDTO`;
 *  - la lista de ejercicios «De tu plan» SIN repetir (el mismo ejercicio está en casi todas las sesiones: el prototipo
 *    lista cada ejercicio una vez, con la indicación que toca ahora);
 *  - la clave del detalle `…/ejercicios/<clave>`: un compartido usa su id (cuid de `PatientExerciseShare`); uno del plan
 *    `plan-<index de la sesión>-<posición>`, porque `PortalExerciseDTO` no trae id (allow-list de ES4: ni el id del
 *    ejercicio ni el de la fila de la sesión) y el `index` de la sesión es fijo (M13: no se renumera). Nada de PHI en la
 *    URL (C-PP6): ni el nombre del ejercicio ni el del plan;
 *  - los rótulos de dosis («3 series», «12 repeticiones», «30 segundos») y los pasos de «Cómo se hace».
 *
 * Fechas: día AR con `arParts` de UI-CLI (`lib/datetime-ar.ts` por debajo), nunca `getDate()` del host.
 */
import type { PortalPlanDTO } from "@/lib/portal-types";
import type { PortalExerciseDTO, PortalExercisesDTO } from "@/lib/portal-exercises-types";
import type { PortalSharedExerciseDTO } from "@/lib/exercise-share-types";
import type { GalleryImage } from "@/lib/exercise-images-types";
import { formatRest, formatWeight } from "@/lib/exercise-link-logic";
import { MONTHS, arParts } from "@/components/portal/clinic/clinic-format";

export type ExerciseMedia = PortalExerciseDTO["media"];

/** Una fila de ejercicio tal como la pinta la UI (del plan o compartido). */
export type TreatmentExerciseRow = {
  key: string;
  name: string;
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
  /** F1 (C-EJ11): desde F1 es solo el VIDEO (o la `image` de antes, por compatibilidad); va debajo de la galería. */
  media: ExerciseMedia;
  /** F1 (EJ-UP): fotos 4:5 en el orden del profesional, firmadas a 600 s. `[]` = sin galería. */
  gallery: GalleryImage[];
  /** F1 (C-EJ5): solo los compartidos los traen; los del plan van `null` hasta F1b (D-EJ-8). */
  weightGrams: number | null;
  restSeconds: number | null;
};

// ─── Claves del detalle ────────────────────────────────────────────────────────────────────────────────────────────

const PLAN_KEY = /^plan-(\d{1,6})-(\d{1,4})$/;
/** cuid / cuid2 (lo que genera Prisma para `PatientExerciseShare.id`). Cualquier otra cosa no se busca. */
const SHARE_KEY = /^[a-z0-9]{8,40}$/;

export function planExerciseKey(sessionIndex: number, position: number): string {
  return `plan-${sessionIndex}-${position}`;
}

export type ParsedExerciseKey =
  | { kind: "plan"; sessionIndex: number; position: number }
  | { kind: "shared"; id: string };

export function parseExerciseKey(raw: unknown): ParsedExerciseKey | null {
  if (typeof raw !== "string") return null;
  const m = PLAN_KEY.exec(raw);
  if (m) return { kind: "plan", sessionIndex: Number(m[1]), position: Number(m[2]) };
  return SHARE_KEY.test(raw) ? { kind: "shared", id: raw } : null;
}

// ─── Ejercicios ────────────────────────────────────────────────────────────────────────────────────────────────────

function planRow(e: PortalExerciseDTO, key: string): TreatmentExerciseRow {
  return {
    key,
    name: e.name,
    sets: e.sets,
    reps: e.reps,
    durationSeconds: e.durationSeconds,
    frequency: null,
    instructions: e.instructions,
    media: e.media,
    gallery: e.gallery,
    // D-EJ-8: el peso y el descanso del plan (`SessionExercise`) quedan para F1b.
    weightGrams: null,
    restSeconds: null,
  };
}

/** Filas de una sesión del plan (pantalla «Ejercicios», agrupada por sesión). */
export function sessionExerciseRows(session: NonNullable<PortalExercisesDTO>["sessions"][number]): TreatmentExerciseRow[] {
  return session.exercises.map((e, i) => planRow(e, planExerciseKey(session.index, i)));
}

/**
 * Cada ejercicio del plan una vez (por nombre), con la indicación de la sesión que toca: la primera sesión de hoy en
 * adelante (día AR) que lo tiene; si ya pasaron todas, la última. Orden: el de la primera aparición en el plan.
 */
export function uniquePlanExercises(data: PortalExercisesDTO, now: Date): TreatmentExerciseRow[] {
  if (!data) return [];
  const today = arParts(now).key;
  const order: string[] = [];
  const pick = new Map<string, { row: TreatmentExerciseRow; upcoming: boolean }>();
  for (const s of data.sessions) {
    const upcoming = arParts(s.date).key >= today;
    s.exercises.forEach((e, i) => {
      const prev = pick.get(e.name);
      if (!prev) order.push(e.name);
      // Sesiones en orden de fecha: la primera de hoy en adelante gana y no se pisa; mientras no haya una, cada sesión
      // pasada pisa a la anterior (queda la última).
      if (prev?.upcoming) return;
      pick.set(e.name, { row: planRow(e, planExerciseKey(s.index, i)), upcoming });
    });
  }
  return order.map((n) => pick.get(n)!.row);
}

export function sharedExerciseRow(e: PortalSharedExerciseDTO): TreatmentExerciseRow {
  return {
    key: e.id,
    name: e.name,
    sets: e.sets,
    reps: e.reps,
    durationSeconds: e.durationSeconds,
    frequency: e.frequency,
    instructions: e.instructions,
    media: e.media,
    gallery: e.gallery,
    weightGrams: e.weightGrams,
    restSeconds: e.restSeconds,
  };
}

/** «30 segundos», «1 minuto», «1 min 30 s». */
export function durationLabel(seconds: number): string {
  if (seconds < 60) return seconds === 1 ? "1 segundo" : `${seconds} segundos`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (s === 0) return m === 1 ? "1 minuto" : `${m} minutos`;
  return `${m} min ${s} s`;
}

type Dose = Pick<TreatmentExerciseRow, "sets" | "reps" | "durationSeconds" | "frequency"> &
  Partial<Pick<TreatmentExerciseRow, "weightGrams" | "restSeconds">>;

/**
 * Chips del detalle: «3 series» · «12 repeticiones» (o el tiempo, que manda en isométricos) · «2,5 kg» · «Descanso 60 s»
 * · frecuencia. Peso y descanso con `formatWeight`/`formatRest` de EJ-K (C-EJ5: coma decimal, «1 min 30 s»), los mismos
 * que usa el link público: el paciente lee lo mismo por los dos caminos.
 */
export function exerciseChips(e: Dose): string[] {
  const out: string[] = [];
  if (e.sets && e.sets > 0) out.push(e.sets === 1 ? "1 serie" : `${e.sets} series`);
  if (e.durationSeconds && e.durationSeconds > 0) out.push(durationLabel(e.durationSeconds));
  else if (e.reps && e.reps > 0) out.push(e.reps === 1 ? "1 repetición" : `${e.reps} repeticiones`);
  const w = formatWeight(e.weightGrams);
  if (w) out.push(w);
  const r = formatRest(e.restSeconds);
  if (r) out.push(`Descanso ${r}`);
  const f = e.frequency?.trim();
  if (f) out.push(f.charAt(0).toLocaleUpperCase("es-AR") + f.slice(1));
  return out;
}

/** «1 foto» / «3 fotos» (insignia de la miniatura y su texto para lectores de pantalla). */
export function photoCountLabel(n: number): string {
  return n === 1 ? "1 foto" : `${n} fotos`;
}

/**
 * Renglón de la lista (prototipo: «3 series × 12 · todos los días», «3 × 30 segundos · día por medio»). F1: el peso va
 * pegado a la dosis («3 series × 12 · 2,5 kg»); el descanso queda para el detalle (el renglón ya es largo en 390 px).
 * Las fotos NO van acá: se ven en la miniatura (con la insignia «N fotos») y el lector de pantalla las oye por
 * `photoCountLabel` en la fila. «video» sigue: con galería, `media` es solo el video (C-EJ11).
 */
export function exerciseSubtitle(
  e: Dose & Pick<TreatmentExerciseRow, "media"> & Partial<Pick<TreatmentExerciseRow, "gallery">>,
): string {
  const parts: string[] = [];
  const amount =
    e.durationSeconds && e.durationSeconds > 0 ? durationLabel(e.durationSeconds) : e.reps && e.reps > 0 ? String(e.reps) : null;
  if (e.sets && e.sets > 0 && amount) parts.push(`${e.sets} ${e.sets === 1 ? "serie" : "series"} × ${amount}`);
  else if (e.sets && e.sets > 0) parts.push(e.sets === 1 ? "1 serie" : `${e.sets} series`);
  else if (amount) parts.push(e.durationSeconds ? amount : `${amount} ${e.reps === 1 ? "repetición" : "repeticiones"}`);
  const w = formatWeight(e.weightGrams);
  if (w) parts.push(w);
  const f = e.frequency?.trim();
  if (f) parts.push(f.toLocaleLowerCase("es-AR"));
  const hasGallery = (e.gallery?.length ?? 0) > 0;
  // `image` solo llega de datos de antes de F1 (sin galería); con galería la foto ya se ve en la miniatura.
  if (e.media?.kind === "image") {
    if (!hasGallery) parts.push("imagen");
  } else if (e.media) parts.push("video");
  return parts.join(" · ");
}

/**
 * Pasos de «Cómo se hace»: una línea por paso (sin el «1.», «-» o «•» que el profesional haya escrito adelante). Con
 * un solo renglón es un párrafo (`steps.length === 1`).
 */
export function instructionSteps(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s*/, "").trim())
    .filter((l) => l.length > 0);
}

// ─── Plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** «26 de octubre» (con el año si no es el de `now`). */
export function dayMonth(iso: string, now: Date): string {
  const p = arParts(iso);
  const year = p.y !== arParts(now).y ? ` de ${p.y}` : "";
  return `${p.d} de ${MONTHS[p.m]}${year}`;
}

export type PlanPip = "done" | "next" | "todo";

export type PlanSummary = {
  done: number;
  total: number;
  /** Una por sesión viva, en orden; `next` = la primera sin hacer. Vacío si son demasiadas para dibujarlas. */
  pips: PlanPip[];
  /** Nombre público del profesional del próximo turno del plan (o del último, si no hay próximo). */
  practitionerName: string | null;
  /** Próximas sesiones CON turno (hasta `limit`), la más cercana primero. */
  upcoming: { ordinal: number; scheduledForIso: string; serviceName: string; practitionerName: string }[];
  /** Sesiones sin hacer y sin turno todavía. */
  unscheduled: number;
};

/** Más de esto, los puntitos no entran en un celular de 360: va la barra. */
export const PLAN_PIPS_MAX = 20;

export function planSummary(plan: PortalPlanDTO, now: Date, limit = 3): PlanSummary {
  const total = plan.totalSessions;
  const done = plan.completedSessions;
  const firstPending = plan.sessions.findIndex((s) => !s.completedAt);
  const pips: PlanPip[] =
    total > 0 && total <= PLAN_PIPS_MAX
      ? plan.sessions.map((s, i) => (s.completedAt ? "done" : i === firstPending ? "next" : "todo"))
      : [];
  const pending = plan.sessions.filter((s) => !s.completedAt);
  const future = pending
    .filter((s) => s.booking && new Date(s.booking.scheduledFor).getTime() >= now.getTime())
    .sort((a, b) => new Date(a.booking!.scheduledFor).getTime() - new Date(b.booking!.scheduledFor).getTime());
  const past = plan.sessions
    .filter((s) => s.booking && new Date(s.booking.scheduledFor).getTime() < now.getTime())
    .sort((a, b) => new Date(b.booking!.scheduledFor).getTime() - new Date(a.booking!.scheduledFor).getTime());
  const practitionerName = future[0]?.booking?.practitionerName ?? past[0]?.booking?.practitionerName ?? null;
  return {
    done,
    total,
    pips,
    practitionerName: practitionerName && practitionerName.trim() ? practitionerName : null,
    upcoming: future.slice(0, limit).map((s) => ({
      ordinal: s.ordinal,
      scheduledForIso: s.booking!.scheduledFor,
      serviceName: s.booking!.serviceName,
      practitionerName: s.booking!.practitionerName,
    })),
    unscheduled: pending.filter((s) => !s.booking).length,
  };
}

/** «3 de 10 sesiones hechas» sin el número grande (va aparte). */
export function sessionsDoneTail(total: number): string {
  return `de ${total} ${total === 1 ? "sesión hecha" : "sesiones hechas"}`;
}

/** «Te quedan 2 sesiones sin turno: pedilas en el consultorio.» */
export function unscheduledNote(n: number): string | null {
  if (n <= 0) return null;
  return n === 1 ? "Te queda 1 sesión sin turno todavía." : `Te quedan ${n} sesiones sin turno todavía.`;
}

/** Documento compartido en los últimos 7 días: «Nuevo» (no se guarda si el paciente lo abrió; es solo por fecha). */
export const DOC_NEW_DAYS = 7;
export function isRecentlyShared(iso: string, now: Date): boolean {
  const ms = now.getTime() - new Date(iso).getTime();
  return ms >= 0 && ms < DOC_NEW_DAYS * 86_400_000;
}
