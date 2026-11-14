/**
 * BC4 W2 · ARC-CAT · área «planTemplate» de Archivados: las plantillas de plan archivadas (`setPlanTemplateArchived`, y
 * desde BC4 también «Eliminar», que ya no borra: `deletePlanTemplate` delega). C-ARC1/2/7 de `wip-20/bc-design-arc.md`.
 *
 * - Gate (C-ARC2 = el de `setPlanTemplateArchived`, `templateGateInTx` de lib/plan-templates.ts): módulo `plantillas`
 *   (`canBuildTemplates`, leído en la tx) + `plans.manage`; `tenant.admin` todas, si no solo las de su autoría
 *   (`authorId = practitionerId`). El núcleo decide el tipo por las capacidades; `restore` repite el gate completo en la
 *   tx y mira el autor de la FILA.
 * - Restaurar = CAS sobre `archivedAt` + `restoreStamp` + `planTemplate.restore` (solo ids). Sin únicos que choquen.
 * - Fila: el nombre de la plantilla (lo ve en Plantillas) y la disciplina; nada del paciente (una plantilla no tiene).
 */
import "server-only";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { capabilitiesForMembership, MEMBER_ACCESS_SELECT } from "@/lib/capabilities";
import { disciplineLabel } from "@/lib/plan-display";
import { gatingForActor } from "@/lib/plan-gating";
import type { Discipline } from "@/lib/plans-constants";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { ARCHIVE_COPY, type ArchiveArea, type ArchivedRow, type ArchiveCtx } from "@/lib/archive-types";
import { archivePageSql, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";

type Row = { id: string; name: string; discipline: Discipline | null; archivedAt: Date; byName: string | null };

/** Alcance «own» = las de su autoría (el núcleo nunca da «own» sin profesional, IAM-4a). */
const scopeSql = (ctx: ArchiveCtx) =>
  ctx.scope === "all" ? Prisma.empty : Prisma.sql`AND t."authorId" = ${ctx.practitionerId}`;

export const planTemplateArea: ArchiveArea<"planTemplate"> = {
  kind: "planTemplate",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "PlanTemplate" t WHERE t."tenantId" = ${ctx.tenantId} AND t."archivedAt" IS NOT NULL ${scopeSql(ctx)}`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT t.id, t.name, t.discipline, t."archivedAt", u."fullName" AS "byName"
      FROM "PlanTemplate" t LEFT JOIN "UserProfile" u ON u.id = t."archivedByUserId"
      WHERE t."tenantId" = ${ctx.tenantId} AND t."archivedAt" IS NOT NULL ${scopeSql(ctx)}
      ${archivePageSql({ alias: "t" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "planTemplate",
        id: r.id,
        title: r.name,
        subtitle: r.discipline ? disciplineLabel(r.discipline) : null,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: true,
        blockedReason: null,
      })
    );
  },

  async restore(actor, ref) {
    const out = await runWithRls(actor.tenantId, async (tx) => {
      // = `templateGateInTx`: módulo primero (sin él no importa el rol), después `plans.manage`.
      if (!(await gatingForActor(tx)).canBuildTemplates) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
      const caps = capabilitiesForMembership(
        await tx.membership.findUnique({
          where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
          select: MEMBER_ACCESS_SELECT,
        })
      );
      if (!caps.has("plans.manage")) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
      const cur = await tx.planTemplate.findFirst({
        where: { id: ref.id, tenantId: actor.tenantId },
        select: { authorId: true, archivedAt: true },
      });
      if (!cur || !cur.archivedAt) return { ok: false as const, error: ARCHIVE_COPY.notFound };
      if (!caps.has("tenant.admin") && !isActorPractitioner(actor, cur.authorId)) {
        throw new ForbiddenError(ARCHIVE_COPY.forbidden);
      }
      const res = await tx.planTemplate.updateMany({
        where: {
          id: ref.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
        },
        data: restoreStamp(),
      });
      if (res.count !== 1) return { ok: false as const, error: ARCHIVE_COPY.stale };
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "planTemplate",
        id: ref.id,
        action: "restore",
        payload: { via: "config" },
      });
      return { ok: true as const, data: {} };
    });
    if (out.ok) {
      // = `revalidateTemplates` de lib/plan-templates.ts.
      revalidatePath("/biblioteca");
      revalidatePath("/planes", "layout");
    }
    return out;
  },
};
