/**
 * CF6a · EJP-K (ADR-053, contrato C-EJP4 de `wip-20/cf6-design-a.md` §A.4): los dos lectores de la audiencia que tocan
 * la base. Corren DENTRO de la tx del llamador (`runWithRls`), con el `tenantId` escrito a mano en el SQL: en prod la
 * conexión tiene BYPASSRLS y esa condición es la única barrera.
 *
 * Por qué SQL crudo y no `findMany` con `select: { user }`: Prisma 5 sin `relationJoins` resuelve la relación con una
 * segunda sentencia, y el contrato es UNA sentencia por llamada (los write-paths la suman solo en el rechazo o solo para
 * el Titular/Co-titular que no es el autor; ver C-EJP5 / C-EJP7). Las dos usan `Prisma.sql` + `$queryRaw(sql)` para que
 * el test unitario pueda afirmar la sentencia y sus parámetros.
 *
 * El nombre del autor sale de `UserProfile.fullName` por `displayMemberName` (DIR-0: nunca el email).
 */
import "server-only";
import { Prisma, type Role } from "@prisma/client";
import { displayMemberName } from "@/lib/display-name";
import { canEditOwnExercises } from "@/lib/exercises-types";
import { canSeeExercise, type ExerciseAuthorState, type ExerciseViewer } from "@/lib/exercise-audience";

/**
 * D-CF6-A12: los roles que crean ejercicios propios. Delega en `canEditOwnExercises` (LA regla) en vez de repetir la
 * comparación de rol: INT-W1 la sacó porque el guard de PL-1b (`pl-ownership-guard`, sin `=== "OWNER"` nuevos) caía.
 */
function roleCreates(role: string | null): boolean {
  return role !== null && canEditOwnExercises({ role: role as Role });
}

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === "string" && id !== ""))];
}

/**
 * Autor vigente de cada `userId` (C-EJP4): `Map<userId, { name, manages }>` en UNA sentencia sobre `Membership` del
 * consultorio. `manages = archivedAt === null && role ∈ {OWNER, PRACTITIONER}`; `disabledAt` (suspendido) NO se mira:
 * sigue siendo autor (D-CF6-A12). Un id sin membresía en ESTE consultorio no entra al mapa: para
 * `exerciseManageVerdict` es `null` = «del consultorio». Sin ids → 0 sentencias.
 */
export async function exerciseAuthorStatesInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userIds: readonly string[]
): Promise<Map<string, ExerciseAuthorState>> {
  const ids = uniqueIds(userIds);
  const out = new Map<string, ExerciseAuthorState>();
  if (ids.length === 0) return out;
  const rows = await tx.$queryRaw<{ userId: string; role: string; archivedAt: Date | null; fullName: string | null }[]>(
    Prisma.sql`SELECT m."userId", m."role"::text AS "role", m."archivedAt", u."fullName"
      FROM "Membership" m LEFT JOIN "UserProfile" u ON u.id = m."userId"
      WHERE m."tenantId" = ${tenantId} AND m."userId" = ANY(${ids}::text[])`
  );
  for (const r of rows) {
    out.set(r.userId, { name: displayMemberName(r.fullName), manages: r.archivedAt === null && roleCreates(r.role) });
  }
  return out;
}

/** Por qué un id no se puede usar (C-EJP7): el nombre del autor (`null` si ya no tiene membresía) y si lo administra. */
export type PrivateExerciseBlocker = { authorName: string | null; authorManages: boolean };

/**
 * C-EJP4 / C-EJP7: de `ids`, los ejercicios de ESTE consultorio en `audience = 'AUTHOR'` que el viewer NO ve, con su
 * autor. Es el único lector que mira un privado ajeno a propósito, y por eso **nunca devuelve contenido** (ni nombre del
 * ejercicio, ni instrucciones, ni imágenes): solo el id que el llamador ya tenía, el nombre del autor y `authorManages`
 * (`privateOf(nombre)` si lo administra, `privateOrphan` si no). Archivados incluidos: el mensaje sigue siendo cierto.
 * Lo usa «Volver a compartir» (+1 sentencia solo en ese rechazo) y el prefill de plantillas; NO los write-paths que
 * reciben un id suelto (`addSessionExercise`, `substituteSessionExercise`, `shareExercise`), que no deben ser oráculo.
 * Titular/Co-titular (ven todo) o sin ids → 0 sentencias. El filtro por viewer va en memoria con `canSeeExercise` (la
 * misma regla que `own(viewer)`), así la sentencia no lleva un parámetro NULL sin tipo.
 */
export async function privateExerciseBlockersInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  viewer: ExerciseViewer,
  ids: readonly string[]
): Promise<Map<string, PrivateExerciseBlocker>> {
  const out = new Map<string, PrivateExerciseBlocker>();
  const wanted = uniqueIds(ids);
  if (viewer.seesAll || wanted.length === 0) return out;
  const rows = await tx.$queryRaw<
    {
      id: string;
      createdById: string | null;
      role: string | null;
      archivedAt: Date | null;
      hasMember: boolean;
      fullName: string | null;
    }[]
  >(
    Prisma.sql`SELECT e.id, e."createdById", m."role"::text AS "role", m."archivedAt", (m.id IS NOT NULL) AS "hasMember",
        u."fullName"
      FROM "Exercise" e
      LEFT JOIN "Membership" m ON m."tenantId" = e."tenantId" AND m."userId" = e."createdById"
      LEFT JOIN "UserProfile" u ON u.id = m."userId"
      WHERE e."tenantId" = ${tenantId} AND e.id = ANY(${wanted}::text[]) AND e."audience" = 'AUTHOR'`
  );
  for (const r of rows) {
    if (canSeeExercise(viewer, { tenantId, audience: "AUTHOR", createdById: r.createdById })) continue;
    out.set(r.id, {
      authorName: r.hasMember ? displayMemberName(r.fullName) : null,
      authorManages: r.hasMember && r.archivedAt === null && roleCreates(r.role),
    });
  }
  return out;
}
