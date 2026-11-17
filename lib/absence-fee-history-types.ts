/**
 * CF6a W1 · MH-S (C-MH1, C-MH2; default B19): tipos, zod y copy del HISTORIAL de la multa por ausencia («Ver cambios»).
 * Client-safe (sin Prisma ni server-only): lo importa la lista diferida de MH-U (`absence-fee-history.tsx`, W3).
 *
 * Las versiones viven en `AbsenceFeeRule` (M33, append-only: cambiar = cerrar la vigente + abrir otra; el trigger
 * `absence_fee_rule_guard` no deja reabrir ni borrar), así que el historial es leer esa tabla: no hay tabla de auditoría
 * aparte ni escritura nueva. La action es `getAbsenceFeeRuleHistory` (`lib/absence-fee-history.ts`), el lector
 * `loadAbsenceFeeRuleHistoryInTx` (`lib/absence-fee-history-internal.ts`). `loadBookingPolicyConfigInTx` (la vigente,
 * para el editor) NO cambia: el historial se pide solo al abrir «Ver cambios» (Configuración no suma sentencias,
 * `[AUS-U3-6]`).
 *
 * Qué devuelve (C-MH1): hasta 30 versiones por alcance (B19: sin paginar), de la más nueva a la más vieja por
 * `effectiveFrom`. Con un profesional, sus versiones MÁS las del consultorio: en sus huecos (antes de tener una propia,
 * o después de «Usar la del consultorio») rigió la del consultorio, y sin ellas el historial mentiría.
 *
 * Nombres (C-MH2): «quién la creó / la cerró» sale de la membresía del consultorio. Quien no tiene `tenant.sensitive`
 * (el propio profesional mirando lo suyo) ve las del consultorio con valores y fechas pero SIN nombres (`namesHidden`):
 * quién del equipo toca la configuración del consultorio no es asunto de un profesional. Un usuario que no es miembro
 * (superadmin desde Plataforma, un ex miembro cuya membresía ya no existe) sale como «Soporte» y su nombre no viaja.
 * Sin PHI: ids de versión y profesional, centavos, bps, booleanos, fechas y nombres del equipo.
 */
import { z } from "zod";
import type { AbsenceFeeRuleValues } from "@/lib/practitioner-booking-policy-types";

/** B19: últimas 30 versiones POR ALCANCE, sin paginar (con un profesional: hasta 30 suyas + 30 del consultorio). */
export const ABSENCE_FEE_HISTORY_LIMIT = 30;

/** Quién creó o cerró una versión. `support` = no es miembro del consultorio (se muestra «Soporte», sin nombre). */
export type AbsenceFeeHistoryActor = { kind: "member"; name: string } | { kind: "support" };

/** Etiqueta de `{ kind: "support" }` en la UI. */
export const ABSENCE_FEE_HISTORY_SUPPORT_LABEL = "Soporte";

/** Una versión de la multa, del consultorio o del profesional. */
export type AbsenceFeeRuleHistoryEntry = AbsenceFeeRuleValues & {
  id: string;
  /** `clinic` = la del consultorio (`practitionerId` null); `practitioner` = la propia del profesional. */
  scope: "clinic" | "practitioner";
  practitionerId: string | null;
  /** Desde (ISO, instante: vigencia por instante, C-AUS1). */
  effectiveFrom: string;
  /** Hasta (ISO). `null` = la vigente de SU alcance (puede no ser la que rige: ver `rulingId`). */
  effectiveTo: string | null;
  /** `null` = sin dato (versión sin autor) o nombres ocultos (`namesHidden`). */
  createdBy: AbsenceFeeHistoryActor | null;
  /** `null` = sigue vigente, sin dato, o nombres ocultos (`namesHidden`). */
  closedBy: AbsenceFeeHistoryActor | null;
  /** `true` = quien mira no tiene `tenant.sensitive` y es una versión del consultorio: valores y fechas, sin nombres. */
  namesHidden: boolean;
};

export type AbsenceFeeRuleHistoryView = {
  /** El alcance pedido (`null` = el consultorio). */
  practitionerId: string | null;
  /**
   * La versión que rige HOY para el alcance: con un profesional, su vigente propia si tiene (también una apagada, que es
   * «sin multa para mí»), si no la vigente del consultorio. `null` = no hay multa (D-AUS-22: sin fila = sin multa).
   */
  rulingId: string | null;
  /** De la más nueva a la más vieja por `effectiveFrom` (empates: `createdAt`, `id`). */
  entries: AbsenceFeeRuleHistoryEntry[];
  /** El tope por alcance (= `ABSENCE_FEE_HISTORY_LIMIT`). */
  limit: number;
  /** `true` = algún alcance tiene más versiones que el tope (las más viejas no vinieron). */
  truncated: boolean;
};

/** Input de `getAbsenceFeeRuleHistory`. `practitionerId` null = el historial del consultorio. */
export const AbsenceFeeRuleHistorySchema = z
  .object({ practitionerId: z.string().trim().min(1).max(64).nullable() })
  .strict();
export type AbsenceFeeRuleHistoryInput = z.input<typeof AbsenceFeeRuleHistorySchema>;

export const ABSENCE_FEE_HISTORY_COPY = {
  forbiddenClinic: "Solo el titular o quien tenga «Configuración» ve los cambios del cargo por ausencia del consultorio.",
  forbiddenPractitioner: "Solo el profesional o quien tenga «Configuración» ve los cambios de su cargo por ausencia.",
  notFound: "Profesional no encontrado.",
  invalid: "No pudimos abrir los cambios del cargo por ausencia.",
  loadFailed: "No pudimos cargar los cambios. Probá de nuevo.",
} as const;
