/**
 * BC2 · HC por registro (M32, ADR-046) · sesión K-SCOPE (W1). Tipos del resolver único de visibilidad clínica (C-HCR3).
 *
 * Puro: sin `server-only` y solo `import type`, así lo importan el server (`lib/clinical-visibility-internal.ts`), la
 * lógica pura (`lib/clinical-visibility-logic.ts`) y los tests. Los nombres de este archivo son CONTRATO para las otras
 * sesiones de W1 (K-VIS, K-CAP, K-GRANT) y los R-* de W2: se escribió PRIMERO para que todos importen lo mismo.
 *
 * C-HCR2 (literal): «visible(R,V) ⇔ clinical.read(V) ∧ módulo ∧ V.practitionerId ≠ null ∧ (autor(R)=V ∨
 * CUSTODY(autor→V) ∨ AUTHOR(autor→V) ∨ grant del registro raíz → V ∨ (R es del plan ∧ V ∈ equipo)). Ni el rol ni
 * `sharedPatientView` suman nada. Enmiendas, revisiones y documentos heredan de la raíz.»
 *
 * Por qué un scope POR PACIENTE: los grants AUTHOR/CUSTODY son por (paciente, autor → destinatario) (decisión 8: «Compartir
 * mi HC con X» es sobre UN paciente), así que «de qué autores veo todo» cambia de un paciente a otro.
 */
import type { TenantModule } from "@/lib/tenant-modules";

/** `ClinicalAccessGrant.scope` (TEXT + CHECK en M32; sin enum a propósito: ADD VALUE no corre en una tx). */
export type ClinicalGrantScope = "AUTHOR" | "NOTE" | "FILE" | "PLAN" | "CUSTODY";

/** `ClinicalAccessGrant.source` (CHECK de M32). `PATIENT_SHARE` es SOLO del backfill de M32: el código nuevo no lo usa. */
export type ClinicalGrantSource = "MANUAL" | "PATIENT_SHARE" | "PLAN_HANDOFF" | "CUSTODY_TRANSFER";

/** `ClinicalAccessGrant.revokeReason` (CHECK de M32). */
export type ClinicalGrantRevokeReason = "MANUAL" | "REVOKE_ALL" | "SUPERSEDED" | "CUSTODY_ENDED";

/**
 * Tipo de registro clínico y de dónde sale su autor (bc-design-hcr §C, «Autor por tipo de registro»):
 * - `note`: ClinicalNote. Enmienda, revisión (`ClinicalNoteRevision`) y documento (`PatientDocument`) heredan de la RAÍZ
 *   (`authorPractitionerId` de la raíz; un grant NOTE es siempre sobre una raíz).
 * - `file`: PatientFile → `authorPractitionerId` (NULL = sin autor: solo el export completo, PA-13).
 * - `summary`: PatientClinicalSummary («Mi diagnóstico» y notas del paciente POR AUTOR) → `authorPractitionerId`.
 * - `case`: ClinicalCase → `authorId`.
 * - `bookingText`: Booking.title/description/notes de un turno CON paciente → `Booking.practitionerId` (C-HCR9).
 * - `planClinical`: TreatmentProgram.notes, Session.notes/rpe/dolor (paIn*), EvaScore de la sesión, SessionExercise.notes
 *   → EQUIPO del plan (C-HCR6) ∪ lectores por AUTHOR/CUSTODY del responsable ∪ autor clínico de la sesión (el suplente
 *   ve lo suyo).
 * - `exerciseShare`: PatientExerciseShare (D-HCR-6, del lado del equipo; el portal no cambia) → `sharedByUserId` →
 *   `Practitioner(tenantId, userId)` (PA-3: sin columna nueva).
 * - `looseEva`: EvaScore SIN sesión (filas viejas o del check-in): sin autor registrado → el profesional a cargo del
 *   paciente (o su custodio / quien tenga su AUTHOR), como el backfill de los resúmenes (G2).
 */
export type ClinicalRecordKind =
  | "note"
  | "file"
  | "summary"
  | "case"
  | "bookingText"
  | "planClinical"
  | "exerciseShare"
  | "looseEva";

/**
 * Lo que el actor ve de UN paciente. Todo son ids (nunca contenido). Lo arma `loadClinicalScope` en una sola sentencia.
 */
export type VisibleSet = {
  patientId: string;
  /** Profesional a cargo (equipo de un plan legacy, autor de un EvaScore suelto). */
  assignedPractitionerId: string | null;
  /** Autores de los que veo TODO lo de este paciente: {yo} ∪ AUTHOR(autor→yo) ∪ CUSTODY(autor→yo). */
  authors: ReadonlySet<string>;
  /** CUSTODY(autor→yo): soy custodio de estos autores (anular/enmendar ajena, equipo del plan, compartir lo de él). */
  custodyOf: ReadonlySet<string>;
  /** AUTHOR(autor→yo) vivos (solo lectura; «Compartir mi HC con…»). */
  authorGrantsFrom: ReadonlySet<string>;
  /** `UserProfile.id` de `authors` (resuelve `PatientExerciseShare.sharedByUserId`, PA-3). Incluye al actor. */
  authorUserIds: ReadonlySet<string>;
  /**
   * Raíces con un grant NOTE vivo hacia mí. Se resuelve por `noteId` + autor ACTUAL de la nota = autor del grant
   * (W0-REV-1): un grant cuyo `authorPractitionerId` ya no coincide con el registro no abre nada.
   */
  noteIds: ReadonlySet<string>;
  /** Archivos con un grant FILE vivo hacia mí (mismo criterio: `fileId` + autor actual del archivo = autor del grant). */
  fileIds: ReadonlySet<string>;
  /**
   * Planes de los que soy EQUIPO (C-HCR6): responsable (o el a cargo si el plan es legacy) ∪ grant PLAN vivo ∪ custodio
   * del responsable. El equipo ve lo clínico, escribe y confirma al suplente.
   */
  teamProgramIds: ReadonlySet<string>;
  /** Planes cuya parte clínica leo: `teamProgramIds` ∪ AUTHOR del responsable («con el AUTHOR del responsable solo se lee»). */
  readProgramIds: ReadonlySet<string>;
  /** Scopes de los grants vivos hacia mí sobre este paciente (C-HCR1: cualquiera da `full` de DATOS; lo usa K-VIS). */
  liveGrantScopes: ReadonlySet<ClinicalGrantScope>;
};

/**
 * Scope clínico del actor sobre un conjunto de pacientes (C-HCR3). Un paciente ausente de `patients` (otro consultorio,
 * inexistente o no pedido) no tiene NADA visible: los fragmentos nunca abren un registro fuera de `patients`.
 */
export type ClinicalScope = {
  tenantId: string;
  viewerUserId: string;
  /** El profesional del actor. `null` ⇔ `canRead = false` (nunca `null === null` contra un autor). */
  viewerPractitionerId: string | null;
  /** `clinical.read` ∧ `practitionerId ≠ null`. Falso para Secretaria, Facturación, Titular sin agenda y soporte (C-HCR10). */
  canRead: boolean;
  /** Módulos del consultorio (`modulesFor(actor.entitlements)`): el «∧ módulo» de C-HCR2. */
  modules: ReadonlySet<TenantModule>;
  patients: ReadonlyMap<string, VisibleSet>;
};

/**
 * Registro a evaluar con `clinicalVisible` (la regla pura). Cada variante trae SOLO lo que hace falta para decidir:
 * ids, nunca contenido. Para una enmienda, revisión o documento se pasa la RAÍZ (`rootId` + autor de la raíz).
 */
export type ClinicalRecordRef =
  | { kind: "note"; patientId: string; rootId: string; rootAuthorPractitionerId: string }
  | { kind: "file"; patientId: string; fileId: string; authorPractitionerId: string | null }
  | { kind: "summary"; patientId: string; authorPractitionerId: string }
  | { kind: "case"; patientId: string | null; authorPractitionerId: string }
  | { kind: "bookingText"; patientId: string; bookingPractitionerId: string | null }
  | { kind: "planClinical"; patientId: string; programId: string; sessionAuthorPractitionerId?: string | null }
  | { kind: "exerciseShare"; patientId: string; sharedByUserId: string }
  | { kind: "looseEva"; patientId: string };

/** Fila cruda de la sentencia única de `loadClinicalScope` (la parsea `buildClinicalScope`, pura). */
export type ClinicalScopeRow = {
  patientId: string;
  assignedPractitionerId: string | null;
  authorGrantors: string[] | null;
  custodyGrantors: string[] | null;
  authorUserIds: string[] | null;
  noteIds: string[] | null;
  fileIds: string[] | null;
  teamProgramIds: string[] | null;
  readProgramIds: string[] | null;
  liveGrantScopes: string[] | null;
};
