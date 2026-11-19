/**
 * CF6d · QF-PAT (C-QF-NOTE2/3, ADR-055): lectura de la «Nota del consultorio» para el PERFIL y copys de la action.
 *
 * Por qué un módulo aparte y `server-only`:
 *  - El perfil (`patientCoreInTx`) y la action (`setPatientOfficeNote`) arman la MISMA vista (`PatientOfficeNoteView`):
 *    si cada uno buscara el nombre del editor a su manera, el «Editada por…» que ve la Secretaria después de guardar
 *    podría no ser el que ve al recargar.
 *  - Un export de un `"use server"` es un endpoint RPC: estas funciones reciben `tx` y `tenantId` como argumentos (un
 *    cliente podría falsificarlos), así que no pueden vivir en `lib/patient-office-note.ts`.
 *
 * C-QF-NOTE8: `officeNote*` solo se lee en la lista cerrada de archivos (este es uno). Ninguna función de acá loguea ni
 * audita el texto.
 */
import "server-only";
import { displayUserName } from "@/lib/display-name";
import type { DbClient } from "@/lib/rls";
import type { PatientOfficeNoteView } from "@/lib/patients-types";

/**
 * Las 3 columnas de M40 para un `select` de Prisma. Van en la MISMA sentencia que ya lee el paciente (ramas `admin` y
 * `basic` del perfil; la `full` las trae con todo `Patient`): +0 sentencias por la nota en sí.
 */
export const OFFICE_NOTE_SELECT = {
  officeNote: true,
  officeNoteUpdatedAt: true,
  officeNoteUpdatedByUserId: true,
} as const;

export type OfficeNoteColumns = {
  officeNote: string | null;
  officeNoteUpdatedAt: Date | null;
  officeNoteUpdatedByUserId: string | null;
};

/** Copys de la action que no son literales del contrato (los literales están en `OFFICE_NOTE_COPY`, QF-K). */
export const OFFICE_NOTE_ACTION_COPY = {
  invalid: "Datos inválidos.",
  notFound: "No encontramos al paciente.",
  forbidden: "No tenés acceso a este paciente.",
  failed: "No pudimos guardar la nota. Probá de nuevo.",
} as const;

/** Largo en code points (= `char_length` del CHECK de M40), para el audit (nunca el texto). */
export function officeNoteLength(note: string | null): number {
  return note === null ? 0 : [...note].length;
}

/**
 * Nombre del que editó, por su membresía EN ESTE consultorio (C-QF-NOTE2: `Membership { tenantId, userId }` +
 * `displayMemberName`; desde ZB-8, `displayUserName`). UNA sentencia con JOIN: un `select` anidado de Prisma 5 (sin `relationJoins`) corre una
 * sentencia por relación y el perfil `full` está en su techo (pf2-profile-budget). Sin membresía acá → `null` (el
 * `officeNoteUpdatedByUserId` es un rastro sin FK: no se le busca el nombre en `UserProfile` a secas, porque podría ser
 * alguien de otro consultorio). Una membresía archivada o deshabilitada sigue dando el nombre: el sello es historia.
 */
export async function officeNoteEditorNameInTx(tx: DbClient, tenantId: string, userId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ fullName: string | null }[]>`
    SELECT u."fullName"
      FROM "Membership" m
      JOIN "UserProfile" u ON u."id" = m."userId"
     WHERE m."tenantId" = ${tenantId} AND m."userId" = ${userId}
     LIMIT 1`;
  // ZB-8 de CF6d (QF-PAT-D5): `displayUserName` y no `displayMemberName`: el editor puede ser una Secretaria o Facturación,
  // y sin nombre firmaba «Profesional sin nombre» (un rol que no tiene). Desvío mínimo del literal de C-QF-NOTE2.
  return rows.length === 0 ? null : displayUserName(rows[0].fullName);
}

/**
 * La vista del perfil desde las 3 columnas. Sin sello → `null` y +0 sentencias; con sello, +1 (el nombre). C-QF-NOTE2:
 * «+1 sentencia solo si hay sello».
 */
export async function officeNoteViewInTx(
  tx: DbClient,
  tenantId: string,
  cols: OfficeNoteColumns
): Promise<PatientOfficeNoteView | null> {
  if (cols.officeNoteUpdatedAt === null) return null;
  const iso = cols.officeNoteUpdatedAt.toISOString();
  const editedByName = cols.officeNoteUpdatedByUserId
    ? await officeNoteEditorNameInTx(tx, tenantId, cols.officeNoteUpdatedByUserId)
    : null;
  return { text: cols.officeNote, stamp: iso, editedAtIso: iso, editedByName };
}
