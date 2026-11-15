import type { Discipline } from "@/lib/plans-constants";

export type OpenSessionRow = {
  id: string;
  index: number;
  scheduledFor: Date;
  completedAt: Date | null;
  patientId: string;
  patientName: string;
  programTitle: string;
  totalSessions: number;
  exerciseCount: number;
  doneCount: number;
  /**
   * P2-C2 (aditivo, opcional): "Sesión n de N" por ORDINAL entre las vivas
   * (M13, `planSessionOrdinals`), no por `index` ni `totalSessions`. S12b los
   * llena; ausentes = la UI sigue con `index`/`totalSessions` como hoy.
   */
  ordinal?: number;
  totalLive?: number;
  /**
   * S20 → S27b (aditivo, opcional): el plan de la sesión (Seguimiento abre
   * "Agendar" / el plan sin otra lectura) y el título de una sesión a medida
   * (`Session.title`, M1; null en las del horario).
   */
  programId?: string;
  title?: string | null;
  /**
   * CZ-HC (ZB-21, C-HCR6): lo clínico lo cargó un suplente (fuera del equipo del plan) y nadie lo confirmó. Solo `true`
   * para quien puede confirmar (el equipo del plan); la lista de Seguimiento muestra el Tag «Pendiente de confirmar».
   * Sin autor ni contenido.
   */
  pendingConfirmation: boolean;
};

/**
 * Landing de Seguimiento por buckets (A2a-S03). Antes era una sola query con
 * `take: 80` global ordenada por `completedAt asc`: con muchas realizadas, las
 * pendientes de hoy quedaban afuera del corte sin aviso. Ahora cada bucket es
 * su propia query con su propio tope y `total` real para decir "N de M".
 */
export type OpenSessionBucket = { rows: OpenSessionRow[]; total: number };

export type OpenSessionBuckets = {
  /** Programadas antes de hoy (día AR) y nunca cerradas, de planes ACTIVE. */
  overdue: OpenSessionBucket;
  today: OpenSessionBucket;
  upcoming: OpenSessionBucket;
  /** Cerradas en los últimos 14 días (planes no cancelados). */
  recent: OpenSessionBucket;
  /*
   * P2-C2 · buckets nuevos de S12b, OPCIONALES: hasta que S12b los llene, los
   * callers y la UI de hoy siguen compilando y mostrando los cuatro de arriba.
   */
  /**
   * "Sin turno" (C4): vivas, no realizadas, sin turno con `sessionId` y
   * `status ∉ {CANCELLED, NO_SHOW}` (`sessionWithoutActiveBookingWhere`), de
   * planes ACTIVE **vinculados** (R-LEGACY: un legacy no tiene turnos que
   * faltar) y no archivados.
   */
  sinTurno?: OpenSessionBucket;
  /** Realizadas sin evolución cargada (tag "Sin evolución" → "Cargar evolución"). */
  realizadasSinEvolucion?: OpenSessionBucket;
  /**
   * D22 / PQ-09: planes ACTIVE con todas sus sesiones vivas realizadas →
   * "Completó las 10 sesiones. ¿Le das el alta?". Se SUGIERE, nunca se
   * autocompleta.
   */
  suggestDischarge?: { rows: DischargeSuggestionRow[]; total: number };
};

/** Fila de "¿Le das el alta?" (D22). Solo para acceso `full` (lleva el título). */
export type DischargeSuggestionRow = {
  programId: string;
  patientId: string;
  patientName: string;
  programTitle: string;
  discipline: Discipline | null;
  /** Sesiones vivas (= realizadas, por definición de la sugerencia). */
  totalLive: number;
  /** Fecha de la última sesión realizada. */
  lastCompletedAt: Date;
};

/** Tope por bucket del landing. */
export const OPEN_SESSIONS_BUCKET_LIMIT = 100;

/** Resultado de reprogramar: el turno del paciente ese día AR, si hay, para linkear a la agenda. */
export type RescheduleSessionResult = {
  bookingOnDay: { id: string; scheduledFor: Date; dateKey: string } | null;
};

/** Resultado del cierre: `alreadyCompleted` = el cierre fue un no-op idempotente. */
export type CompleteSessionResult = {
  alreadyCompleted: boolean;
  programCompleted: boolean;
  /**
   * P2-C2 (aditivo, opcional) · D22: el cierre dejó todas las sesiones vivas
   * realizadas → la UI pregunta "¿Le das el alta?". Con D22, S12b deja de
   * autocompletar (`programCompleted` pasa a ser siempre false).
   */
  suggestDischarge?: boolean;
};

// ─── BC2 · HC por registro (M32, ADR-046) · R-SES (W2): lo clínico de la sesión (C-HCR6) ─────────────────────────────

/**
 * Qué puede hacer quien mira con la parte CLÍNICA de una sesión (notas, dolor, esfuerzo, notas de los ejercicios; D-HCR-4).
 * La calcula `getSessionDetail` en el server con el resolver único (C-HCR3); lo que no se ve ya viaja en `null`.
 *
 * C-HCR6 (literal, extracto): «La parte clínica la ve el equipo: responsable (o el a cargo si el plan es legacy) ∪ grants
 * `PLAN` ∪ custodio. El suplente escribe lo de su sesión y queda «Pendiente de confirmar» hasta que lo confirma el
 * responsable o un miembro del equipo.»
 */
export type SessionClinicalView = {
  /** Lo clínico de ESTA sesión se ve (equipo / lectores del plan, o lo cargó quien mira). Si no, viaja en `null`. */
  visible: boolean;
  /** Puede cargar o editar lo clínico (equipo del plan, o el profesional de la sesión sobre lo suyo). */
  writable: boolean;
  /** Lo cargó alguien de afuera del equipo y nadie lo confirmó todavía («Pendiente de confirmar»). Solo si `visible`. */
  pendingConfirmation: boolean;
  /**
   * ZB-9: nombre visible de quien cargó lo clínico, SOLO con `pendingConfirmation`, para el EQUIPO del plan y si no es
   * quien mira («La cargó <nombre>…»). Ausente en cualquier otro caso. Opcional para no romper los armados de la UI (fallback
   * `{ visible: false… }` de `session-clinical-model.ts`) ni sus tests.
   */
  clinicalAuthorName?: string | null;
  /** Ve «Confirmar»: es del equipo, no es quien lo cargó y el consultorio tiene Planes (`confirmSessionClinical`). */
  canConfirm: boolean;
};

/**
 * Regla PURA de escritura clínica de una sesión (C-HCR6), sin base: la usa `lib/sessions.ts` con `isPlanTeam` del
 * resolver. Por qué el suplente NO pisa lo de otro: no lo ve (viaja en `null`), así que su borrador vacío borraría en
 * silencio lo que cargó el equipo; lo edita el equipo.
 */
export type SessionClinicalWriteDecision =
  | { ok: true; as: "team" | "substitute" }
  | { ok: false; reason: "noAuthor" | "notTeam" | "othersContent" };

export function sessionClinicalWriteDecision(i: {
  /** `clinical.read` ∧ profesional propio (el `canRead` del scope). */
  canRead: boolean;
  actorPractitionerId: string | null;
  /** Soy del equipo del plan (`isPlanTeam`). */
  team: boolean;
  sessionPractitionerId: string;
  clinicalAuthorPractitionerId: string | null;
}): SessionClinicalWriteDecision {
  const me = i.actorPractitionerId;
  if (!i.canRead || typeof me !== "string" || me.length === 0) return { ok: false, reason: "noAuthor" };
  if (i.team) return { ok: true, as: "team" };
  if (i.sessionPractitionerId !== me) return { ok: false, reason: "notTeam" };
  if (i.clinicalAuthorPractitionerId !== null && i.clinicalAuthorPractitionerId !== me) return { ok: false, reason: "othersContent" };
  return { ok: true, as: "substitute" };
}

/** Copy (voseo, sin nombres ni contenido: C-HCR4). */
export const SESSION_CLINICAL_COPY = {
  noAuthor: "Solo un profesional que atiende puede cargar las anotaciones de la sesión.",
  notTeam: "Las anotaciones de esta sesión las carga el equipo del plan o quien atendió la sesión.",
  othersContent: "Esta sesión ya tiene anotaciones de otro profesional: las edita el equipo del plan.",
  exerciseWithNotes: "Este ejercicio tiene una nota cargada: lo quita el equipo del plan o quien atendió la sesión.",
} as const;
