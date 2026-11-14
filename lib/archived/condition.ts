/**
 * BC4 W2 · ARC-CAT · área «condition» de Archivados: los diagnósticos personalizados (`Condition` con `tenantId`) que
 * archivó `archiveCustomCondition` (`lib/conditions.ts`). C-ARC1/C-ARC2/C-ARC7 de `wip-20/bc-design-arc.md`.
 *
 * - Gate (C-ARC2): `requireConditionsWriter` = módulo `diagnostico` + `tenant.sensitive`. El núcleo ya lo decidió por
 *   tipo con `archiveScopeFor`; `restore` lo vuelve a mirar (0 sentencias: sale de `actor.membership`) y la fila se ata
 *   al consultorio en el WHERE. Alcance siempre «all» (el catálogo propio es de todo el consultorio).
 * - La global (tenantId NULL) nunca está archivada (`Condition_archived_check`) y nunca matchea el WHERE por tenant: bajo
 *   `kinesoft_app` la policy la oculta y el UPDATE da 0 filas SIN error (W0-REV-2), por eso `count = 0` es «no
 *   encontrado» o «ya restaurado», nunca éxito.
 * - Sin únicos que choquen: el slug lleva sello de tiempo (`lib/conditions.ts`).
 * - Fila: el nombre del diagnóstico personalizado es vocabulario del consultorio que quien lo ve ya ve en Configuración
 *   (no es PHI de un paciente); el audit, en cambio, va solo con ids (C-ARC7).
 */
import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { tags as cacheTags } from "@/lib/cache-tags";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { ARCHIVE_COPY, type ArchiveArea, type ArchivedRow } from "@/lib/archive-types";
import { archiveScopeFor } from "@/lib/archive-logic";
import { archiveAccessFor, archivePageSql, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";

type Row = { id: string; name: string; cie10: string | null; archivedAt: Date; byName: string | null };

export const conditionArea: ArchiveArea<"condition"> = {
  kind: "condition",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Condition" c WHERE c."tenantId" = ${ctx.tenantId} AND c."archivedAt" IS NOT NULL`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT c.id, c.name, c.cie10, c."archivedAt", u."fullName" AS "byName"
      FROM "Condition" c LEFT JOIN "UserProfile" u ON u.id = c."archivedByUserId"
      WHERE c."tenantId" = ${ctx.tenantId} AND c."archivedAt" IS NOT NULL
      ${archivePageSql({ alias: "c" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "condition",
        id: r.id,
        title: r.name,
        // ZB-13: dice de dónde es («Diagnósticos personalizados» y «Diagnósticos propios» se leían casi iguales).
        subtitle: [r.cie10 ? `CIE-10 ${r.cie10}` : null, "De la pestaña Diagnósticos"].filter(Boolean).join(" · "),
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: true,
        blockedReason: null,
      })
    );
  },

  async restore(actor, ref) {
    if (!archiveScopeFor("condition", await archiveAccessFor(actor))) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
    const out = await runWithRls(actor.tenantId, async (tx) => {
      const res = await tx.condition.updateMany({
        where: {
          id: ref.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
        },
        data: restoreStamp(),
      });
      if (res.count !== 1) {
        const cur = await tx.condition.findFirst({
          where: { id: ref.id, tenantId: actor.tenantId },
          select: { archivedAt: true },
        });
        return { ok: false as const, error: cur?.archivedAt ? ARCHIVE_COPY.stale : ARCHIVE_COPY.notFound };
      }
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "condition",
        id: ref.id,
        action: "restore",
        payload: { via: "config" },
      });
      return { ok: true as const, data: {} };
    });
    if (out.ok) {
      revalidatePath("/configuracion");
      revalidatePath("/diagnostico");
      revalidateTag(cacheTags.catalog());
    }
    return out;
  },
};
