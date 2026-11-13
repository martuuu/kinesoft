/**
 * BC2 W1 · K-GRANT (ADR-046, M32; `wip-20/bc-design-hcr.md` C-HCR5..C-HCR7, D-HCR-2) · tipos, zod, copy y lógica PURA de
 * los permisos de historia clínica (`ClinicalAccessGrant`). Lo importan las actions (`lib/clinical-grants.ts`, "use
 * server": solo exporta funciones async), su núcleo server-only (`lib/clinical-grants-internal.ts`) y la UI de W3
 * (`components/clinical-share/*`, U-PAT, U-PLAN, U-CFG). Sin Prisma ni `next/*`: puede llegar al bundle del cliente.
 *
 * Contrato que esto implementa (literal, manda):
 *   - C-HCR5: comparten solo el autor o su custodio. El destinatario debe ser un profesional clínico, activo, del
 *     consultorio y distinto del autor. Nunca se comparte lo de otro autor. Los grants se revocan y nunca se borran.
 *     Audit `hc.grant`/`hc.revoke`, sin texto.
 *   - C-HCR6: compartir el plan (`PLAN`) hace que los dos lo sigan; el suplente queda «Pendiente de confirmar» hasta que
 *     lo confirma el responsable o un miembro del equipo (responsable ∪ grants PLAN ∪ custodio).
 *   - C-HCR7: el Titular (`account.manage`, 2FA, audit) transfiere la HC de un profesional que se fue: un `CUSTODY` por
 *     paciente. El Titular ve solo conteos, nunca contenido.
 *   - D-HCR-2: «Revocar todo» corta el atajo y OFRECE revocar también los compartidos por registro (`includeRecords`).
 */
import { z } from "zod";
import type {
  ClinicalGrantRevokeReason,
  ClinicalGrantScope,
  ClinicalGrantSource,
} from "@/lib/clinical-visibility-types";

// ─── Vocabulario de la base (TEXT + CHECK en M32; sin enums) ───────────────────────────────────────────────────────
// Los NOMBRES de los tipos son de K-SCOPE (`lib/clinical-visibility-types.ts`, escrito primero en W1 para que todas las
// sesiones importen lo mismo); acá solo se re-exportan y se suman las listas para zod/tests.
export type { ClinicalGrantRevokeReason, ClinicalGrantScope, ClinicalGrantSource };

export const CLINICAL_GRANT_SCOPES = ["AUTHOR", "NOTE", "FILE", "PLAN", "CUSTODY"] as const satisfies readonly ClinicalGrantScope[];
/** `PATIENT_SHARE` es SOLO del backfill de M32: el código nuevo nunca lo escribe (handoff de HCR-MIG). */
export const CLINICAL_GRANT_SOURCES = [
  "MANUAL",
  "PATIENT_SHARE",
  "PLAN_HANDOFF",
  "CUSTODY_TRANSFER",
] as const satisfies readonly ClinicalGrantSource[];
export const CLINICAL_GRANT_REVOKE_REASONS = [
  "MANUAL",
  "REVOKE_ALL",
  "SUPERSEDED",
  "CUSTODY_ENDED",
] as const satisfies readonly ClinicalGrantRevokeReason[];

/** Lo que se comparte «por registro» desde la UI («Solo yo» / «Compartida con…»). */
export type ClinicalRecordShareKind = "NOTE" | "FILE";

// ─── Copy (voseo, sin jerga; los textos del P0001 del trigger se mapean acá y nunca se muestran crudos) ────────────

export const CLINICAL_GRANT_COPY = {
  invalid: "Datos inválidos.",
  generic: "No pudimos guardar el cambio. Probá de nuevo.",
  notClinical: "Solo un profesional que atiende puede compartir historia clínica.",
  patientNotFound: "Paciente no encontrado.",
  recordNotFound: "No encontramos ese registro. Actualizá la página.",
  notAuthor: "Solo quien lo escribió (o quien tiene su historia clínica a cargo) puede compartirlo.",
  noteNotShareable: "Esa ficha no se puede compartir: está anulada o no es tuya.",
  fileNotShareable: "Ese archivo no se puede compartir: no tiene autor o no es tuyo.",
  recipientInvalid: "Elegí un profesional que atienda en el consultorio.",
  recipientSelf: "Elegí a otro profesional: esa persona ya la ve.",
  alreadyShared: "Ya estaba compartido con ese profesional.",
  grantNotFound: "No encontramos ese permiso. Actualizá la página.",
  alreadyRevoked: "Ya estaba revocado.",
  revokeForbidden: "Solo quien compartió (o quien tiene esa historia clínica a cargo) puede revocarlo.",
  planNotFound: "No encontramos ese plan. Actualizá la página.",
  planForbidden: "Solo el responsable del plan (o quien tiene su historia clínica a cargo) puede compartirlo.",
  custodyForbidden: "Solo el titular del consultorio puede transferir la historia clínica.",
  custodyFromActive: "Solo se transfiere la historia clínica de alguien que ya no atiende en el consultorio.",
  custodyFromNotFound: "No encontramos a ese profesional.",
  custodySame: "Elegí a otro profesional: no puede recibir su propia historia clínica.",
  /** W1-REV-1 (INT-W1, default seguro; lo confirma Martin): el Titular no se nombra custodio salvo que sea el único que atiende. */
  custodySelf: "Elegí a otro profesional que atienda: la historia clínica de quien se fue no la recibe el/la titular mientras haya otro profesional en el consultorio.",
  custodyNothing: "Ese profesional no tiene historia clínica para transferir.",
  sessionNotFound: "No encontramos esa sesión. Actualizá la página.",
  sessionNothingToConfirm: "Esa sesión no tiene nada pendiente de confirmar.",
  sessionSelfConfirm: "La sesión la tiene que confirmar otro profesional del equipo del plan.",
  sessionConfirmForbidden: "Solo el responsable del plan o alguien del equipo puede confirmar esta sesión.",
} as const;

// ─── Inputs (zod; las actions reciben `unknown` del cliente) ───────────────────────────────────────────────────────

const Id = z.string().trim().min(1).max(64);
/** Hasta 20 destinatarios por llamada (el equipo de un consultorio grande); deduplicados en la action. */
const Grantees = z.array(Id).min(1).max(20);

/** «Compartida con…» de una ficha (raíz o enmienda: se comparte la RAÍZ) o de un archivo. */
export const ShareClinicalRecordInput = z.object({
  kind: z.enum(["NOTE", "FILE"]),
  recordId: Id,
  granteePractitionerIds: Grantees,
});
export type ShareClinicalRecordInputRaw = z.input<typeof ShareClinicalRecordInput>;

/**
 * «Compartir mi HC con…» (atajo AUTHOR: lo cargado y lo que venga). `authorPractitionerId` solo lo manda un custodio que
 * comparte la HC del profesional que se fue; sin él, el autor es quien llama.
 */
export const ShareAuthorRecordInput = z.object({
  patientId: Id,
  granteePractitionerIds: Grantees,
  authorPractitionerId: Id.optional(),
});
export type ShareAuthorRecordInputRaw = z.input<typeof ShareAuthorRecordInput>;

/** «Seguir el plan con…» (PLAN). */
export const ShareClinicalPlanInput = z.object({
  programId: Id,
  granteePractitionerIds: Grantees,
});
export type ShareClinicalPlanInputRaw = z.input<typeof ShareClinicalPlanInput>;

export const RevokeClinicalGrantInput = z.object({ grantId: Id });
export type RevokeClinicalGrantInputRaw = z.input<typeof RevokeClinicalGrantInput>;

/** D-HCR-2: corta el atajo hacia `granteePractitionerId`; con `includeRecords` también los NOTE/FILE del mismo autor. */
export const RevokeAllClinicalGrantsInput = z.object({
  patientId: Id,
  granteePractitionerId: Id,
  includeRecords: z.boolean().default(false),
  authorPractitionerId: Id.optional(),
});
export type RevokeAllClinicalGrantsInputRaw = z.input<typeof RevokeAllClinicalGrantsInput>;

/** C-HCR7: la HC de `fromPractitionerId` (que ya no atiende) pasa a la custodia de `toPractitionerId`. */
export const TransferClinicalCustodyInput = z.object({
  fromPractitionerId: Id,
  toPractitionerId: Id,
});
export type TransferClinicalCustodyInputRaw = z.input<typeof TransferClinicalCustodyInput>;

export const ConfirmSessionClinicalInput = z.object({ sessionId: Id });
export type ConfirmSessionClinicalInputRaw = z.input<typeof ConfirmSessionClinicalInput>;

export const ListPatientClinicalGrantsInput = z.object({ patientId: Id });
export type ListPatientClinicalGrantsInputRaw = z.input<typeof ListPatientClinicalGrantsInput>;

// ─── DTOs (solo ids, nombres de profesionales y conteos: nunca contenido clínico) ─────────────────────────────────

export type ClinicalGrantShareResult = {
  /** Grants nuevos (uno por destinatario que no lo tenía). */
  created: number;
  /** Destinatarios que ya lo tenían vivo (doble clic, otra pestaña): no es error. */
  alreadyShared: number;
  grantIds: string[];
};

export type ClinicalGrantRevokeResult = { revokedAt: string };

export type ClinicalGrantRevokeAllResult = {
  /** 0 o 1: el atajo AUTHOR hacia ese profesional. */
  revokedAuthor: number;
  /** NOTE/FILE revocados (solo con `includeRecords`). */
  revokedRecords: number;
  /** NOTE/FILE que SIGUEN vivos hacia ese profesional: la UI ofrece revocarlos (D-HCR-2). */
  remainingRecords: number;
};

export type ClinicalGrantPerson = { practitionerId: string; name: string };

/** Un permiso vivo que quien mira PUEDE revocar (es el autor o su custodio, o el responsable del plan). */
export type ClinicalGrantDTO = {
  id: string;
  scope: Exclude<ClinicalGrantScope, "CUSTODY">;
  source: ClinicalGrantSource;
  authorPractitionerId: string;
  grantee: ClinicalGrantPerson;
  noteId: string | null;
  fileId: string | null;
  programId: string | null;
  createdAt: string;
};

export type PatientClinicalGrantsView = {
  grants: ClinicalGrantDTO[];
  /** Profesionales que pueden recibir un permiso (atienden, activos, distintos de quien mira). */
  recipients: ClinicalGrantPerson[];
};

/** C-HCR7: el Titular ve SOLO conteos. */
export type CustodyTransferResult = {
  /** Pacientes que quedaron con custodia hacia el destino (nuevos + los que ya la tenían). */
  patients: number;
  created: number;
  /** Custodias vivas hacia OTRO profesional que se revocaron (`SUPERSEDED`). */
  superseded: number;
};

export type CustodyCandidateDTO = {
  practitionerId: string;
  name: string;
  /** Pacientes con historia clínica de ese profesional (conteo, sin contenido). */
  patients: number;
  /** De esos, cuántos ya tienen custodia viva (y hacia quién, con su conteo). */
  custodians: Array<ClinicalGrantPerson & { patients: number }>;
};

export type CustodyCandidatesView = {
  candidates: CustodyCandidateDTO[];
  recipients: ClinicalGrantPerson[];
};

export type ConfirmSessionClinicalResult = { confirmedAt: string };

// ─── Lógica pura ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * C-HCR5: ¿quien llama puede actuar como `author`? Es el autor, o tiene una custodia VIVA de ese autor sobre el
 * paciente (`custodyAuthors`, resuelta por paciente en la tx). Un actor sin profesional (Secretaria, Facturación,
 * soporte, Titular sin agenda) nunca: compara contra null a propósito (nunca `null === null`).
 */
export function canActAsAuthor(
  actor: { practitionerId: string | null },
  authorPractitionerId: string | null,
  custodyAuthors: ReadonlySet<string>
): boolean {
  const me = actor.practitionerId;
  if (!me || !authorPractitionerId) return false;
  return me === authorPractitionerId || custodyAuthors.has(authorPractitionerId);
}

/**
 * Responsable clínico de un plan (C-HCR6): el `practitionerId` del plan, o el profesional a cargo del paciente si el
 * plan es legacy (sin responsable). `null` = nadie (legacy sin a cargo): nadie lo comparte.
 */
export function planResponsibleOf(args: {
  programPractitionerId: string | null;
  patientAssignedPractitionerId: string | null;
}): string | null {
  return args.programPractitionerId ?? args.patientAssignedPractitionerId ?? null;
}

/**
 * Error de la base de `ClinicalAccessGrant` / `Session` → copy, o `null` si no es uno conocido. El trigger corre ANTES
 * que los CHECK y las FK (HCR-MIG-H2): primero el texto del P0001 (contrato del handoff de HCR-MIG, solo ids), después
 * 23505 (único parcial de vivos = «ya está compartido»), 23514 (forma) y 23503 (FK compuesta = registro ajeno).
 */
export function clinicalGrantDbErrorCopy(e: { code?: string | null; message?: string | null }): string | null {
  const code = e.code ?? "";
  const msg = e.message ?? "";
  const C = CLINICAL_GRANT_COPY;
  if (/no atiende en este consultorio/.test(msg)) return C.recipientInvalid;
  if (/no es una raíz vigente de ese autor/.test(msg)) return C.noteNotShareable;
  if (/el archivo .* no es de ese autor/.test(msg)) return C.fileNotShareable;
  if (/revocado = congelado/.test(msg)) return C.alreadyRevoked;
  if (/el autor clínico no es profesional|quien confirma no es profesional/.test(msg)) return C.sessionConfirmForbidden;
  if (/nace vivo|solo se puede revocar|identidad inmutable|no se borra nunca/.test(msg)) return C.generic;
  if (code === "23505" || code === "P2002" || /ClinicalAccessGrant_\w+_live_key/.test(msg)) return C.alreadyShared;
  if (/Session_clinical_confirm_check/.test(msg)) return C.sessionSelfConfirm;
  if (code === "23514") return C.generic;
  if (code === "23503" || code === "P2003") return C.recordNotFound;
  return null;
}
