/**
 * Plan gating — qué ve y qué puede hacer un consultorio con la biblioteca de
 * ejercicios, las plantillas y los favoritos.
 *
 * EV0 (contrato C-EV9, plan §15.3): los flags **salen de los módulos**
 * (`modulesFor` de `lib/tenant-modules.ts`, matriz vertical × plan), no de
 * listas de planes propias. Antes de EV0 este archivo era el único gating por
 * tenant y solo miraba `Tenant.plan`; ahora un solo lugar decide los módulos y
 * acá se traducen a capacidades de catálogo.
 *
 * Alcance del catálogo (`catalogScope`, decisión de Martin del 07-oct):
 *   - **"none"** — sin el módulo `ejercicios` (consultorio General): no ve nada.
 *   - **"own"** — Kine Individual: **solo los ejercicios propios** del
 *     consultorio. No ven los globales `isBasic` (la columna queda, ya no
 *     importa acá): la biblioteca arranca vacía con el empty state "Creá tu
 *     primer ejercicio".
 *   - **"full"** — Kine Consultorio / Clínica / Libre (`ejerciciosGlobales`):
 *     propios + todo el catálogo global (`tenantId IS NULL`) cargado en Plataforma.
 *
 * PL-1a (C-PL1): el plan es el SaaS nuevo (`Tenant.saasPlan`). Antes (EV0) "own"
 * eran FREE/STARTER y "full" PRO/ENTERPRISE; con el mapeo PL-D2 (STARTER →
 * Consultorio) Consultorio pasa a "full" a propósito (§20.5.2).
 *
 * Todo pasa por `gatingForActor()` / `resolveCapabilities()` para que la regla
 * cambie en un solo lugar.
 */
import type { Prisma, SaasPlan, TenantVertical } from "@prisma/client";
import { getMemberAccess } from "@/lib/authz";
import { NO_VIEWER, type ExerciseViewer } from "@/lib/exercise-audience";
import { canEditOwnExercises } from "@/lib/exercises-types";
import { withTenantDb, type DbClient } from "@/lib/rls";
import { isCoOwner, isPrincipalOwner } from "@/lib/roles-core";
import { getActor, type Actor } from "@/lib/session";
import type { MemberAccess } from "@/lib/saas-plans-types";
import { modulesFor, NO_MODULE_OVERRIDES, parseModuleOverrides, type TenantEntitlements } from "@/lib/tenant-modules";

// CF6a · EJP-K (C-EJP1): el viewer vive en el módulo puro (lo importa la UI); acá se re-exporta porque el contrato lo
// nombra en `lib/plan-gating.ts` y es el MISMO objeto congelado (no una copia que pueda divergir).
export { NO_VIEWER, type ExerciseViewer } from "@/lib/exercise-audience";

/** T3b-1k2 (M12): los overrides de Plataforma que mueven el catálogo (p. ej. «Catálogo global» habilitado a mano). */
export type ModuleOverrides = Pick<TenantEntitlements, "moduleGrants" | "moduleRevokes">;

export type CatalogScope = "none" | "own" | "full";

export type ExerciseCapabilities = {
  plan: SaasPlan;
  /** "none" sin `ejercicios`; "own" = solo propios; "full" = + catálogo global. */
  catalogScope: CatalogScope;
  /** Prisma where fragment to AND into any Exercise query. */
  visibility: Prisma.ExerciseWhereInput;
  /** Puede crear ejercicios propios (módulo `ejercicios`). */
  canCreate: boolean;
  /** Puede marcar favoritos (módulo `favoritos`). */
  canFavourite: boolean;
  /** Puede armar / aplicar plantillas de plan (módulo `plantillas`). */
  canBuildTemplates: boolean;
  /** Ve el catálogo global de Plataforma (módulo `ejerciciosGlobales`). */
  hasFullCatalog: boolean;
  /** CF6a · EJP-K (C-EJP1): quién mira; decide qué propios entran en `visibility` (C-EJP2). */
  viewer: ExerciseViewer;
  /**
   * C-EJP1 / D-CF6-A16: `"all"` (Titular o Co-titular), `"u:<userId>"` o `"anon"`. Va en TODA clave de cache que guarde
   * algo filtrado por `visibility` (`getExerciseCached`, `loadFilterFacets`): sin ella, el slot de un usuario le sirve
   * los privados a otro.
   */
  viewerKey: string;
};

/**
 * CF6a · EJP-K (C-EJP1, D-CF6-A11 / A12 / A21): el viewer de la biblioteca a partir del actor y su membresía.
 *   - `seesAll` = Titular principal o Co-titular (`isPrincipalOwner` / `isCoOwner`, que mira el rol: un `grantCoOwner`
 *     mal cargado en otro rol no abre nada).
 *   - `userId` = el del actor SOLO si su rol crea ejercicios (`canEditOwnExercises`: OWNER o PRACTITIONER). Decisión de
 *     sesión (EJP-K-D1): un ex Profesional que pasó a Secretaria/ADMIN no conserva la vista de sus «Solo yo» (D-CF6-A12:
 *     su autoría pasa a «del consultorio» y los ven solo Titular y Co-titular hasta que lo abran).
 *   - Soporte de Plataforma (D-CF6-A21) y sin membresía (actor demo): `NO_VIEWER`, solo lo «Todo el consultorio».
 */
export function exerciseViewerOf(
  actor: Pick<Actor, "userId" | "support">,
  member: Pick<MemberAccess, "role" | "grantCoOwner"> | null | undefined
): ExerciseViewer {
  if (actor.support || !member) return NO_VIEWER;
  const seesAll = isPrincipalOwner(member) || isCoOwner(member);
  const userId = canEditOwnExercises(member) && actor.userId ? actor.userId : null;
  if (!seesAll && userId === null) return NO_VIEWER;
  return { userId, seesAll };
}

/** C-EJP1: la clave de cache del viewer (ver `ExerciseCapabilities.viewerKey`). */
function viewerKeyOf(viewer: ExerciseViewer): string {
  if (viewer.seesAll) return "all";
  return viewer.userId ? `u:${viewer.userId}` : "anon";
}

/**
 * C-EJP2: los propios que ve el viewer. Titular/Co-titular: todos los del consultorio; un usuario que crea: los «Todo el
 * consultorio» y los suyos; sin usuario: solo los «Todo el consultorio» (default cerrado).
 */
function ownExerciseWhere(tenantId: string, viewer: ExerciseViewer): Prisma.ExerciseWhereInput {
  if (viewer.seesAll) return { tenantId };
  if (viewer.userId) return { tenantId, OR: [{ audience: "TENANT" }, { createdById: viewer.userId }] };
  return { tenantId, audience: "TENANT" };
}

/**
 * Capacidades del actor de la sesión.
 *
 * - **Con `db`** (una tx abierta): lee `{saasPlan, vertical}` del tenant DENTRO de
 *   esa tx, la misma semántica de antes de EV0. La usan los write-paths que
 *   gatean en la tx que escribe (`lib/plan-templates.ts` la aplicación legacy de plantillas,
 *   `lib/diagnosis.ts`, `lib/sessions.ts`): un cambio de plan concurrente se ve
 *   en la misma foto que la escritura.
 * - **Sin `db`**: usa `actor.entitlements` (C-EV3), que `buildActor` ya leyó de
 *   la fila de Tenant en este request: sin query extra.
 */
export async function gatingForActor(db?: DbClient): Promise<ExerciseCapabilities> {
  const actor = await getActor();
  // CF6a · EJP-K (C-EJP1): `getMemberAccess` devuelve `actor.membership` (la fila de la foto de `buildActor`, 0
  // sentencias) y `null` en soporte. Se arma igual en las dos ramas: `[EV-G]` afirma que la de la tx y la de la sesión
  // dan las mismas capacidades.
  const viewer = exerciseViewerOf(actor, await getMemberAccess(actor));
  if (!db) {
    return resolveCapabilities(
      actor.entitlements.plan,
      actor.tenantId,
      actor.entitlements.vertical,
      actor.entitlements,
      viewer
    );
  }
  const tenant = await withTenantDb(actor.tenantId, db, (c) =>
    c.tenant.findUnique({
      where: { id: actor.tenantId },
      // T3b-1k2: + los overrides en la MISMA lectura (dos columnas, 0 sentencias nuevas).
      select: { saasPlan: true, vertical: true, moduleGrants: true, moduleRevokes: true },
    })
  );
  // Falla cerrado: sin fila de tenant → General (sin catálogo, sin nada).
  if (!tenant) return resolveCapabilities("INDIVIDUAL", actor.tenantId, "GENERAL", NO_MODULE_OVERRIDES, viewer);
  return resolveCapabilities(tenant.saasPlan, actor.tenantId, tenant.vertical, parseModuleOverrides(tenant), viewer);
}

export function resolveCapabilities(
  plan: SaasPlan,
  tenantId: string,
  vertical: TenantVertical = "KINESIOLOGY",
  // T3b-1k2: sin overrides = la matriz del plan (los callers que tienen el actor pasan `actor.entitlements`).
  overrides: ModuleOverrides = NO_MODULE_OVERRIDES,
  // CF6a · EJP-K (§A.0 ítem 8, C-EJP1): quinto y opcional, con default CERRADO. La firma de 2 argumentos es contrato
  // (`plan-gating.test.ts`, `[CF6-EJP-K6]`); el único caller fuera de este archivo (`plans-engine-internal.ts`) pasa
  // `exerciseViewerOf(actor, actor.membership)` (C-EJP8 / guard C-EJP12).
  viewer: ExerciseViewer = NO_VIEWER
): ExerciseCapabilities {
  // El switch del turnero no influye en el catálogo: se pasa fijo.
  const modules = modulesFor({
    vertical,
    plan,
    publicBookingEnabled: false,
    moduleGrants: overrides.moduleGrants,
    moduleRevokes: overrides.moduleRevokes,
  });
  const catalogScope: CatalogScope = !modules.has("ejercicios")
    ? "none"
    : modules.has("ejerciciosGlobales")
      ? "full"
      : "own";
  const visibility: Prisma.ExerciseWhereInput =
    catalogScope === "none"
      ? // `in: []`: Prisma lo traduce a una condición siempre falsa (cero filas),
        // así cualquier `AND` con este fragmento devuelve vacío sin más lógica.
        { id: { in: [] } }
      : catalogScope === "own"
        ? ownExerciseWhere(tenantId, viewer)
        : { OR: [ownExerciseWhere(tenantId, viewer), { tenantId: null }] };
  return {
    plan,
    catalogScope,
    visibility,
    canCreate: modules.has("ejercicios"),
    canFavourite: modules.has("favoritos"),
    canBuildTemplates: modules.has("plantillas"),
    hasFullCatalog: catalogScope === "full",
    viewer,
    viewerKey: viewerKeyOf(viewer),
  };
}

/**
 * Filtro de ejercicios que se pueden ASIGNAR a una sesión (Planes P0, C8):
 * la visibilidad del catálogo (`gate.visibility`: propios / + global según el
 * `catalogScope`) **y** no archivado.
 *
 * Por qué aparte de `visibility`: los write-paths de Diagnóstico, plantillas y
 * sesiones validaban solo `gate.visibility`, así que un ejercicio archivado
 * (que ya no aparece en la biblioteca) se podía seguir asignando por id. Ver
 * los it.fails de S02d/S02t. El browse de la biblioteca ya combinaba las dos
 * condiciones a mano (`lib/exercises.ts`); esto las junta en un solo lugar.
 *
 * Se combina con AND junto al resto del where:
 * `where: { AND: [{ id: { in: ids } }, assignableExerciseWhere(gate)] }`.
 */
export function assignableExerciseWhere(
  gate: Pick<ExerciseCapabilities, "visibility">
): Prisma.ExerciseWhereInput {
  return { AND: [gate.visibility, { archivedAt: null }] };
}
