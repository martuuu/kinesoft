/**
 * BC4 W2 · ARC-CAT · área «ownExercise» de Archivados: los ejercicios PROPIOS del consultorio (`Exercise` con
 * `tenantId`) que archivó `archiveOwnExercise` (`lib/exercises.ts`). Hasta BC4 no había restaurar (§0.2). C-ARC1/2/7.
 *
 * - Gate (C-ARC2 = el de `archiveOwnExercise`, `ownExerciseGateError`): módulo `ejercicios` + `canEditOwnExercises`
 *   (Titular o Profesional; no mira autor: cualquiera de los dos archiva y restaura los del consultorio). Soporte (sin
 *   membresía) nunca. `restore` lo re-chequea con la membresía del actor (0 sentencias) y ata la fila al tenant: un
 *   global de Plataforma (`tenantId` NULL) nunca matchea.
 * - Restaurar = CAS sobre `archivedAt` + `restoreStamp` + `exercise.restore` (ARCHIVE_AUDIT: ownExercise audita como
 *   `exercise.*`, lo que ya escribía `archiveOwnExercise`). Sin únicos que choquen (el slug es global y no cambia).
 * - Es el ÚNICO restaurar de un propio (ZB-7 / ARC-U-CFG-H5: la Biblioteca no tiene [Restaurar]; ZF1 sacó
 *   `restoreOwnExercise`).
 */
import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { getMemberAccess } from "@/lib/authz";
import { tags as cacheTags } from "@/lib/cache-tags";
import { canEditOwnExercises } from "@/lib/exercises-types";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { modulesFor } from "@/lib/tenant-modules";
import { ARCHIVE_COPY, type ArchiveArea, type ArchivedRow } from "@/lib/archive-types";
import { archivePageSql, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";

type Row = { id: string; name: string; archivedAt: Date; byName: string | null };

export const ownExerciseArea: ArchiveArea<"ownExercise"> = {
  kind: "ownExercise",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Exercise" e WHERE e."tenantId" = ${ctx.tenantId} AND e."archivedAt" IS NOT NULL`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT e.id, e.name, e."archivedAt", u."fullName" AS "byName"
      FROM "Exercise" e LEFT JOIN "UserProfile" u ON u.id = e."archivedByUserId"
      WHERE e."tenantId" = ${ctx.tenantId} AND e."archivedAt" IS NOT NULL
      ${archivePageSql({ alias: "e" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "ownExercise",
        id: r.id,
        title: r.name,
        subtitle: null,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: true,
        blockedReason: null,
      })
    );
  },

  async restore(actor, ref) {
    if (!modulesFor(actor.entitlements).has("ejercicios") || !canEditOwnExercises(await getMemberAccess(actor))) {
      throw new ForbiddenError(ARCHIVE_COPY.forbidden);
    }
    const out = await runWithRls(actor.tenantId, async (tx) => {
      const res = await tx.exercise.updateMany({
        where: {
          id: ref.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
        },
        data: restoreStamp(),
      });
      const cur = await tx.exercise.findFirst({
        where: { id: ref.id, tenantId: actor.tenantId },
        select: { slug: true, archivedAt: true },
      });
      if (res.count !== 1) {
        return { ok: false as const, error: cur?.archivedAt ? ARCHIVE_COPY.stale : ARCHIVE_COPY.notFound };
      }
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "ownExercise",
        id: ref.id,
        action: "restore",
      });
      return { ok: true as const, data: {}, slug: cur?.slug ?? null };
    });
    if (!out.ok) return out;
    // = `revalidateExercise` de lib/exercises.ts (biblioteca, detalle, terapia manual y las dos cachés del tenant).
    revalidatePath("/biblioteca");
    if (out.slug) revalidatePath(`/biblioteca/${out.slug}`);
    revalidatePath("/terapia-manual");
    revalidateTag(cacheTags.exercises(actor.tenantId));
    revalidateTag(cacheTags.exerciseFacets(actor.tenantId));
    return { ok: true, data: {} };
  },
};
