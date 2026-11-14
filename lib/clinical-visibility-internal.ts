/**
 * BC2 · HC por registro (M32, ADR-046) · sesión K-SCOPE (W1). El resolver ÚNICO de visibilidad clínica (C-HCR3):
 *   - `loadClinicalScope(tx, actor, patientIds)` resuelve en UNA sentencia (también para 50 pacientes: [HCR-V14] /
 *     bulk de `hcr-scope`), así una lista suma ≤ 1 sentencia por request;
 *   - los fragmentos SQL (`noteVisibleSql`…) son el espejo de los Prisma de `lib/clinical-visibility-logic.ts`;
 *     [HCR-P1] los cruza sobre el mismo fixture.
 *
 * C-HCR3 (literal): «`lib/clinical-visibility-{logic,internal,types}.ts`: `loadClinicalScope(tx, actor, patientIds)`
 * resuelve en 1 sentencia; fragmentos Prisma (`noteVisibleWhere`…) y SQL (`noteVisibleSql`) con un test de paridad; en
 * las listas, ≤ 1 sentencia extra por request; el PHI se nulifica en el server.»
 *
 * Corre en la tx del llamador (`runWithRls`): todas las tablas que lee tienen RLS por consultorio y además filtra
 * `tenantId` a mano (en prod la conexión es BYPASSRLS: el filtro es la barrera).
 */
import "server-only";

import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { modulesFor } from "@/lib/tenant-modules";
import { buildClinicalScope, emptyClinicalScope, kindReadable, scopeSqlInputs } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope, ClinicalScopeRow } from "@/lib/clinical-visibility-types";

/**
 * Scope clínico del actor sobre `patientIds` (C-HCR3). Sin `clinical.read`, sin profesional (Secretaria, Facturación,
 * Titular sin agenda, soporte: C-HCR10) o sin pacientes → scope vacío SIN ir a la base (0 sentencias).
 *
 * La sentencia (CTEs + subconsultas `ARRAY(…)`, una sola ida a la base):
 *   - `pts`: los pacientes pedidos que son del consultorio (con su a cargo);
 *   - `g`: los grants VIVOS hacia mí sobre esos pacientes (índice parcial `ClinicalAccessGrant_grantee_live_idx`);
 *   - por paciente: autores AUTHOR / CUSTODY; usuarios de los autores (yo incluido: `PatientExerciseShare`, PA-3);
 *     raíces y archivos con grant NOTE/FILE cuyo autor ACTUAL = autor del grant (W0-REV-1: el grant se resuelve por el
 *     registro, nunca solo por `grant.authorPractitionerId`); planes de los que soy EQUIPO (responsable — o el a cargo si
 *     es legacy — ∪ PLAN ∪ custodio del responsable) y los que solo LEO (AUTHOR del responsable, C-HCR6); los scopes de
 *     los grants vivos (C-HCR1, para K-VIS).
 */
export async function loadClinicalScope(
  tx: DbClient,
  actor: Actor,
  patientIds: readonly string[]
): Promise<ClinicalScope> {
  const caps = await capabilitiesForActor(actor); // sin query: `actor.membership` viene de la foto (lib/authz.ts)
  const base = {
    tenantId: actor.tenantId,
    viewerUserId: actor.userId,
    // `null` = no atiende: `normalizeBase` lo ata a `canRead` (nunca `null === null` contra un autor; guard IAM-4a).
    viewerPractitionerId: actor.practitionerId ?? null,
    canRead: caps.has("clinical.read") && !actor.support,
    modules: modulesFor(actor.entitlements),
  };
  const empty = emptyClinicalScope(base);
  const ids = [...new Set(patientIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (!empty.canRead || empty.viewerPractitionerId === null || ids.length === 0) return empty;
  const tenantId = actor.tenantId;
  const me = empty.viewerPractitionerId;

  const rows = await tx.$queryRaw<ClinicalScopeRow[]>`
    WITH pts AS (
      SELECT p.id, p."assignedPractitionerId" AS assigned
        FROM "Patient" p
       WHERE p."tenantId" = ${tenantId} AND p.id = ANY(${ids}::text[])
    ), g AS (
      SELECT g."patientId", g.scope, g."authorPractitionerId" AS author, g."noteId", g."fileId", g."programId"
        FROM "ClinicalAccessGrant" g
       WHERE g."tenantId" = ${tenantId} AND g."granteePractitionerId" = ${me} AND g."revokedAt" IS NULL
         AND g."patientId" = ANY(${ids}::text[])
    ), gc AS (
      -- ZA-2 (C-HCR7): una CUSTODY cuenta solo mientras su autor NO atiende. Si el autor volvió (reactivado, rol que
      -- atiende, «¿Atiende?», invitación nueva, plan que sube), su HC no es «de alguien que se fue»: las escrituras
      -- que lo reabren la revocan (CUSTODY_ENDED) y esto cubre cualquier camino que no lo haga.
      SELECT g.* FROM g WHERE g.scope = 'CUSTODY' AND ${custodyAuthorDepartedSql(Prisma.sql`g.author`, tenantId)}
    )
    SELECT pts.id AS "patientId",
           pts.assigned AS "assignedPractitionerId",
           ARRAY(SELECT DISTINCT g.author FROM g WHERE g."patientId" = pts.id AND g.scope = 'AUTHOR') AS "authorGrantors",
           ARRAY(SELECT DISTINCT gc.author FROM gc WHERE gc."patientId" = pts.id) AS "custodyGrantors",
           ARRAY(SELECT DISTINCT pr."userId" FROM "Practitioner" pr
                  WHERE pr."tenantId" = ${tenantId}
                    AND (pr.id = ${me}
                         OR pr.id IN (SELECT g.author FROM g WHERE g."patientId" = pts.id AND g.scope = 'AUTHOR')
                         OR pr.id IN (SELECT gc.author FROM gc WHERE gc."patientId" = pts.id))
                ) AS "authorUserIds",
           ARRAY(SELECT DISTINCT n.id FROM g
                   JOIN "ClinicalNote" n ON n.id = g."noteId" AND n."tenantId" = ${tenantId}
                    AND n."patientId" = g."patientId" AND n."authorPractitionerId" = g.author
                  WHERE g."patientId" = pts.id AND g.scope = 'NOTE') AS "noteIds",
           ARRAY(SELECT DISTINCT f.id FROM g
                   JOIN "PatientFile" f ON f.id = g."fileId" AND f."tenantId" = ${tenantId}
                    AND f."patientId" = g."patientId" AND f."authorPractitionerId" = g.author
                  WHERE g."patientId" = pts.id AND g.scope = 'FILE') AS "fileIds",
           ARRAY(SELECT tp.id FROM "TreatmentProgram" tp
                  WHERE tp."tenantId" = ${tenantId} AND tp."patientId" = pts.id
                    AND (COALESCE(tp."practitionerId", pts.assigned) = ${me}
                         OR EXISTS (SELECT 1 FROM g WHERE g."patientId" = pts.id AND g.scope = 'PLAN' AND g."programId" = tp.id)
                         OR EXISTS (SELECT 1 FROM gc WHERE gc."patientId" = pts.id
                                       AND gc.author = COALESCE(tp."practitionerId", pts.assigned)))
                  ORDER BY tp.id) AS "teamProgramIds",
           ARRAY(SELECT tp.id FROM "TreatmentProgram" tp
                  WHERE tp."tenantId" = ${tenantId} AND tp."patientId" = pts.id
                    AND EXISTS (SELECT 1 FROM g WHERE g."patientId" = pts.id AND g.scope = 'AUTHOR'
                                   AND g.author = COALESCE(tp."practitionerId", pts.assigned))
                  ORDER BY tp.id) AS "readProgramIds",
           ARRAY(SELECT DISTINCT g.scope FROM g WHERE g."patientId" = pts.id) AS "liveGrantScopes"
      FROM pts`;
  return buildClinicalScope(base, rows);
}

/**
 * ZA-2 (C-HCR7): «el autor de esta custodia ya NO atiende en `tenantId`» = NOT (espejo SQL de
 * `bookablePractitionerWhere(tenantId, { includeDisabledFilter: true })`: usuario habilitado + membresía aceptada, sin
 * suspender, PRACTITIONER u OWNER `clinical`). Es la condición de `transferClinicalCustody` (`custodyFromActive`) leída
 * en cada lectura: la custodia vale solo mientras sigue siendo cierta. Lo usan el resolver y la marca «Pendiente de
 * confirmar» de la timeline; los lectores Prisma (`custodyAuthorsInTx`, `planTeamInTx`) usan el `where` original y
 * `lib/bookings-core.ts` (fuera del grafo de `lib/clinical-*` por el portal) su propia copia; `[HCR-ZA2b]` los cruza.
 * `authorCol` es una columna del llamador (nunca input del usuario).
 */
export function custodyAuthorDepartedSql(authorCol: Prisma.Sql, tenantId: string): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM "Practitioner" hcr_pr
      JOIN "UserProfile" hcr_u ON hcr_u.id = hcr_pr."userId" AND hcr_u."disabledAt" IS NULL
      JOIN "Membership" hcr_m ON hcr_m."userId" = hcr_pr."userId" AND hcr_m."tenantId" = ${tenantId}
       AND hcr_m."acceptedAt" IS NOT NULL AND hcr_m."disabledAt" IS NULL
       AND (hcr_m.role = 'PRACTITIONER' OR (hcr_m.role = 'OWNER' AND hcr_m.clinical))
     WHERE hcr_pr.id = ${authorCol} AND hcr_pr."tenantId" = ${tenantId})`;
}

// ─── Fragmentos SQL (espejo de los Prisma; [HCR-P1]) ────────────────────────────────────────────────────────────────

/** Alias de SQL que se interpola crudo: solo identificadores simples (nunca input del usuario). */
function alias(a: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(a) || a.toLowerCase() === "hcr_root") throw new Error(`[clinical-visibility] alias inválido: ${a}`);
  return Prisma.raw(a);
}

const FALSE = Prisma.sql`FALSE`;

/** `(a."patientId", a.<col>) IN (pares extra)` o nada si no hay pares. */
function pairsSql(scope: ClinicalScope, a: Prisma.Sql, col: Prisma.Sql): Prisma.Sql | null {
  const { pairs } = scopeSqlInputs(scope);
  if (pairs.patientIds.length === 0) return null;
  return Prisma.sql`(${a}."patientId", ${a}.${col}) IN (SELECT * FROM unnest(${pairs.patientIds}::text[], ${pairs.authorIds}::text[]))`;
}

function rootSql(scope: ClinicalScope, a: Prisma.Sql): Prisma.Sql {
  const { patientIds, noteIds } = scopeSqlInputs(scope);
  const parts: Prisma.Sql[] = [Prisma.sql`${a}."authorPractitionerId" = ${scope.viewerPractitionerId}`];
  const pairs = pairsSql(scope, a, Prisma.raw(`"authorPractitionerId"`));
  if (pairs) parts.push(pairs);
  if (noteIds.length > 0) parts.push(Prisma.sql`${a}.id = ANY(${noteIds}::text[])`);
  return Prisma.sql`(${a}."patientId" = ANY(${patientIds}::text[]) AND (${Prisma.join(parts, " OR ")}))`;
}

/** Raíz visible (espejo de `noteRootVisibleWhere`): úsalo sobre el alias de la RAÍZ (p. ej. el de un documento). */
export function noteRootVisibleSql(scope: ClinicalScope, rootAlias: string): Prisma.Sql {
  if (!kindReadable(scope, "note") || scope.patients.size === 0) return FALSE;
  return rootSql(scope, alias(rootAlias));
}

/** Raíz o enmienda visible (espejo de `noteVisibleWhere`): la enmienda hereda de su raíz. */
export function noteVisibleSql(scope: ClinicalScope, noteAlias: string): Prisma.Sql {
  if (!kindReadable(scope, "note") || scope.patients.size === 0) return FALSE;
  const n = alias(noteAlias);
  const r = Prisma.raw("hcr_root");
  return Prisma.sql`(CASE WHEN ${n}."amendsNoteId" IS NULL THEN ${rootSql(scope, n)}
    ELSE EXISTS (SELECT 1 FROM "ClinicalNote" hcr_root
                  WHERE hcr_root.id = ${n}."amendsNoteId" AND hcr_root."tenantId" = ${n}."tenantId" AND ${rootSql(scope, r)}) END)`;
}

/** Archivo visible (espejo de `fileVisibleWhere`). Autor NULL nunca matchea (PA-13). */
export function fileVisibleSql(scope: ClinicalScope, fileAlias: string): Prisma.Sql {
  if (!kindReadable(scope, "file") || scope.patients.size === 0) return FALSE;
  const f = alias(fileAlias);
  const { patientIds, fileIds } = scopeSqlInputs(scope);
  const parts: Prisma.Sql[] = [Prisma.sql`${f}."authorPractitionerId" = ${scope.viewerPractitionerId}`];
  const pairs = pairsSql(scope, f, Prisma.raw(`"authorPractitionerId"`));
  if (pairs) parts.push(pairs);
  if (fileIds.length > 0) parts.push(Prisma.sql`${f}.id = ANY(${fileIds}::text[])`);
  return Prisma.sql`(${f}."patientId" = ANY(${patientIds}::text[]) AND (${Prisma.join(parts, " OR ")}))`;
}

/** Resumen por autor visible (espejo de `summaryVisibleWhere`). */
export function summaryVisibleSql(scope: ClinicalScope, summaryAlias: string): Prisma.Sql {
  if (!kindReadable(scope, "summary") || scope.patients.size === 0) return FALSE;
  const s = alias(summaryAlias);
  const { patientIds } = scopeSqlInputs(scope);
  const parts: Prisma.Sql[] = [Prisma.sql`${s}."authorPractitionerId" = ${scope.viewerPractitionerId}`];
  const pairs = pairsSql(scope, s, Prisma.raw(`"authorPractitionerId"`));
  if (pairs) parts.push(pairs);
  return Prisma.sql`(${s}."patientId" = ANY(${patientIds}::text[]) AND (${Prisma.join(parts, " OR ")}))`;
}

/**
 * Parte clínica de una sesión visible (espejo de `sessionClinicalVisibleWhere`). Necesita el alias de la sesión y el
 * de su plan (`JOIN "TreatmentProgram" tp ON tp.id = s."programId"`): Session no tiene `tenantId` ni `patientId`.
 */
export function sessionClinicalVisibleSql(scope: ClinicalScope, sessionAlias: string, programAlias: string): Prisma.Sql {
  if (!kindReadable(scope, "planClinical") || scope.patients.size === 0) return FALSE;
  const s = alias(sessionAlias);
  const tp = alias(programAlias);
  const { patientIds, readProgramIds, pairs } = scopeSqlInputs(scope);
  const parts: Prisma.Sql[] = [Prisma.sql`${s}."clinicalAuthorPractitionerId" = ${scope.viewerPractitionerId}`];
  if (readProgramIds.length > 0) parts.push(Prisma.sql`${s}."programId" = ANY(${readProgramIds}::text[])`);
  if (pairs.patientIds.length > 0) {
    parts.push(
      Prisma.sql`(${tp}."patientId", ${s}."clinicalAuthorPractitionerId") IN (SELECT * FROM unnest(${pairs.patientIds}::text[], ${pairs.authorIds}::text[]))`
    );
  }
  return Prisma.sql`(${tp}."patientId" = ANY(${patientIds}::text[]) AND (${Prisma.join(parts, " OR ")}))`;
}
