/**
 * BC4 W2 · ARC-TEAM · área «membership» de Archivados (`wip-20/bc-design-arc.md` C-ARC1, C-ARC2, C-ARC11; §A-9).
 *
 * Qué lista: las membresías archivadas del consultorio (antes «Quitar» las BORRABA; desde BC4 `archiveMemberInTx` las
 * deja con `archivedAt` + deshabilitadas MANUAL). Las ve y restaura quien gestiona el equipo (`requireTeamManager`:
 * `tenant.sensitive`, o soporte en solo lectura): alcance «all» siempre (`archiveScopeFor`).
 *
 * Título y subtítulo: el nombre de la persona y su rol de antes (+ email, que es lo que distingue a dos homónimos y la
 * pantalla de Usuarios ya le muestra a quien gestiona el equipo). Es staff, no PHI (C-ARC7). `blockedReason` si la
 * cuenta está deshabilitada en Plataforma (restaurar no le devolvería el acceso).
 *
 * Restaurar: `restoreMemberInTx` (`lib/team-internal.ts`) en la tx del consultorio, con el mismo contexto de equipo que
 * arma `requireTeamManager` (Titular principal = `account.owner` → "OWNER"; el resto, co-titular incluido, "ADMIN";
 * soporte con sus límites). El núcleo ya miró el gate del tipo; acá se re-chequea por FILA en la tx (rol clínico,
 * soporte, cupo, cuenta habilitada). Los choques de la base (23514 de `Membership_archived_check`) los mapea
 * `restoreArchivedFor`; el cupo lleno vuelve con el copy de `seatsFullCopy` (C-ARC5).
 */
import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma, type Role } from "@prisma/client";
import { capabilitiesForActor } from "@/lib/authz";
import { tags } from "@/lib/cache-tags";
import { archivePageSql } from "@/lib/archive-internal";
import type { ArchiveArea, ArchivedRow } from "@/lib/archive-types";
import { displayMemberName } from "@/lib/display-name";
import { roleLabel } from "@/lib/role-label";
import { RESTORE_MEMBER_USER_DISABLED_MESSAGE, restoreMemberInTx, runTeamTx } from "@/lib/team-internal";
import type { TeamActorCtx } from "@/lib/invitations-types";
import type { Actor } from "@/lib/session";

type Row = {
  id: string;
  archivedAt: Date;
  role: Role;
  clinical: boolean;
  fullName: string | null;
  email: string;
  userDisabled: boolean;
  byName: string | null;
};

/** El contexto de equipo de quien restaura desde Configuración (mismo criterio que `requireTeamManager`). */
async function teamCtxFor(actor: Actor): Promise<TeamActorCtx> {
  const role = actor.support ? "ADMIN" : (await capabilitiesForActor(actor)).has("account.owner") ? "OWNER" : "ADMIN";
  return {
    via: "tenant",
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    actorRole: role,
    actorRef: null,
    ...(actor.support ? { support: true } : {}),
  };
}

export const membershipArea: ArchiveArea<"membership"> = {
  kind: "membership",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Membership" m WHERE m."tenantId" = ${ctx.tenantId} AND m."archivedAt" IS NOT NULL`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT m.id, m."archivedAt", m.role, m.clinical, p."fullName", p.email,
             (p."disabledAt" IS NOT NULL) AS "userDisabled", u."fullName" AS "byName"
        FROM "Membership" m
        JOIN "UserProfile" p ON p.id = m."userId"
        LEFT JOIN "UserProfile" u ON u.id = m."archivedByUserId"
       WHERE m."tenantId" = ${ctx.tenantId} AND m."archivedAt" IS NOT NULL
       ${archivePageSql({ alias: "m" }, page)}`;
    return rows.map(
      (r): ArchivedRow => ({
        kind: "membership",
        id: r.id,
        title: displayMemberName(r.fullName),
        subtitle: `${roleLabel(r.role, null, { clinical: r.clinical })} · ${r.email}`,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        canRestore: !r.userDisabled,
        blockedReason: r.userDisabled ? RESTORE_MEMBER_USER_DISABLED_MESSAGE : null,
      })
    );
  },

  async restore(actor, ref) {
    const ctx = await teamCtxFor(actor);
    const r = await runTeamTx(ctx, (tx) =>
      restoreMemberInTx(tx, ctx, {
        membershipId: ref.id,
        expectedArchivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : null,
      })
    );
    if (!r.ok) return r;
    // Lo mismo que revalida reactivar (`revalidateTeam` de lib/invitations.ts): Usuarios, el selector de profesionales
    // de la agenda (cacheado por tag) y el directorio (vuelve a ser reservable).
    revalidatePath("/configuracion");
    revalidateTag(tags.practitioners(actor.tenantId));
    revalidateTag(tags.directory());
    return { ok: true, data: {} };
  },
};
