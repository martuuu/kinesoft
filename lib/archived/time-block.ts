/**
 * BC4 W2 · ARC-AG · área «timeBlock» de Archivados: los bloqueos de horario quitados (`deletedAt`, soft desde B-pre) por
 * `deleteTimeBlock`, `removeDayLock` o `archiveRoom`. C-ARC1/C-ARC2/C-ARC7, §A-11 y D-ARC-11 de `wip-20/bc-design-arc.md`.
 *
 * - Una fila por QUITA, no por bloqueo: `COALESCE(groupId, id)` + `deletedAt` (cada operación estampa un solo instante),
 *   representada por su id más chico. Así un candado de una semana es una fila «Bloqueo · 20/11 al 24/11 · 5 días»
 *   y restaurarlo (desde cualquiera de sus ids) lo devuelve entero (`restoreTimeBlock`).
 * - Solo las quitas que todavía tienen algo FUTURO (§A-11 «se listan los que terminan en el futuro»): el resto ya pasó
 *   y no hay nada que restaurar. Las fechas del título salen de esas filas futuras.
 * - Gate (C-ARC2): `agenda.manageBlocks` → todas («all»); `manageOwnBlocks` → las quitas con algún bloqueo de su
 *   agenda («own»). Una quita mixta (con filas de otros) se lista pero no se ofrece restaurar (`canRestore: false`):
 *   `canManageBlocksFor` es todas o ninguna, como al quitar.
 * - Fila sin texto libre (el motivo del bloqueo no sale, C-ARC1/C-ARC7): el alcance es el profesional, «Todo el
 *   consultorio» o la sala.
 * - Keyset sobre `deletedAt` (`archivePageSql({ column: "deletedAt" })`) del representante, en UNA sentencia.
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { toARDateKey } from "@/lib/datetime-ar";
import { restoreTimeBlock } from "@/lib/time-blocks";
import type { ArchiveArea, ArchiveCtx, ArchivedRow } from "@/lib/archive-types";
import { archivePageSql } from "@/lib/archive-internal";

type Row = {
  id: string;
  deletedAt: Date;
  byName: string | null;
  roomName: string | null;
  pracName: string | null;
  firstStart: Date;
  lastEnd: Date;
  pracCount: number;
  hasNull: boolean;
  roomId: string | null;
  allOwn: boolean | null;
};

const TENANT_WIDE = "Todo el consultorio";
const SEVERAL = "Varios profesionales";
const NOT_ALL_YOURS = "Este bloqueo también es de otras agendas: lo restaura quien gestiona los bloqueos del equipo.";

/** `YYYY-MM-DD` → `DD/MM`. */
const short = (dayKey: string) => `${dayKey.slice(8, 10)}/${dayKey.slice(5, 7)}`;

/**
 * Las quitas con algo futuro, agrupadas (una fila por `COALESCE(groupId, id)` + `deletedAt`). En «own», solo las que
 * tienen alguna fila de la agenda del actor (`HAVING`). Solo cuenta lo futuro: la parte que ya pasó no se restaura.
 */
function quitasSql(ctx: ArchiveCtx): Prisma.Sql {
  const nowIso = ctx.now.toISOString();
  const own = ctx.scope === "own" ? ctx.practitionerId : null;
  return Prisma.sql`
    SELECT min(t.id) AS id, t."deletedAt",
           min(t."deletedByUserId") AS "deletedByUserId",
           min(t."startsAt") AS "firstStart", max(t."endsAt") AS "lastEnd",
           count(DISTINCT t."practitionerId")::int AS "pracCount",
           bool_or(t."practitionerId" IS NULL AND t."roomId" IS NULL) AS "hasNull",
           min(t."practitionerId") AS "practitionerId",
           min(t."roomId") AS "roomId",
           bool_and(t."practitionerId" IS NOT DISTINCT FROM ${own}::text) AS "allOwn"
      FROM "TimeBlock" t
     WHERE t."tenantId" = ${ctx.tenantId}
       AND t."deletedAt" IS NOT NULL
       AND t."endsAt" > (${nowIso}::timestamptz AT TIME ZONE 'UTC')
     GROUP BY COALESCE(t."groupId", t.id), t."deletedAt"
    ${own ? Prisma.sql`HAVING bool_or(t."practitionerId" = ${own}::text)` : Prisma.empty}`;
}

export const timeBlockArea: ArchiveArea<"timeBlock"> = {
  kind: "timeBlock",

  countSql: (ctx) => Prisma.sql`SELECT count(*) FROM (${quitasSql(ctx)}) q`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT g.id, g."deletedAt", g."firstStart", g."lastEnd", g."pracCount", g."hasNull", g."roomId", g."allOwn",
             u."fullName" AS "byName", pu."fullName" AS "pracName", r."name" AS "roomName"
        FROM (${quitasSql(ctx)}) g
        LEFT JOIN "UserProfile" u ON u.id = g."deletedByUserId"
        LEFT JOIN "Practitioner" p ON p.id = g."practitionerId" AND p."tenantId" = ${ctx.tenantId}
        LEFT JOIN "UserProfile" pu ON pu.id = p."userId"
        LEFT JOIN "Room" r ON r.id = g."roomId" AND r."tenantId" = ${ctx.tenantId}
       WHERE TRUE
       ${archivePageSql({ alias: "g", column: "deletedAt" }, page)}`;
    return rows.map((r): ArchivedRow => {
      const first = toARDateKey(r.firstStart);
      const last = toARDateKey(new Date(Math.max(r.firstStart.getTime(), r.lastEnd.getTime() - 1)));
      const span = first === last ? short(first) : `${short(first)} al ${short(last)}`;
      const who = r.roomId
        ? `Sala ${r.roomName ?? ""}`.trim()
        : r.pracCount === 0
          ? TENANT_WIDE
          : r.pracCount === 1 && !r.hasNull
            ? (r.pracName ?? "Profesional")
            : SEVERAL;
      const blockedReason = ctx.scope === "own" && !r.allOwn ? NOT_ALL_YOURS : null;
      return {
        kind: "timeBlock",
        id: r.id,
        title: `Bloqueo · ${span}`,
        subtitle: who,
        archivedAt: r.deletedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: blockedReason === null,
        blockedReason,
      };
    });
  },

  async restore(_actor, ref) {
    const r = await restoreTimeBlock({ id: ref.id, expectedDeletedAt: ref.expectedArchivedAt ?? null });
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, data: r.data.notice ? { notice: r.data.notice } : {} };
  },
};
