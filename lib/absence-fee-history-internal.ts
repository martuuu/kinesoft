import "server-only";
/**
 * CF6a W1 · MH-S (C-MH1, C-MH2; B19): lector del historial de la multa por ausencia. `server-only` y sin `"use server"`:
 * no es un RPC (asume el gate del caller y el `tx` de `runWithRls`); la action es `lib/absence-fee-history.ts`.
 *
 * UNA sentencia de datos (C-MH1, `[CF6-MH-S4]`): las versiones de los dos alcances, los nombres (LEFT JOIN a la
 * `Membership` DEL CONSULTORIO y a su `UserProfile`) y la validación del profesional (que sea del consultorio) viajan en
 * el mismo SELECT. Por qué no `findMany` + `membership.findMany` como `listRevenueSharesInTx`: el historial se abre a
 * pedido desde el editor (Configuración y «Mi agenda») y C-MH1 fija una sola ida a la base; y la validación del
 * profesional adentro evita la sentencia extra de `practitionerOfTenantInTx`.
 *
 * Tope por alcance (B19): cada alcance se corta en su propio `LIMIT 31` (30 + 1 para saber si hay más) ANTES de unir,
 * así 30 versiones del consultorio no desplazan las del profesional ni al revés. El 31 se descarta acá y prende
 * `truncated`. Usa el índice `AbsenceFeeRule_tenantId_practitionerId_effectiveFrom_idx` (M33) en los dos brazos.
 *
 * Nombres (C-MH2): se resuelven por membresía DEL CONSULTORIO, nunca por `UserProfile` a secas: un usuario sin
 * membresía acá (superadmin desde Plataforma, o un autor que no es del equipo) sale `support` («Soporte») y su nombre
 * no se lee. Con `showClinicNames = false` (quien mira no tiene `tenant.sensitive`) las versiones del consultorio salen
 * sin autor ni cierre (`namesHidden`): el CASE va en el SQL para que esos nombres ni salgan de la base. Una membresía
 * archivada (BC4: quitado del equipo) sigue siendo fila y conserva su nombre: fue del equipo cuando la tocó.
 *
 * Aislamiento: `tenantId` a mano en cada brazo, en los JOIN y en el EXISTS del profesional (en prod la conexión es
 * BYPASSRLS). Un `practitionerId` de otro consultorio → `null` (la action lo traduce a «no encontrado»).
 */
import type { DbClient } from "@/lib/rls";
import { displayUserName } from "@/lib/display-name";
import { absenceFeeRuleValuesOf } from "@/lib/practitioner-booking-policy-types";
import {
  ABSENCE_FEE_HISTORY_LIMIT,
  type AbsenceFeeHistoryActor,
  type AbsenceFeeRuleHistoryEntry,
  type AbsenceFeeRuleHistoryView,
} from "@/lib/absence-fee-history-types";

type Tx = DbClient;

type ActorKind = "member" | "support" | null;

type HistoryRow = {
  scopeOk: boolean;
  rows: Array<{
    id: string;
    practitionerId: string | null;
    active: boolean;
    amountKind: string;
    fixedCents: number | null;
    percentBps: number | null;
    onNoShow: boolean;
    onLateCancel: boolean;
    chargeViaMp: boolean;
    effectiveFrom: string;
    effectiveTo: string | null;
    createdKind: ActorKind;
    createdName: string | null;
    closedKind: ActorKind;
    closedName: string | null;
    namesHidden: boolean;
  }> | null;
};

/** `timestamp(3)` sin zona sale de `to_json` como «2026-11-14T10:00:00.123»: es UTC (mismo criterio que AUS-CFG). */
function isoOfDbTimestamp(s: string): string {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).toISOString();
}

function actorOf(kind: ActorKind, name: string | null): AbsenceFeeHistoryActor | null {
  if (kind === "support") return { kind: "support" };
  if (kind === "member") return { kind: "member", name: displayUserName(name) };
  return null;
}

/**
 * Historial de la multa del alcance (`practitionerId` null = el consultorio). Con un profesional trae sus versiones y
 * las del consultorio. `showClinicNames` = el actor tiene `tenant.sensitive` (las del profesional siempre van con nombre:
 * solo las ve él mismo o quien tiene `tenant.sensitive`). `null` = el profesional no es del consultorio.
 */
export async function loadAbsenceFeeRuleHistoryInTx(
  tx: Tx,
  tenantId: string,
  opts: { practitionerId: string | null; showClinicNames: boolean },
): Promise<AbsenceFeeRuleHistoryView | null> {
  const pid = opts.practitionerId;
  const show = opts.showClinicNames;
  const fetch = ABSENCE_FEE_HISTORY_LIMIT + 1;
  const [row] = await tx.$queryRaw<HistoryRow[]>`
    WITH v AS (
      (SELECT r."id", r."practitionerId", r."active", r."amountKind", r."fixedCents", r."percentBps", r."onNoShow",
              r."onLateCancel", r."chargeViaMp", r."effectiveFrom", r."effectiveTo", r."createdAt",
              r."createdByUserId", r."closedByUserId"
         FROM "AbsenceFeeRule" r
        WHERE r."tenantId" = ${tenantId} AND r."practitionerId" IS NULL
        ORDER BY r."effectiveFrom" DESC, r."createdAt" DESC, r."id" DESC
        LIMIT ${fetch}::int)
      UNION ALL
      (SELECT r."id", r."practitionerId", r."active", r."amountKind", r."fixedCents", r."percentBps", r."onNoShow",
              r."onLateCancel", r."chargeViaMp", r."effectiveFrom", r."effectiveTo", r."createdAt",
              r."createdByUserId", r."closedByUserId"
         FROM "AbsenceFeeRule" r
        WHERE r."tenantId" = ${tenantId} AND ${pid}::text IS NOT NULL AND r."practitionerId" = ${pid}::text
        ORDER BY r."effectiveFrom" DESC, r."createdAt" DESC, r."id" DESC
        LIMIT ${fetch}::int)
    ), n AS (
      SELECT v.*, NOT (${show}::boolean OR v."practitionerId" IS NOT NULL) AS "hidden",
             mc."id" AS "createdMember", uc."fullName" AS "createdFullName",
             mx."id" AS "closedMember", ux."fullName" AS "closedFullName"
        FROM v
        LEFT JOIN "Membership" mc ON mc."tenantId" = ${tenantId} AND mc."userId" = v."createdByUserId"
        LEFT JOIN "UserProfile" uc ON uc."id" = mc."userId"
        LEFT JOIN "Membership" mx ON mx."tenantId" = ${tenantId} AND mx."userId" = v."closedByUserId"
        LEFT JOIN "UserProfile" ux ON ux."id" = mx."userId"
    )
    SELECT
      (${pid}::text IS NULL OR EXISTS (
         SELECT 1 FROM "Practitioner" p WHERE p."id" = ${pid}::text AND p."tenantId" = ${tenantId})) AS "scopeOk",
      (SELECT json_agg(json_build_object(
                'id', n."id", 'practitionerId', n."practitionerId", 'active', n."active", 'amountKind', n."amountKind",
                'fixedCents', n."fixedCents", 'percentBps', n."percentBps", 'onNoShow', n."onNoShow",
                'onLateCancel', n."onLateCancel", 'chargeViaMp', n."chargeViaMp",
                'effectiveFrom', n."effectiveFrom", 'effectiveTo', n."effectiveTo",
                'namesHidden', n."hidden",
                'createdKind', CASE WHEN n."hidden" OR n."createdByUserId" IS NULL THEN NULL
                                    WHEN n."createdMember" IS NULL THEN 'support' ELSE 'member' END,
                'createdName', CASE WHEN n."hidden" OR n."createdMember" IS NULL THEN NULL ELSE n."createdFullName" END,
                'closedKind', CASE WHEN n."hidden" OR n."closedByUserId" IS NULL THEN NULL
                                   WHEN n."closedMember" IS NULL THEN 'support' ELSE 'member' END,
                'closedName', CASE WHEN n."hidden" OR n."closedMember" IS NULL THEN NULL ELSE n."closedFullName" END)
              ORDER BY n."effectiveFrom" DESC, n."createdAt" DESC, n."id" DESC)
         FROM n) AS "rows"`;

  if (!row?.scopeOk) return null;

  // Corte por alcance: el orden global es el mismo que el de cada brazo, así que el 31 de un alcance es el último de
  // ese alcance en la lista.
  const seen = { clinic: 0, practitioner: 0 };
  let truncated = false;
  const entries: AbsenceFeeRuleHistoryEntry[] = [];
  for (const r of row.rows ?? []) {
    const scope = r.practitionerId === null ? "clinic" : "practitioner";
    if (seen[scope] >= ABSENCE_FEE_HISTORY_LIMIT) {
      truncated = true;
      continue;
    }
    seen[scope] += 1;
    entries.push({
      id: r.id,
      scope,
      practitionerId: r.practitionerId,
      effectiveFrom: isoOfDbTimestamp(r.effectiveFrom),
      effectiveTo: r.effectiveTo === null ? null : isoOfDbTimestamp(r.effectiveTo),
      createdBy: actorOf(r.createdKind, r.createdName),
      closedBy: actorOf(r.closedKind, r.closedName),
      namesHidden: r.namesHidden,
      ...absenceFeeRuleValuesOf(r),
    });
  }

  const openOf = (scope: AbsenceFeeRuleHistoryEntry["scope"]) =>
    entries.find((e) => e.scope === scope && e.effectiveTo === null)?.id ?? null;
  const rulingId = (pid !== null ? openOf("practitioner") : null) ?? openOf("clinic");

  return { practitionerId: pid, rulingId, entries, limit: ABSENCE_FEE_HISTORY_LIMIT, truncated };
}
