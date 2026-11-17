/**
 * BC4 W2 · ARC-CAT · área «ownExercise» de Archivados: los ejercicios PROPIOS del consultorio (`Exercise` con
 * `tenantId`) que archivó `archiveOwnExercise` (`lib/exercises.ts`). Hasta BC4 no había restaurar (§0.2). C-ARC1/2/7.
 *
 * - Gate (C-ARC2 = el de `archiveOwnExercise`, `ownExerciseGateError`): módulo `ejercicios` + `canEditOwnExercises`
 *   (Titular o Profesional). Soporte (sin membresía) nunca. `restore` lo re-chequea con la membresía del actor (0
 *   sentencias) y ata la fila al tenant: un global de Plataforma (`tenantId` NULL) nunca matchea.
 * - CF6a · EJP-ARC (C-EJP9, ADR-053: ejercicios por autor). El núcleo da el alcance (`archiveScopeFor`):
 *   - `own` (Profesional): solo los que creó (`createdById = ctx.userId`, en el count y en la lista), todos restaurables;
 *   - `all` (Titular principal o Co-titular): todos, y cada fila con `canRestore` / `blockedReason` de
 *     `ownExerciseRestoreState` (= `exerciseManageVerdict`, la regla de editar y archivar): «Lo restaura quien lo creó
 *     (<nombre>).» si el autor sigue administrándolo. El nombre y el estado del autor salen de
 *     `exerciseAuthorStatesInTx` (la regla de «administra» vive ahí; no se copia en SQL acá): +1 sentencia SOLO en `all`
 *     y solo si en la página hay filas de otro autor (EJP-ARC-H1: el contrato de `ArchiveArea` decía UNA).
 *   - `restore` re-chequea en la tx (C-EJP5): un par que NO ve el ejercicio («Solo yo» ajeno) recibe `notFound` (no se
 *     confirma que existe ni se nombra al autor); uno que lo ve y no puede administrarlo, `EXERCISE_AUDIENCE_COPY.notAuthor`.
 *     +1 sentencia solo si el actor es Titular o Co-titular y no es el autor.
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
import { canSeeExercise, exerciseManageVerdict, EXERCISE_AUDIENCE_COPY, type ExerciseViewer } from "@/lib/exercise-audience";
import { exerciseAuthorStatesInTx } from "@/lib/exercise-audience-internal";
import { exerciseViewerOf } from "@/lib/plan-gating";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { modulesFor } from "@/lib/tenant-modules";
import { ARCHIVE_COPY, type ArchiveArea, type ArchiveCtx, type ArchivedRow } from "@/lib/archive-types";
import { ownExerciseRestoreState } from "@/lib/archive-logic";
import { archivePageSql, auditArchiveInTx, restoreStamp } from "@/lib/archive-internal";

type Row = { id: string; name: string; archivedAt: Date; byName: string | null; createdById: string | null };

/** C-EJP9: `own` = los que creó el actor (por usuario: `createdById`, no por profesional). */
const scopeSql = (ctx: ArchiveCtx) =>
  ctx.scope === "all" ? Prisma.empty : Prisma.sql`AND e."createdById" = ${ctx.userId}`;

export const ownExerciseArea: ArchiveArea<"ownExercise"> = {
  kind: "ownExercise",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Exercise" e WHERE e."tenantId" = ${ctx.tenantId} AND e."archivedAt" IS NOT NULL ${scopeSql(ctx)}`,

  async listInTx(tx, ctx, page) {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT e.id, e.name, e."archivedAt", e."createdById", u."fullName" AS "byName"
      FROM "Exercise" e LEFT JOIN "UserProfile" u ON u.id = e."archivedByUserId"
      WHERE e."tenantId" = ${ctx.tenantId} AND e."archivedAt" IS NOT NULL ${scopeSql(ctx)}
      ${archivePageSql({ alias: "e" }, page)}`;
    // `all` solo llega con Titular principal o Co-titular (`archiveScopeFor`), roles que crean: el viewer es el actor
    // con `seesAll` (= `exerciseViewerOf` para esos dos, sin volver a leer la membresía). En `own` todo es suyo.
    const viewer: ExerciseViewer = { userId: ctx.userId, seesAll: true };
    const others = ctx.scope === "all" ? rows.flatMap((r) => (r.createdById && r.createdById !== ctx.userId ? [r.createdById] : [])) : [];
    const authors = await exerciseAuthorStatesInTx(tx, ctx.tenantId, others);
    return rows.map((r): ArchivedRow => {
      const state =
        ctx.scope === "all"
          ? ownExerciseRestoreState(viewer, r.createdById, r.createdById ? authors.get(r.createdById) : null)
          : { canRestore: true, blockedReason: null };
      return {
        kind: "ownExercise",
        id: r.id,
        title: r.name,
        subtitle: null,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        ...state,
      };
    });
  },

  async restore(actor, ref) {
    const member = await getMemberAccess(actor);
    if (!modulesFor(actor.entitlements).has("ejercicios") || !canEditOwnExercises(member)) {
      throw new ForbiddenError(ARCHIVE_COPY.forbidden);
    }
    const viewer = exerciseViewerOf(actor, member);
    const out = await runWithRls(actor.tenantId, async (tx) => {
      // Lectura previa en la tx (C-EJP9: el restore re-chequea): visibilidad y autor ANTES de escribir. `createdById` no
      // se actualiza nunca (C-EJP5, guard (5)), así que el veredicto no cambia entre esta lectura y el CAS.
      const cur = await tx.exercise.findFirst({
        where: { id: ref.id, tenantId: actor.tenantId },
        select: { tenantId: true, slug: true, archivedAt: true, createdById: true, audience: true },
      });
      // No lo ve («Solo yo» de otro, para un Profesional): igual que si no existiera (C-EJP5; sin nombrar al autor).
      // (`cur` se pasa entero: un literal `{ createdById: … }` en este archivo lo confunde con una escritura el guard
      // [CF6-EJP-G5], que mira el statement que contiene el `updateMany`.)
      if (!cur || !canSeeExercise(viewer, cur)) {
        return { ok: false as const, error: ARCHIVE_COPY.notFound };
      }
      if (!cur.archivedAt) return { ok: false as const, error: ARCHIVE_COPY.notFound };
      const isAuthor = !!viewer.userId && cur.createdById === viewer.userId;
      // +1 sentencia solo para Titular/Co-titular que no es el autor de un ejercicio con autor (C-EJP5).
      const author =
        !isAuthor && viewer.seesAll && cur.createdById
          ? (await exerciseAuthorStatesInTx(tx, actor.tenantId, [cur.createdById])).get(cur.createdById)
          : null;
      if (!exerciseManageVerdict(viewer, cur, author).ok) {
        return { ok: false as const, error: EXERCISE_AUDIENCE_COPY.notAuthor };
      }
      const res = await tx.exercise.updateMany({
        where: {
          id: ref.id,
          tenantId: actor.tenantId,
          archivedAt: ref.expectedArchivedAt ? new Date(ref.expectedArchivedAt) : { not: null },
        },
        data: restoreStamp(),
      });
      // Lo vimos archivado: si el CAS no matchea, cambió en el medio (o `expectedArchivedAt` es viejo).
      if (res.count !== 1) return { ok: false as const, error: ARCHIVE_COPY.stale };
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "ownExercise",
        id: ref.id,
        action: "restore",
      });
      return { ok: true as const, data: {}, slug: cur.slug };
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
