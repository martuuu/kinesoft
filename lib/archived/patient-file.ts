/**
 * BC4 W2 · ARC-FILE · área «patientFile» de Archivados (`wip-20/bc-design-arc.md` C-ARC1, C-ARC2, C-ARC4 (c), C-ARC7,
 * C-ARC9; §A-6, D-ARC-5/6). La importa el dispatcher `AREAS` de `lib/archive-internal.ts` (nombre del export fijo:
 * `patientFileArea`) y `lib/files.ts` (el gate único de gestionar un archivo, `patientFileGateInTx`).
 *
 * Quién (C-ARC2): ve y restaura el AUTOR del archivo o el CUSTODIO vivo de ese autor sobre ese paciente: el mismo
 * predicado que archivar (`fileManageable` de BC2, C-HCR5/C-HCR7). Nunca «todos»: el Titular no ve archivos ajenos
 * (C-HCR2, §G-10), ni en el perfil ni acá. El núcleo solo da alcance «own» (`archiveScopeFor`); qué es «propio» lo dice
 * este archivo, en SQL para contar/listar (`manageableSql`) y con el resolver de BC2 en la tx de restaurar.
 *
 * Por qué archivar no toca Storage (C-ARC9, D-ARC-6): hasta BC4 «Eliminar» borraba primero el objeto del bucket y
 * después la fila; si el DELETE fallaba (FK RESTRICT de un grant FILE, solo lectura, carrera) quedaba la fila sin
 * estudio. Archivar es solo el UPDATE de la fila: el objeto queda en el bucket, sin URL firmada (`getDownloadUrl`
 * filtra `archivedAt IS NULL`) hasta restaurarlo, y ningún cron lo barre (D-ARC-13).
 *
 * Un archivo compartido SE archiva (§A-6, D-HCR-7 resuelto): los grants FILE quedan vivos (no se revocan) pero nadie lo
 * ve mientras esté archivado, porque cada lector de `lib/files.ts` filtra `archivedAt IS NULL`; al restaurar vuelven a
 * verlo sin hacer nada.
 *
 * PHI (C-ARC7): el título es el nombre del archivo y el subtítulo el del paciente, solo para quien lo cargó o su
 * custodio (los mismos que lo ven en el perfil). El audit lleva solo `{ patientId }`.
 *
 * Ciclo de imports (a propósito, ver ARC-FILE-H1): `lib/archive-internal.ts` importa esta área para `AREAS` y esta área
 * importa de él `restoreStamp`/`auditArchiveInTx`/`archivePageSql`, que se usan solo DENTRO de las funciones (nunca al
 * cargar el módulo). Por eso quien importe esta área tiene que importar ANTES `@/lib/archive-internal` (lo hace
 * `lib/files.ts`): si el área entra primero, `AREAS` se arma con `patientFileArea` todavía sin inicializar.
 */
import "server-only";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { auditArchiveInTx, archivePageSql, restoreStamp } from "@/lib/archive-internal";
import { ARCHIVE_COPY, type ArchiveArea, type ArchiveCtx, type ArchivedRow } from "@/lib/archive-types";
import { custodyAuthorDepartedSql, loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { clinicalVisible, isCustodianOf } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { runWithRls, type DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { patientAccessFor } from "@/lib/visibility";

export type FileAuthorRef = { id: string; patientId: string; authorPractitionerId: string | null };

/** C-HCR2: el archivo se ve si el resolver lo deja (autor ∈ autores visibles del paciente ∨ grant FILE sobre él). */
export function patientFileVisible(scope: ClinicalScope, f: FileAuthorRef): boolean {
  return clinicalVisible(scope, { kind: "file", patientId: f.patientId, fileId: f.id, authorPractitionerId: f.authorPractitionerId });
}

/**
 * Gestionar (archivar, restaurar, compartir) = el autor o su custodio (C-HCR5, C-HCR7). Un AUTHOR o un grant FILE hacia
 * mí solo deja LEER (PA-4). Sin autor (PA-13) nadie lo ve ni lo gestiona en la app. Vivía en `lib/files.ts`; se mudó
 * acá en BC4 para que archivar (files) y restaurar (esta área) usen el MISMO predicado.
 */
export function patientFileManageable(scope: ClinicalScope, f: FileAuthorRef): boolean {
  if (!patientFileVisible(scope, f) || !f.authorPractitionerId) return false;
  return f.authorPractitionerId === scope.viewerPractitionerId || isCustodianOf(scope, f.patientId, f.authorPractitionerId);
}

export type PatientFileGate = "ok" | "basic" | "notfound" | "notauthor";

/**
 * El gate de gestionar UN archivo, en la tx del write (archivar en `lib/files.ts`, restaurar acá): `full` de datos del
 * paciente (A2b-S-vis) → resolver de BC2 (lo que no se ve es «no encontrado», ni el nombre sale) → autor o custodio.
 * `basic` = sin acceso completo al paciente; `notauthor` = lo ve (grant) pero no es suyo.
 */
export async function patientFileGateInTx(tx: DbClient, actor: Actor, row: FileAuthorRef): Promise<PatientFileGate> {
  if ((await patientAccessFor(actor, row.patientId, tx)) !== "full") return "basic";
  const scope = await loadClinicalScope(tx, actor, [row.patientId]);
  if (!patientFileVisible(scope, row)) return "notfound";
  return patientFileManageable(scope, row) ? "ok" : "notauthor";
}

/**
 * Espejo SQL de `patientFileManageable` sobre TODOS los pacientes (la lista no sabe de antemano de qué pacientes): el
 * archivo es mío, o tengo una CUSTODY viva del autor sobre ese paciente y el autor ya no atiende (la misma condición que
 * `loadClinicalScope`, ZA-2). Sin profesional no matchea nada (el núcleo no da «own» sin agenda; esto es la red).
 */
function manageableSql(ctx: ArchiveCtx, f: string): Prisma.Sql {
  if (!ctx.practitionerId) return Prisma.sql`FALSE`;
  const a = Prisma.raw(f);
  return Prisma.sql`(${a}."authorPractitionerId" = ${ctx.practitionerId}
    OR EXISTS (SELECT 1 FROM "ClinicalAccessGrant" arc_g
                WHERE arc_g."tenantId" = ${a}."tenantId" AND arc_g."patientId" = ${a}."patientId"
                  AND arc_g."granteePractitionerId" = ${ctx.practitionerId} AND arc_g.scope = 'CUSTODY'
                  AND arc_g."revokedAt" IS NULL AND arc_g."authorPractitionerId" = ${a}."authorPractitionerId"
                  AND ${custodyAuthorDepartedSql(Prisma.sql`arc_g."authorPractitionerId"`, ctx.tenantId)}))`;
}

type ListedArchivedFile = {
  id: string;
  name: string;
  patientName: string | null;
  archivedAt: Date;
  byName: string | null;
};

function toRow(r: ListedArchivedFile): ArchivedRow {
  return {
    kind: "patientFile",
    id: r.id,
    title: r.name,
    subtitle: r.patientName || null,
    archivedAt: r.archivedAt.toISOString(),
    archivedByName: r.byName,
    canRestore: true,
    blockedReason: null,
  };
}

/**
 * Los archivados de un paciente que el actor gestiona (pie de Archivos del perfil, C-ARC3), con el MISMO scope ya
 * cargado por el llamador (`lib/files.ts`): una sentencia, sin tope (los de un paciente son pocos).
 */
export async function listArchivedFilesOfPatientInTx(
  tx: Prisma.TransactionClient,
  actor: Actor,
  scope: ClinicalScope,
  patientId: string
): Promise<ArchivedRow[]> {
  if (!scope.canRead || !scope.viewerPractitionerId) return [];
  // En el perfil el paciente ya está en pantalla: sin subtítulo. Quién lo gestiona lo decide el resolver ya cargado.
  const rows = await tx.$queryRaw<(ListedArchivedFile & FileAuthorRef)[]>`
    SELECT f.id, f.name, NULL::text AS "patientName", f."archivedAt", u."fullName" AS "byName",
           f."patientId", f."authorPractitionerId"
      FROM "PatientFile" f
      LEFT JOIN "UserProfile" u ON u.id = f."archivedByUserId"
     WHERE f."tenantId" = ${actor.tenantId} AND f."patientId" = ${patientId} AND f."archivedAt" IS NOT NULL
     ORDER BY f."archivedAt" DESC, f.id DESC`;
  return rows.filter((r) => patientFileManageable(scope, r)).map(toRow);
}

export const patientFileArea: ArchiveArea<"patientFile"> = {
  kind: "patientFile",

  countSql: (ctx) => Prisma.sql`SELECT count(*) FROM "PatientFile" f
     WHERE f."tenantId" = ${ctx.tenantId} AND f."archivedAt" IS NOT NULL AND ${manageableSql(ctx, "f")}`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<ListedArchivedFile[]>`
      SELECT f.id, f.name, concat_ws(' ', p."firstName", p."lastName") AS "patientName", f."archivedAt",
             u."fullName" AS "byName"
        FROM "PatientFile" f
        JOIN "Patient" p ON p.id = f."patientId" AND p."tenantId" = f."tenantId"
        LEFT JOIN "UserProfile" u ON u.id = f."archivedByUserId"
       WHERE f."tenantId" = ${ctx.tenantId} AND f."archivedAt" IS NOT NULL AND ${manageableSql(ctx, "f")}
       ${archivePageSql({ alias: "f" }, page)}`;
    return rows.map(toRow);
  },

  /**
   * CAS sobre `archivedAt` (`= expectedArchivedAt` si la pantalla lo mandó; si no, `IS NOT NULL`) y `restoreStamp()` en
   * el MISMO UPDATE. El gate se re-chequea por fila en la tx (el núcleo solo miró el tipo).
   */
  async restore(actor, ref) {
    const out = await runWithRls(actor.tenantId, async (tx) => {
      const row = await tx.patientFile.findFirst({
        where: { id: ref.id, tenantId: actor.tenantId, archivedAt: { not: null } },
        select: { id: true, patientId: true, authorPractitionerId: true },
      });
      if (!row) return { ok: false as const, error: ARCHIVE_COPY.notFound };
      const gate = await patientFileGateInTx(tx, actor, row);
      // «no encontrado» del resolver = no es de él: mismo copy que el resto de los tipos sin permiso (no filtra existencia
      // más que la lista, que ya no se lo muestra).
      if (gate !== "ok") return { ok: false as const, error: ARCHIVE_COPY.forbidden };
      const r = await tx.patientFile.updateMany({
        where: {
          id: row.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
        },
        data: restoreStamp(),
      });
      if (r.count !== 1) return { ok: false as const, error: ref.expectedArchivedAt ? ARCHIVE_COPY.stale : ARCHIVE_COPY.notFound };
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "patientFile",
        id: row.id,
        action: "restore",
        payload: { patientId: row.patientId },
      });
      return { ok: true as const, patientId: row.patientId };
    });
    if (!out.ok) return out;
    revalidatePath(`/pacientes/${out.patientId}`);
    return { ok: true, data: {} };
  },
};
