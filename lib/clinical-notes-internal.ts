import "server-only";
import type { Prisma } from "@prisma/client";
import { capabilitiesForActor } from "@/lib/authz";
import { canReadClinicalNotes, canWriteClinicalNotes, permissionsFor } from "@/lib/clinical-notes-logic";
import type { ClinicalNoteDTO, ImportSourceDTO } from "@/lib/clinical-notes-types";
import { isLateEntry } from "@/lib/diagnoses-logic";
import type { DiagnosisSnapshot } from "@/lib/diagnoses-types";
import type { HcDoc } from "@/lib/hc-doc";
import type { DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { modulesFor } from "@/lib/tenant-modules";
import { patientAccessFor, type AccessLevel } from "@/lib/visibility";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { clinicalVisible, emptyClinicalScope } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";

/**
 * EV2 (C-EV2-3) · Núcleo server-only de evoluciones: el gate único y la proyección de la nota. Lo usan las escrituras
 * (`lib/clinical-notes.ts`), las lecturas (`lib/clinical-notes-read.ts`) y la impresión (`-print-internal.ts`), para que
 * ninguna superficie decida «quién ve la HC» por su cuenta (el error clásico: una que se olvida de `clinical.read` y le
 * abre la evolución a la Secretaria, que tiene acceso `admin` a todos los pacientes).
 */

export type ClinicalNoteGate = {
  access: AccessLevel;
  /** Puerta POR PACIENTE (`clinical.read` + `full` de datos). Qué ficha se ve la decide `scope` (C-HCR2). */
  canRead: boolean;
  /** Escribir HC PROPIA (C-HCR1). Sobre lo ajeno deciden `amendDecision`/`voidDecision` con `custodyAuthorIds`. */
  canWrite: boolean;
  /**
   * BC2 (C-HCR3, AUDIT §5.54 enmendado: «el gate devuelve también el scope»). El scope del resolver ÚNICO sobre ESTE
   * paciente, cargado en la MISMA tx (1 sentencia; 0 si `!canRead`). Todo lector de fichas filtra con él: autor,
   * custodia, atajo AUTHOR, grant NOTE de la raíz o equipo del plan. Ni el rol ni `sharedPatientView` suman.
   */
  scope: ClinicalScope;
  /**
   * CUSTODY(autor → actor) vivos sobre el paciente (`scope.patients.get(id).custodyOf`): anular/enmendar lo ajeno es
   * solo del autor o su custodio (EV2-D15 enmendada, PA-4). Reemplaza al viejo `isClinicalOwner` (el Titular ya no).
   */
  custodyAuthorIds: ReadonlySet<string>;
};

const NO_AUTHORS: ReadonlySet<string> = new Set();

function closedGate(actor: Actor, access: AccessLevel): ClinicalNoteGate {
  // Scope vacío SIN ir a la base: `canRead: false` cierra todos los fragmentos (FALSE / `id IN []`).
  const scope = emptyClinicalScope({
    tenantId: actor.tenantId,
    viewerUserId: actor.userId,
    viewerPractitionerId: null,
    canRead: false,
    modules: modulesFor(actor.entitlements),
  });
  return { access, canRead: false, canWrite: false, scope, custodyAuthorIds: NO_AUTHORS };
}

/**
 * Gate único: módulo `evoluciones` (`modulesFor(actor.entitlements)`), caps de `capabilitiesForActor(actor)` (0
 * queries: sale de `actor.membership`; soporte = SUPPORT_CAPS, sin clínico) y `patientAccessFor(actor, patientId, tx)`.
 * Paciente de otro consultorio → access "none" → todo false.
 *
 * Sin el módulo no se toca la base (mismo orden que los gates de Planes, lib/plan-authz-internal.ts): todo cerrado y
 * access "none". BC2 (C-HCR1/C-HCR3): `canRead` abre la HC del PACIENTE (los datos), no la de otros autores: con
 * `canRead` se carga el scope del resolver (+1 sentencia por request, el presupuesto de C-HCR3) y cada lector filtra
 * sus fichas con él. Sin `canRead` no se consulta (un no lector nunca paga la sentencia ni ve nada).
 */
export async function clinicalNoteGateInTx(tx: DbClient, actor: Actor, patientId: string): Promise<ClinicalNoteGate> {
  if (!modulesFor(actor.entitlements).has("evoluciones")) return closedGate(actor, "none");
  const [caps, access] = await Promise.all([capabilitiesForActor(actor), patientAccessFor(actor, patientId, tx)]);
  const canRead = canReadClinicalNotes(caps, access);
  if (!canRead) return closedGate(actor, access);
  const scope = await loadClinicalScope(tx, actor, [patientId]);
  return {
    access,
    canRead,
    canWrite: canWriteClinicalNotes(caps, access, actor.practitionerId),
    scope,
    custodyAuthorIds: scope.patients.get(patientId)?.custodyOf ?? NO_AUTHORS,
  };
}

/** Lo mínimo de una nota para decidir si se ve (C-HCR2): ids, nunca contenido. */
export type NoteVisibilityRow = { id: string; patientId: string; authorPractitionerId: string; amendsNoteId: string | null };

/**
 * ¿El actor ve ESTA nota? (C-HCR2: la enmienda hereda de su raíz). Raíz → regla pura sobre el scope (0 sentencias);
 * enmienda → 1 sentencia para el autor de su raíz (solo ids). Lo usan las lecturas puntuales (historial) y las
 * escrituras sobre una nota existente (editar, enmendar, anular): una nota que no se ve responde como «no podés»
 * (copy único, no revela si está anulada ni de quién es).
 */
export async function noteVisibleInTx(tx: DbClient, scope: ClinicalScope, tenantId: string, n: NoteVisibilityRow): Promise<boolean> {
  if (!scope.canRead) return false;
  if (n.amendsNoteId === null) {
    return clinicalVisible(scope, { kind: "note", patientId: n.patientId, rootId: n.id, rootAuthorPractitionerId: n.authorPractitionerId });
  }
  const root = await tx.clinicalNote.findFirst({
    where: { id: n.amendsNoteId, tenantId, patientId: n.patientId },
    select: { id: true, authorPractitionerId: true },
  });
  return root !== null && clinicalVisible(scope, { kind: "note", patientId: n.patientId, rootId: root.id, rootAuthorPractitionerId: root.authorPractitionerId });
}

/** `select` único de la nota + proyección mínima del turno (escalares + booking.service.name). Sin `idempotencyKey`. */
export const CLINICAL_NOTE_SELECT = {
  id: true,
  patientId: true,
  bookingId: true,
  amendsNoteId: true,
  kind: true,
  title: true,
  body: true,
  occurredAt: true,
  authorUserId: true,
  authorPractitionerId: true,
  authorName: true,
  revision: true,
  voidedAt: true,
  voidedByUserId: true,
  voidReason: true,
  createdAt: true,
  updatedAt: true,
  // FC (M14, C-FC3): contenido (bodyDoc, diagnoses) e identidad (authorLicense, importSource) de la ficha.
  bodyDoc: true,
  diagnoses: true,
  authorLicense: true,
  importSource: true,
  booking: {
    select: { id: true, scheduledFor: true, status: true, service: { select: { name: true } } },
  },
} as const satisfies Prisma.ClinicalNoteSelect;

export type ClinicalNoteSelected = Prisma.ClinicalNoteGetPayload<{ select: typeof CLINICAL_NOTE_SELECT }>;

/**
 * FC · `importSource` guardado (`{v:1, ...ImportSourceInput, importedAt}`, regla 4 de C-FC3) → DTO. Solo lo que la UI
 * muestra («Importada de informe.docx · parte 2 de 3»): `fileSize`, `fileLastModified` y `batchId` quedan en la base
 * (auditoría del import), no viajan al cliente. Forma inesperada → null (mejor sin marca que un 500 en la HC).
 */
function toImportSourceDTO(raw: Prisma.JsonValue | null): ImportSourceDTO | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, Prisma.JsonValue>;
  if (o.kind !== "docx" || typeof o.fileName !== "string" || typeof o.importedAt !== "string") return null;
  const part = typeof o.part === "number" ? o.part : 1;
  const parts = typeof o.parts === "number" ? o.parts : 1;
  return { kind: "docx", fileName: o.fileName, importedAt: o.importedAt, part, parts };
}

/**
 * Proyección de permisos (BC2): `custodyAuthorIds` = los autores de los que el actor es custodio sobre el paciente
 * (`gate.custodyAuthorIds`); el viejo `isClinicalOwner` ya no existe (EV2-D15 enmendada, decisión 7).
 */
export type NoteDtoCtx = { actorUserId: string; custodyAuthorIds: ReadonlySet<string> | null; canWrite: boolean; now: Date };

/**
 * `bodyDoc` y `diagnoses` se guardan YA re-armados por el server (`validateHcDoc`, `resolveDiagnosesInTx`) y la base
 * los acota con CHECK (M14): acá solo se tipan, no se re-validan en cada lectura (la timeline lee hasta 50 por página).
 */
export function toClinicalNoteDTO(
  row: ClinicalNoteSelected,
  ctx: NoteDtoCtx
): ClinicalNoteDTO {
  // El CHECK de anulación es todo o nada; igual se exige el trío para no inventar un `voided` a medias.
  const voided =
    row.voidedAt && row.voidedByUserId && row.voidReason != null
      ? { at: row.voidedAt.toISOString(), byUserId: row.voidedByUserId, reason: row.voidReason }
      : null;
  return {
    id: row.id,
    patientId: row.patientId,
    bookingId: row.bookingId,
    amendsNoteId: row.amendsNoteId,
    kind: row.kind,
    title: row.title,
    body: row.body,
    occurredAt: row.occurredAt.toISOString(),
    author: { userId: row.authorUserId, practitionerId: row.authorPractitionerId, name: row.authorName },
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    voided,
    booking: row.booking
      ? {
          id: row.booking.id,
          scheduledFor: row.booking.scheduledFor.toISOString(),
          status: row.booking.status,
          serviceName: row.booking.service?.name ?? null,
        }
      : null,
    permissions: permissionsFor(
      {
        authorUserId: row.authorUserId,
        // BC2 (C-HCR7): la custodia va de profesional a profesional.
        authorPractitionerId: row.authorPractitionerId,
        createdAt: row.createdAt,
        voidedAt: row.voidedAt,
        amendsNoteId: row.amendsNoteId,
      },
      { actorUserId: ctx.actorUserId, custodyAuthorIds: ctx.custodyAuthorIds, canWrite: ctx.canWrite, now: ctx.now }
    ),
    bodyDoc: (row.bodyDoc as HcDoc | null) ?? null,
    diagnoses: Array.isArray(row.diagnoses) ? (row.diagnoses as unknown as DiagnosisSnapshot[]) : [],
    authorLicense: row.authorLicense,
    importSource: toImportSourceDTO(row.importSource),
    lateEntry: isLateEntry({ importSource: row.importSource, createdAt: row.createdAt, occurredAt: row.occurredAt }),
    // [FC-2b] lo llena la lectura con el LEFT JOIN LATERAL del documento vivo (C-FC3 «Lecturas»); hasta entonces, null.
    sharedDocument: null,
  };
}
