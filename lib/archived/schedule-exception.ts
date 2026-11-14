/**
 * BC4 W2 · ARC-AG · área «scheduleException» de Archivados: las excepciones de horario (día cerrado / horario especial)
 * que archivó `archiveException` (`lib/practitioner-schedule.ts`). C-ARC1/C-ARC2/C-ARC5/C-ARC7, §A-10 y D-ARC-10 de
 * `wip-20/bc-design-arc.md`.
 *
 * - Gate (C-ARC2, ARC-K-H2): el de archivar. `schedule.configure` → todas (alcance «all»); si no, las del profesional
 *   del actor (alcance «own»: nunca la de todo el consultorio, `practitionerId` NULL). El núcleo decide el tipo;
 *   `restoreException` vuelve a mirar la fila (`assertSelfOrScheduleConfigure`) dentro de su propio flujo.
 * - Restaurar (§A-10): solo si el día es hoy o futuro (AR) y la clave viva está libre, con la MISMA validación del alta
 *   (`restoreException` → `writeExceptionCore`). Las reservas en pasarela que la excepción taparía NO se anulan desde
 *   acá (el panel no tiene el paso de confirmar): se rechaza con el conteo y se sugiere cargarla de nuevo en Horarios.
 * - Fila: «Día cerrado · 20/11/2026» / «Horario especial · …» y el profesional («Todo el consultorio» si es del
 *   consultorio). El motivo (texto libre) no sale: Archivados lista ids, enums y nombres del equipo (C-ARC1/C-ARC7).
 *   `canRestore`/`blockedReason` adelantan lo que diría restaurar (vencida o con otra viva ese día), en la MISMA
 *   sentencia (una por página, C-ARC1).
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { toARDateKey } from "@/lib/datetime-ar";
import { restoreException } from "@/lib/practitioner-schedule";
import { ARCHIVE_COPY, type ArchiveArea, type ArchiveCtx, type ArchivedRow } from "@/lib/archive-types";
import { archivePageSql } from "@/lib/archive-internal";

type Row = {
  id: string;
  kind: "CLOSED" | "CUSTOM_HOURS";
  dayKey: string;
  practitionerId: string | null;
  archivedAt: Date;
  byName: string | null;
  pracName: string | null;
  expired: boolean;
  clash: boolean;
};

const KIND_LABEL: Record<Row["kind"], string> = { CLOSED: "Día cerrado", CUSTOM_HOURS: "Horario especial" };
const TENANT_WIDE = "Todo el consultorio";

/** `YYYY-MM-DD` → `DD/MM/YYYY` (el día de la excepción ya es una etiqueta AR: sin conversión de zona). */
function dayLabel(dayKey: string): string {
  const [y, m, d] = dayKey.split("-");
  return `${d}/${m}/${y}`;
}

/** Alcance «own»: solo las del profesional del actor (el núcleo nunca da «own» sin agenda, regla 3 de ARC-K). */
function scopeSql(ctx: ArchiveCtx, alias: string): Prisma.Sql {
  return ctx.scope === "own" ? Prisma.sql`AND ${Prisma.raw(alias)}."practitionerId" = ${ctx.practitionerId}` : Prisma.empty;
}

/** Copy de las reservas en pasarela que la excepción taparía (el aviso del alta dice «se van a anular»: acá no). */
function holdsBlockedCopy(count: number): string {
  return `Hay ${count} ${count === 1 ? "reserva online pagándose" : "reservas online pagándose"} ese día: no la restauramos para no anularlas. Cargá la excepción de nuevo desde Horarios.`;
}

export const scheduleExceptionArea: ArchiveArea<"scheduleException"> = {
  kind: "scheduleException",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "ScheduleException" e WHERE e."tenantId" = ${ctx.tenantId} AND e."archivedAt" IS NOT NULL ${scopeSql(ctx, "e")}`,

  async listInTx(tx, ctx, page) {
    const today = toARDateKey(ctx.now);
    const rows = await tx.$queryRaw<Row[]>`
      SELECT e.id, e."kind"::text AS "kind", e."date"::text AS "dayKey", e."practitionerId", e."archivedAt",
             u."fullName" AS "byName", pu."fullName" AS "pracName",
             (e."date" < ${today}::date) AS "expired",
             EXISTS (
               SELECT 1 FROM "ScheduleException" o
                WHERE o."tenantId" = e."tenantId" AND o."date" = e."date" AND o."archivedAt" IS NULL
                  AND (o."practitionerId" = e."practitionerId" OR (o."practitionerId" IS NULL AND e."practitionerId" IS NULL))
             ) AS "clash"
        FROM "ScheduleException" e
        LEFT JOIN "UserProfile" u ON u.id = e."archivedByUserId"
        LEFT JOIN "Practitioner" p ON p.id = e."practitionerId" AND p."tenantId" = e."tenantId"
        LEFT JOIN "UserProfile" pu ON pu.id = p."userId"
       WHERE e."tenantId" = ${ctx.tenantId} AND e."archivedAt" IS NOT NULL ${scopeSql(ctx, "e")}
       ${archivePageSql({ alias: "e" }, page)}`;
    return rows.map((r): ArchivedRow => {
      const blockedReason = r.expired ? ARCHIVE_COPY.expired : r.clash ? ARCHIVE_COPY.conflictScheduleException : null;
      return {
        kind: "scheduleException",
        id: r.id,
        title: `${KIND_LABEL[r.kind]} · ${dayLabel(r.dayKey)}`,
        subtitle: r.practitionerId ? (r.pracName ?? "Profesional") : TENANT_WIDE,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: blockedReason === null,
        blockedReason,
      };
    });
  },

  async restore(_actor, ref) {
    const r = await restoreException(ref.id, { expectedArchivedAt: ref.expectedArchivedAt ?? null });
    if (r.ok) return { ok: true, data: {} };
    if ("needsHoldConfirm" in r && r.needsHoldConfirm) return { ok: false, error: holdsBlockedCopy(r.paymentHolds.count) };
    return { ok: false, error: r.error };
  },
};
