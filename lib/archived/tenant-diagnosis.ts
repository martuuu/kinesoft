/**
 * BC4 W2 · ARC-CAT · área «tenantDiagnosis» de Archivados: los diagnósticos propios de la ficha (`TenantDiagnosis`,
 * FC-D22) que archivó `archiveTenantDiagnosis` (`lib/diagnoses.ts`). Hasta BC4 no había restaurar. C-ARC1/2/5/7.
 *
 * - Gate (C-ARC2 = el de `archiveTenantDiagnosis`): `tenant.sensitive` todos; quien escribe HC (`evoluciones` +
 *   `clinical.read` + profesional) solo los que creó (`createdByUserId = userId`, `canManageRow`). Soporte nunca. El
 *   núcleo decide el tipo; `restore` re-chequea la FILA en la tx (el autor) con el mismo alcance.
 * - Choque (C-ARC5): restaurar con un vivo del mismo título rompe `TenantDiagnosis_tenantId_title_active_key` (parcial de
 *   vivos, sobre la EXPRESIÓN `lower(btrim(title))`). Se atrapa ACÁ (regla 1 del handoff de ARC-K lo permite): con el
 *   owner el P2002 trae `meta.target = ["tenantId","lower(btrim(title))"]` (medido el 14-nov), que `restoreConflictCopy`
 *   no reconoce (busca el campo `title` exacto) y saldría como 500; bajo `kinesoft_app` llega sin target y lo mapeaba el
 *   `kind`. El único índice único de la tabla que un UPDATE de `archivedAt` puede romper es ese, así que cualquier
 *   23505/P2002 acá es «Ya hay un diagnóstico propio activo con ese nombre.». Nunca un 500. (Hallazgo ARC-CAT-H1.)
 * - Fila: título y código del propio (vocabulario del consultorio, lo ve en su selector); el audit solo con ids.
 */
import "server-only";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { ARCHIVE_COPY, type ArchiveArea, type ArchivedRow, type ArchiveCtx } from "@/lib/archive-types";
import { archiveScopeFor } from "@/lib/archive-logic";
import {
  archiveAccessFor,
  archiveDbErrorOf,
  archivePageSql,
  auditArchiveInTx,
  restoreStamp,
} from "@/lib/archive-internal";

type Row = { id: string; title: string; code: string | null; archivedAt: Date; byName: string | null };

/** Alcance «own» = los que creó el actor (por usuario, no por profesional: `createdByUserId`). */
const scopeSql = (ctx: ArchiveCtx) =>
  ctx.scope === "all" ? Prisma.empty : Prisma.sql`AND d."createdByUserId" = ${ctx.userId}`;

export const tenantDiagnosisArea: ArchiveArea<"tenantDiagnosis"> = {
  kind: "tenantDiagnosis",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "TenantDiagnosis" d WHERE d."tenantId" = ${ctx.tenantId} AND d."archivedAt" IS NOT NULL ${scopeSql(ctx)}`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT d.id, d.title, d.code, d."archivedAt", u."fullName" AS "byName"
      FROM "TenantDiagnosis" d LEFT JOIN "UserProfile" u ON u.id = d."archivedByUserId"
      WHERE d."tenantId" = ${ctx.tenantId} AND d."archivedAt" IS NOT NULL ${scopeSql(ctx)}
      ${archivePageSql({ alias: "d" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "tenantDiagnosis",
        id: r.id,
        title: r.title,
        // ZB-13: dice de dónde es (ver `lib/archived/condition.ts`).
        subtitle: [r.code, "De Mis fichas"].filter(Boolean).join(" · "),
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: true,
        blockedReason: null,
      })
    );
  },

  async restore(actor, ref) {
    const scope = archiveScopeFor("tenantDiagnosis", await archiveAccessFor(actor));
    if (!scope) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
    const out = await runWithRls(actor.tenantId, async (tx) => {
      const cur = await tx.tenantDiagnosis.findFirst({
        where: { id: ref.id, tenantId: actor.tenantId },
        select: { archivedAt: true, createdByUserId: true },
      });
      if (!cur || !cur.archivedAt) return { ok: false as const, error: ARCHIVE_COPY.notFound };
      // `canManageRow`: sin `tenant.sensitive`, solo el autor.
      if (scope === "own" && cur.createdByUserId !== actor.userId) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
      const res = await tx.tenantDiagnosis.updateMany({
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
        kind: "tenantDiagnosis",
        id: ref.id,
        action: "restore",
        payload: { via: "config" },
      });
      return { ok: true as const, data: {} };
    }).catch((e: unknown) => {
      const code = archiveDbErrorOf(e)?.code;
      if (code === "23505" || code === "P2002") return { ok: false as const, error: ARCHIVE_COPY.conflictTenantDiagnosis };
      throw e;
    });
    if (out.ok) revalidatePath("/configuracion");
    return out;
  },
};
