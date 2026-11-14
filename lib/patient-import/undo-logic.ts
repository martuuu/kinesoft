/**
 * BC1 · IMP-RPT (C-IMP6, §B.8 de `wip-20/bc-design-imp.md`): decisión PURA de «Deshacer importación».
 *
 * Contrato literal (C-IMP6): «Ventana de 7 días. Deshace solo pacientes CREADOS por ese lote que nadie tocó (§B.8).
 * El resto queda y se lista. Los «completar vacíos» NO se revierten; quedan listados. «Deshacer importación» ARCHIVA
 * los no tocados con motivo «Import deshecho» (`archivedReason='import_undo'`), restaurables; una reimportación del
 * mismo archivo los REACTIVA por externalId en vez de duplicar. Sin borrado duro.»
 *
 * §B.8 — un paciente está TOCADO si: tiene filas en Booking, ClinicalNote, PatientFile, PatientDocument, OnlineCharge,
 * TreatmentProgram, EvaScore, PatientShare, PatientChangeRequest, WhatsAppMessage, EmergencyContact o
 * PatientExerciseShare; `userId` no nulo; `updatedAt > appliedAt`; su cobertura difiere de la que creó el import.
 * INT-W3 (IMP-UNDO-2, default revertible) suma ClinicalCase y PortalLinkRequest. BC2 (W0-REV-2) suma ClinicalAccessGrant y
 * PatientClinicalSummary.
 *
 * Por qué puro: la tx de `undoPatientImportChunk` (IMP-UNDO) junta los hechos con `FOR UPDATE` y cuenta las
 * relaciones; la DECISIÓN vive acá para testear cada criterio sin base y para que la vista previa del deshacer y el
 * reporte usen exactamente la misma regla. Nunca decide borrar: la única acción destructiva es archivar (restaurable).
 */
import type { ImportBatchStatus } from "./types";

/** Relaciones que marcan «tocado» (§B.8, en su orden). `reason` es el código que va a `PatientImportRow.keptReasons`. */
export const UNDO_RELATIONS = [
  { model: "Booking", reason: "booking" },
  { model: "ClinicalNote", reason: "clinical_note" },
  { model: "PatientFile", reason: "patient_file" },
  { model: "PatientDocument", reason: "patient_document" },
  { model: "OnlineCharge", reason: "online_charge" },
  { model: "TreatmentProgram", reason: "treatment_program" },
  { model: "EvaScore", reason: "eva_score" },
  { model: "PatientShare", reason: "patient_share" },
  { model: "PatientChangeRequest", reason: "patient_change_request" },
  { model: "WhatsAppMessage", reason: "whatsapp_message" },
  { model: "EmergencyContact", reason: "emergency_contact" },
  { model: "PatientExerciseShare", reason: "patient_exercise_share" },
  // IMP-UNDO-2 (default de INT-W3, revertible): dos tablas con `patientId` que §B.8 no listaba. Un caso de diagnóstico
  // asignado o un pedido de vínculo del portal son trabajo del consultorio / del paciente sobre esa ficha: archivarla
  // los dejaría colgando de un «Import deshecho». Revertir = sacar estas dos líneas (y su tabla y copy).
  { model: "ClinicalCase", reason: "clinical_case" },
  { model: "PortalLinkRequest", reason: "portal_link_request" },
  // BC2 (W0-REV-2): «Compartir mi HC con…» escribe grants (PatientShare congelada desde M32) y «Mi diagnóstico» va al
  // resumen por autor (ya no toca Patient.notes/diagnosis*): los dos son trabajo del consultorio sobre la ficha.
  { model: "ClinicalAccessGrant", reason: "clinical_access_grant" },
  { model: "PatientClinicalSummary", reason: "clinical_summary" },
] as const;

export type UndoRelation = (typeof UNDO_RELATIONS)[number]["reason"];

/** Códigos de `keptReasons`. Los textos están en `copy.ts` (`IMPORT_KEPT_REASON_COPY`). */
export type UndoKeepReason =
  | "not_created"
  | "archived"
  | UndoRelation
  | "portal_account"
  | "edited"
  | "coverage_changed";

/** Lo que importa de una `Coverage` para saber si alguien la cambió. Sin `id`: el import la crea y nadie la recrea. */
export type CoverageFingerprint = {
  insurer: string;
  insurerId: string | null;
  payerPlanId: string | null;
  planName: string | null;
  memberId: string | null;
  copagoCents: number | null;
  validUntil: Date | null;
};

export type UndoPatientFacts = {
  patientId: string;
  /** El lote que se deshace. */
  batchId: string;
  /** `Patient.importBatchId`: el lote que CREÓ la ficha (M30). NULL o de otro lote = no lo creó éste. */
  importBatchId: string | null;
  archivedAt: Date | null;
  userId: string | null;
  updatedAt: Date;
  /** `PatientImportRow.appliedAt` de la unidad que creó al paciente (el commit escribe `updatedAt = appliedAt = T`). */
  appliedAt: Date | null;
  /** Conteo de filas por relación (lo que no venga cuenta 0). */
  relations: Partial<Record<UndoRelation, number>>;
  /** Coberturas actuales del paciente. */
  coverages: readonly CoverageFingerprint[];
  /** La cobertura que creó el import (una por paciente, §B.4), o NULL si no creó ninguna. */
  importedCoverage: CoverageFingerprint | null;
};

export type UndoDecision = {
  patientId: string;
  action: "ARCHIVE" | "KEEP";
  reasons: UndoKeepReason[];
};

function sameTime(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a === b;
  return a.getTime() === b.getTime();
}

function sameCoverage(a: CoverageFingerprint, b: CoverageFingerprint): boolean {
  return (
    a.insurer === b.insurer &&
    a.insurerId === b.insurerId &&
    a.payerPlanId === b.payerPlanId &&
    a.planName === b.planName &&
    a.memberId === b.memberId &&
    a.copagoCents === b.copagoCents &&
    sameTime(a.validUntil, b.validUntil)
  );
}

/**
 * «Su cobertura difiere de la que creó el import». El import crea a lo sumo una (§B.4), así que «igual» = exactamente
 * esa y ninguna más. Una cobertura AGREGADA después también cuenta como cambio: alguien trabajó la ficha.
 */
export function coverageChanged(
  current: readonly CoverageFingerprint[],
  imported: CoverageFingerprint | null,
): boolean {
  if (imported === null) return current.length > 0;
  return current.length !== 1 || !sameCoverage(current[0], imported);
}

/**
 * Archivar o mantener un paciente del lote. Los motivos se acumulan (el reporte y la vista los listan todos) en orden
 * estable: relaciones en el orden de §B.8, después cuenta del portal, edición y cobertura.
 *
 * - No creado por este lote → `not_created` y nada más: C-IMP6 deshace SOLO creados; los «completar vacíos» y los
 *   reactivados quedan (los datos completados no se revierten, se listan).
 * - Ya archivado → `archived`: §B.8 opera sobre «pacientes no archivados del lote»; si alguien lo archivó a mano no
 *   le pisamos el motivo.
 * - Sin `appliedAt` no hay contra qué comparar `updatedAt`: se mantiene como `edited` (ante la duda, no archivar).
 */
export function decideUndo(f: UndoPatientFacts): UndoDecision {
  if (f.importBatchId !== f.batchId) return { patientId: f.patientId, action: "KEEP", reasons: ["not_created"] };
  if (f.archivedAt !== null) return { patientId: f.patientId, action: "KEEP", reasons: ["archived"] };

  const reasons: UndoKeepReason[] = [];
  for (const r of UNDO_RELATIONS) {
    if ((f.relations[r.reason] ?? 0) > 0) reasons.push(r.reason);
  }
  if (f.userId !== null) reasons.push("portal_account");
  // `>` estricto: el commit escribe `createdAt = updatedAt = appliedAt = T` (§B.7.5/9), así que «igual» es intacto.
  // ZB-6 (ZF1): con un turno NO se suma «edited»: el trigger `Booking_import_autoassign` (M30, C-IMP7) mueve `updatedAt`
  // al auto-asignar en el primer turno, y la vista del lote mostraba «Se mantuvieron 1» con dos motivos de 1 paciente
  // cada uno. La ficha se mantiene igual (por el turno); lo que se pierde es solo el segundo motivo si además alguien
  // la editó a mano. Sin turno, cualquier `updatedAt` posterior sigue siendo «edited».
  const hasBooking = (f.relations.booking ?? 0) > 0;
  if (!hasBooking && (f.appliedAt === null || f.updatedAt.getTime() > f.appliedAt.getTime())) reasons.push("edited");
  if (coverageChanged(f.coverages, f.importedCoverage)) reasons.push("coverage_changed");

  return { patientId: f.patientId, action: reasons.length === 0 ? "ARCHIVE" : "KEEP", reasons };
}

// ── Ventana (C-IMP6: 7 días) ────────────────────────────────────────────────

export const UNDO_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `undoUntil = committedAt + 7 días` (§B.7). Son 7×24 h exactas sobre el instante, no días calendario AR: la ventana
 * es un plazo, no una fecha de agenda, y así no depende del huso del host.
 */
export function undoUntilFor(committedAt: Date): Date {
  return new Date(committedAt.getTime() + UNDO_WINDOW_DAYS * DAY_MS);
}

export type UndoBatchState = {
  status: ImportBatchStatus;
  undoUntil: Date | null;
  purgedAt: Date | null;
};

export type UndoWindowState =
  | { ok: true; daysLeft: number }
  | { ok: false; reason: "not_committed" | "expired" | "undone" | "purged" };

/**
 * ¿Se puede (seguir) deshaciendo? `UNDOING` también vale: el deshacer va por tramos de 500 y uno cortado se reanuda.
 * El vencimiento es exclusivo (`now < undoUntil`); la purga (§B.10) corre al vencer, pero si por algún motivo se
 * purgó antes, sin `source`/`data` el lote ya no se puede listar con sentido. `daysLeft` redondea hacia arriba para
 * el copy («Podés deshacerla durante N días más»).
 */
export function undoWindowState(batch: UndoBatchState, now: Date): UndoWindowState {
  if (batch.status === "UNDONE") return { ok: false, reason: "undone" };
  if (batch.purgedAt !== null) return { ok: false, reason: "purged" };
  if ((batch.status !== "COMMITTED" && batch.status !== "UNDOING") || batch.undoUntil === null) {
    return { ok: false, reason: "not_committed" };
  }
  const left = batch.undoUntil.getTime() - now.getTime();
  if (left <= 0) return { ok: false, reason: "expired" };
  return { ok: true, daysLeft: Math.ceil(left / DAY_MS) };
}

// ── Reimportación (§B.8 última oración, D-IMP-1) ────────────────────────────

export type ReimportFacts = {
  archivedAt: Date | null;
  archivedReason: string | null;
  updatedAt: Date;
  userId: string | null;
  relations: Partial<Record<UndoRelation, number>>;
};

/**
 * Un paciente que el archivo nuevo encuentra por externalId: «si sigue intacto desde el deshacer (`updatedAt =
 * archivedAt` y sin relacionados) se pisa con el archivo nuevo, si no «completar vacíos»». Intacto exige además que
 * siga archivado por `import_undo` (si lo restauraron o archivaron a mano, alguien decidió algo) y sin cuenta del
 * portal. D-IMP-1: los datos eran del propio import, así que pisarlos no pierde nada cargado por una persona.
 */
export function reimportMode(f: ReimportFacts): "OVERWRITE" | "FILL" {
  const intact =
    f.archivedAt !== null &&
    f.archivedReason === "import_undo" &&
    f.updatedAt.getTime() === f.archivedAt.getTime() &&
    f.userId === null &&
    UNDO_RELATIONS.every((r) => (f.relations[r.reason] ?? 0) === 0);
  return intact ? "OVERWRITE" : "FILL";
}
