/**
 * BC4 W2 · ARC-SVC · área «insurer» de Archivados: las obras sociales que archivó `archiveInsurer` (`lib/insurers.ts`).
 * C-ARC1/C-ARC2/C-ARC4 (b)/C-ARC5/C-ARC7 de `wip-20/bc-design-arc.md`, §A-8 / D-ARC-8.
 *
 * - Gate (C-ARC2): `tenant.admin` (= `requireTenantAdmin` de `deleteInsurer`). El núcleo lo decidió por tipo; `restore` lo
 *   vuelve a mirar (0 sentencias: sale de la membresía) y ata la fila al consultorio en el WHERE.
 * - Restaurar = `restoreStamp()` + `active: true` en el MISMO UPDATE (`Insurer_archived_check`: archivada ⇒ inactiva) y
 *   vuelve a quedar aceptada por los profesionales que no la tenían (`enableInsurerForPractitioners`, solo AGREGA: como
 *   reactivar una inactiva en `updateInsurer`).
 * - Choque (C-ARC5): una viva con el mismo nombre → 23505 de `Insurer_tenantId_name_live_key`. NO se atrapa acá: el
 *   núcleo (`restoreArchivedFor` → `mapRestoreConflict`) lo pasa al copy «Ya hay una obra social activa con ese
 *   nombre…», también bajo `kinesoft_app`, donde llega sin `meta.target` (regla 1 del handoff de ARC-K). La lista lo
 *   anticipa en la MISMA sentencia (`blockedReason`), sin esperar al clic.
 * - Fila: el nombre de la obra social (catálogo del consultorio) y cuántos pacientes la tienen (conteo). El audit, solo
 *   ids, enums y conteos (C-ARC7).
 */
import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { tags } from "@/lib/cache-tags";
import { runWithRls } from "@/lib/rls";
import { capabilitiesForActor } from "@/lib/authz";
import { ForbiddenError } from "@/lib/session";
import { enableInsurerForPractitioners } from "@/lib/agenda-defaults";
import { ARCHIVE_COPY, type ArchiveArea, type ArchivedRow } from "@/lib/archive-types";
import { archivePageSql, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";

type Row = { id: string; name: string; archivedAt: Date; byName: string | null; patients: number; clash: boolean };

export const insurerArea: ArchiveArea<"insurer"> = {
  kind: "insurer",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Insurer" i WHERE i."tenantId" = ${ctx.tenantId} AND i."archivedAt" IS NOT NULL`,

  async listInTx(tx, ctx, page) {
    // UNA sentencia: quién archivó (LEFT JOIN), pacientes con esa cobertura y si hoy choca con una viva del mismo nombre
    // (subconsultas por fila: ≤ 51 filas, por `Coverage_insurerId…` y por el parcial de vivas).
    const rows = await tx.$queryRaw<Row[]>`
      SELECT i.id, i.name, i."archivedAt", u."fullName" AS "byName",
             (SELECT count(*)::int FROM "Coverage" c WHERE c."insurerId" = i.id) AS "patients",
             EXISTS (
               SELECT 1 FROM "Insurer" l
               WHERE l."tenantId" = i."tenantId" AND l.name = i.name AND l."archivedAt" IS NULL
             ) AS "clash"
      FROM "Insurer" i LEFT JOIN "UserProfile" u ON u.id = i."archivedByUserId"
      WHERE i."tenantId" = ${ctx.tenantId} AND i."archivedAt" IS NOT NULL
      ${archivePageSql({ alias: "i" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "insurer",
        id: r.id,
        title: r.name,
        subtitle: r.patients > 0 ? `${r.patients} ${r.patients === 1 ? "paciente" : "pacientes"}` : null,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: !r.clash,
        blockedReason: r.clash ? ARCHIVE_COPY.conflictInsurerName : null,
      })
    );
  },

  async restore(actor, ref) {
    // C-ARC2: el gate real de las obras sociales (`requireTenantAdmin`), sobre el actor que recibe el área (0 sentencias).
    if (!(await capabilitiesForActor(actor)).has("tenant.admin")) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
    const out = await runWithRls(actor.tenantId, async (tx) => {
      // CAS sobre `archivedAt` (lo que vio la pantalla, o archivada sin él). Un choque de nombre tira 23505 acá y revierte
      // la tx entera (sin audit): lo mapea el núcleo.
      const res = await tx.insurer.updateMany({
        where: {
          id: ref.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
        },
        data: { ...restoreStamp(), active: true },
      });
      if (res.count !== 1) {
        const cur = await tx.insurer.findFirst({ where: { id: ref.id, tenantId: actor.tenantId }, select: { archivedAt: true } });
        return { ok: false as const, error: cur?.archivedAt ? ARCHIVE_COPY.stale : ARCHIVE_COPY.notFound };
      }
      await enableInsurerForPractitioners(tx, { tenantId: actor.tenantId, insurerId: ref.id });
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "insurer",
        id: ref.id,
        action: "restore",
        payload: { via: "config" },
      });
      return { ok: true as const, data: {} };
    });
    if (out.ok) {
      revalidatePath("/configuracion");
      revalidatePath("/agenda");
      revalidateTag(tags.insurers(actor.tenantId));
    }
    return out;
  },
};
