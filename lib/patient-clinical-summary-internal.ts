/**
 * BC2 · HC por registro (M32, ADR-046) · sesión R-PAT (W2). Leer y escribir el RESUMEN CLÍNICO POR AUTOR
 * (`PatientClinicalSummary`: notas generales + diagnóstico activo de cada profesional sobre un paciente).
 *
 * Por qué existe: desde M32 `Patient.notes/diagnosisTitle/diagnosisNote` están CONGELADAS (las lee solo el export
 * completo del consultorio, C-HCR8). Lo que antes era «la nota y el diagnóstico del paciente» pasa a ser «Mi
 * diagnóstico» de cada autor (decisión 1 de Martin). El perfil, «Editar paciente», el alta y el diagnóstico de la agenda
 * escriben y leen acá.
 *
 * Contrato:
 *  - Lectura SOLO por el resolver (C-HCR2/C-HCR3): `summaryVisibleSql(scope, …)`. El resumen de un autor lo ven él, su
 *    custodio y a quien le compartió su HC (AUTHOR); ni el rol ni «todo el consultorio» suman.
 *  - Escritura SOLO del resumen PROPIO (autor = el profesional de quien escribe). El autor se fija en el alta y nunca se
 *    reescribe (W0-REV-1, `[HCR-AUT2]`): el `update` del upsert no lo nombra.
 *  - Nunca se borra (no hay `delete`): vaciar = los tres en NULL.
 *  - `where: { tenantId }` a mano en cada sentencia (en prod la conexión tiene BYPASSRLS).
 *  - `server-only`: reciben el scope y el autor como argumentos (un cliente podría falsificarlos).
 */
import "server-only";
import type { DbClient } from "@/lib/rls";
import { displayMemberName } from "@/lib/display-name";
import { summaryVisibleSql } from "@/lib/clinical-visibility-internal";
import { kindReadable } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import type { PatientClinicalSummaryPatch, PatientClinicalSummaryView } from "@/lib/patient-clinical-summary-types";

type SummaryRow = {
  authorPractitionerId: string;
  notes: string | null;
  diagnosisTitle: string | null;
  diagnosisNote: string | null;
  updatedAt: Date;
  fullName: string | null;
  isMember: boolean;
};

/**
 * Los resúmenes del paciente que el scope deja ver (C-HCR2), el propio primero. UNA sentencia (nombre del autor en el
 * mismo SELECT); 0 si el actor no lee HC o el paciente no está en el scope. Un resumen ajeno vacío (los tres en NULL)
 * no se devuelve; el propio sí (es «Mi diagnóstico», aunque esté vacío).
 */
export async function visibleSummariesInTx(
  tx: DbClient,
  scope: ClinicalScope,
  patientId: string
): Promise<PatientClinicalSummaryView[]> {
  if (!kindReadable(scope, "summary") || !scope.patients.has(patientId)) return [];
  const me = scope.viewerPractitionerId!;
  const rows = await tx.$queryRaw<SummaryRow[]>`
    SELECT s."authorPractitionerId", s."notes", s."diagnosisTitle", s."diagnosisNote", s."updatedAt",
           u."fullName", (m."userId" IS NOT NULL) AS "isMember"
      FROM "PatientClinicalSummary" s
      LEFT JOIN "Practitioner" p ON p.id = s."authorPractitionerId" AND p."tenantId" = s."tenantId"
      LEFT JOIN "Membership" m ON m."userId" = p."userId" AND m."tenantId" = s."tenantId"
      LEFT JOIN "UserProfile" u ON u.id = m."userId"
     WHERE s."tenantId" = ${scope.tenantId} AND s."patientId" = ${patientId}
       AND ${summaryVisibleSql(scope, "s")}
     ORDER BY (s."authorPractitionerId" = ${me}) DESC, s."updatedAt" DESC, s."authorPractitionerId" ASC`;
  return rows
    .map((r) => ({
      authorPractitionerId: r.authorPractitionerId,
      authorName: r.isMember ? displayMemberName(r.fullName) : null,
      mine: r.authorPractitionerId === me,
      notes: r.notes,
      diagnosisTitle: r.diagnosisTitle,
      diagnosisNote: r.diagnosisNote,
      updatedAt: r.updatedAt,
    }))
    .filter((s) => s.mine || s.notes !== null || s.diagnosisTitle !== null || s.diagnosisNote !== null);
}

/**
 * `undefined` = no tocar; «» o solo blancos = NULL (el CHECK de M32 rechaza un texto solo de blancos). El resto tal
 * cual, como lo guardaba `Patient` (el backfill G2 copió el texto sin recortar).
 */
function norm(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  return v.trim() === "" ? null : v;
}

/** ¿El patch cambia algo? (Todas las claves en `undefined` = no escribir.) */
export function summaryPatchIsEmpty(patch: PatientClinicalSummaryPatch): boolean {
  return patch.notes === undefined && patch.diagnosisTitle === undefined && patch.diagnosisNote === undefined;
}

/**
 * Escribe el resumen PROPIO (`authorPractitionerId` = el profesional de quien escribe: lo decide el llamador con
 * `clinicalWriteError`). Upsert por el único `(tenantId, patientId, authorPractitionerId)`; el `update` no nombra al
 * autor (W0-REV-1). Devuelve `false` si el patch no traía nada (no escribe).
 */
export async function upsertAuthorSummaryInTx(
  tx: DbClient,
  args: { tenantId: string; patientId: string; authorPractitionerId: string; patch: PatientClinicalSummaryPatch }
): Promise<boolean> {
  if (summaryPatchIsEmpty(args.patch)) return false;
  const notes = norm(args.patch.notes);
  const diagnosisTitle = norm(args.patch.diagnosisTitle);
  const diagnosisNote = norm(args.patch.diagnosisNote);
  const changes = {
    ...(notes !== undefined ? { notes } : {}),
    ...(diagnosisTitle !== undefined ? { diagnosisTitle } : {}),
    ...(diagnosisNote !== undefined ? { diagnosisNote } : {}),
  };
  // Solo vaciar (todo lo que llega es NULL): no se crea una fila vacía. «Editar paciente» reenvía siempre las tres claves
  // (con lo que mostró: el resumen propio, vacío si no había); sin esto cada guardado de un teléfono dejaba un resumen
  // vacío por profesional. Si existe, se vacía; si no, no hay nada que hacer.
  if (notes == null && diagnosisTitle == null && diagnosisNote == null) {
    const n = await tx.patientClinicalSummary.updateMany({
      where: { tenantId: args.tenantId, patientId: args.patientId, authorPractitionerId: args.authorPractitionerId },
      data: changes,
    });
    return n.count > 0;
  }
  await tx.patientClinicalSummary.upsert({
    where: {
      tenantId_patientId_authorPractitionerId: {
        tenantId: args.tenantId,
        patientId: args.patientId,
        authorPractitionerId: args.authorPractitionerId,
      },
    },
    create: {
      tenantId: args.tenantId,
      patientId: args.patientId,
      authorPractitionerId: args.authorPractitionerId,
      notes: notes ?? null,
      diagnosisTitle: diagnosisTitle ?? null,
      diagnosisNote: diagnosisNote ?? null,
    },
    update: changes,
  });
  return true;
}

/**
 * El resumen de UN autor (para C-HCR9: el turno nuevo se autocompleta solo con el diagnóstico del profesional del
 * turno; lo puede usar R-AG). Sin pasar por el scope a propósito: el llamador decide que el autor es el profesional del
 * turno que se está creando, y el texto va a SU turno (no se proyecta a otro). Una sentencia.
 */
export async function authorSummaryInTx(
  tx: DbClient,
  args: { tenantId: string; patientId: string; authorPractitionerId: string }
): Promise<{ diagnosisTitle: string | null; diagnosisNote: string | null } | null> {
  return tx.patientClinicalSummary.findFirst({
    where: { tenantId: args.tenantId, patientId: args.patientId, authorPractitionerId: args.authorPractitionerId },
    select: { diagnosisTitle: true, diagnosisNote: true },
  });
}
