/**
 * BC4 W2 · ARC-SVC · área «service» de Archivados: los servicios que archivó `archiveService` (`lib/services.ts`).
 * C-ARC1/C-ARC2/C-ARC4/C-ARC7 de `wip-20/bc-design-arc.md`, §A-7 / D-ARC-7.
 *
 * - Gate (C-ARC2): «Configuración» (`tenant.admin`) ve y restaura todos; vía «self» (profesional sin el permiso), los
 *   PROPIOS (`Service.practitionerId = actor.practitionerId`), igual que `serviceWriteScope`. El núcleo eligió el alcance
 *   por tipo; `restore` vuelve a correr el gate real (`assertSelfOrCapability`, 0 sentencias) y ata la pertenencia en el
 *   WHERE del UPDATE (un servicio reasignado en el medio no lo restaura el dueño anterior).
 * - Sin únicos que choquen (Service no tiene único por nombre). Por la vía propia, restaurar respeta `OWN_SERVICES_MAX`
 *   (el tope cuenta solo los vivos desde BC4: `assertOwnCreateAllowed`).
 * - Restaurar NO toca `PractitionerService`: archivar tampoco lo tocó, así que cada profesional vuelve a tener la
 *   habilitación, la visibilidad y el precio que tenía.
 * - Fila: el nombre del servicio (catálogo del consultorio, lo ve en Configuración quien tiene este alcance) y de quién
 *   es. El audit, en cambio, solo con ids y enums (C-ARC7).
 */
import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { tags } from "@/lib/cache-tags";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { assertSelfOrCapability } from "@/lib/practitioner-self-scope";
import { displayMemberName } from "@/lib/display-name";
import { OWN_SERVICES_MAX, SERVICES_COPY } from "@/lib/services-types";
import { ARCHIVE_COPY, type ArchiveArea, type ArchiveCtx, type ArchivedRow } from "@/lib/archive-types";
import { archivePageSql, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";

type Row = { id: string; name: string; archivedAt: Date; byName: string | null; ownerName: string | null; owned: boolean };

/** Alcance en SQL: «own» = los del profesional del actor (el núcleo nunca da «own» sin agenda propia). */
function scopeSql(ctx: ArchiveCtx): Prisma.Sql {
  if (ctx.scope === "all") return Prisma.empty;
  if (!ctx.practitionerId) return Prisma.sql`AND FALSE`;
  return Prisma.sql`AND s."practitionerId" = ${ctx.practitionerId}`;
}

export const serviceArea: ArchiveArea<"service"> = {
  kind: "service",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Service" s WHERE s."tenantId" = ${ctx.tenantId} AND s."archivedAt" IS NOT NULL ${scopeSql(ctx)}`,

  async listInTx(tx, ctx, page) {
    // UNA sentencia: el dueño (Practitioner → UserProfile) y quién archivó, por LEFT JOIN. `Practitioner` lleva RLS por
    // tenant y además se ata a mano (`p."tenantId"`): un id de otro consultorio no pinta un nombre ajeno.
    const rows = await tx.$queryRaw<Row[]>`
      SELECT s.id, s.name, s."archivedAt", u."fullName" AS "byName", pu."fullName" AS "ownerName",
             (s."practitionerId" IS NOT NULL) AS "owned"
      FROM "Service" s
      LEFT JOIN "UserProfile" u ON u.id = s."archivedByUserId"
      LEFT JOIN "Practitioner" p ON p.id = s."practitionerId" AND p."tenantId" = s."tenantId"
      LEFT JOIN "UserProfile" pu ON pu.id = p."userId"
      WHERE s."tenantId" = ${ctx.tenantId} AND s."archivedAt" IS NOT NULL ${scopeSql(ctx)}
      ${archivePageSql({ alias: "s" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "service",
        id: r.id,
        title: r.name,
        subtitle: r.owned ? (r.ownerName ? `De ${displayMemberName(r.ownerName)}` : null) : "Del consultorio",
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: true,
        blockedReason: null,
      })
    );
  },

  async restore(actor, ref) {
    // El gate real de la escritura de servicios (C-ARC2): `tenant.admin` → todo; si no, el profesional → lo suyo; si no,
    // `ForbiddenError` (el núcleo lo devuelve como «No tenés permiso»).
    const { via } = await assertSelfOrCapability(actor, actor.practitionerId, "tenant.admin", ARCHIVE_COPY.forbidden);
    const ownPid = via === "self" ? actor.practitionerId : null;
    if (via === "self" && !ownPid) throw new ForbiddenError(ARCHIVE_COPY.forbidden);
    const out = await runWithRls(actor.tenantId, async (tx) => {
      if (ownPid) {
        // Vía propia: el tope de servicios propios vivos (como el alta). `FOR UPDATE` sobre el profesional: serializa con
        // un alta propia simultánea (misma fila que lockea `assertOwnCreateAllowed`).
        await tx.$queryRaw`SELECT "id" FROM "Practitioner" WHERE "id" = ${ownPid} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
        const live = await tx.service.count({ where: { tenantId: actor.tenantId, practitionerId: ownPid, archivedAt: null } });
        if (live >= OWN_SERVICES_MAX) return { ok: false as const, error: SERVICES_COPY.ownLimit };
      }
      // CAS: `archivedAt` = lo que vio la pantalla (o archivado, sin él) + pertenencia por la vía propia, en el WHERE.
      const res = await tx.service.updateMany({
        where: {
          id: ref.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
          ...(ownPid ? { practitionerId: ownPid } : {}),
        },
        data: restoreStamp(),
      });
      if (res.count !== 1) {
        const cur = await tx.service.findFirst({
          where: { id: ref.id, tenantId: actor.tenantId, ...(ownPid ? { practitionerId: ownPid } : {}) },
          select: { archivedAt: true },
        });
        return { ok: false as const, error: cur?.archivedAt ? ARCHIVE_COPY.stale : ARCHIVE_COPY.notFound };
      }
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "service",
        id: ref.id,
        action: "restore",
        payload: { via },
      });
      return { ok: true as const, data: {} };
    });
    if (out.ok) {
      // Las mismas pantallas que una escritura del catálogo (`revalidateServices` de lib/services.ts).
      revalidatePath("/configuracion");
      revalidatePath("/agenda");
      revalidateTag(tags.services(actor.tenantId));
      revalidateTag(tags.sites());
      revalidateTag(tags.directory());
    }
    return out;
  },
};
