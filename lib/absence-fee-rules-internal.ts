import "server-only";
/**
 * BC3 W1 · AUS-CFG (C-AUS1, decisiones 15 y 33; M33): helpers de DB de la configuración de la regla por profesional.
 * `server-only` y sin `"use server"`: ninguno es un RPC (asumen el gate del caller y el `tx` de `runWithRls`).
 *
 *  - Multa (`AbsenceFeeRule`, append-only, molde `lib/revenue-share-internal.ts`): `writeAbsenceFeeRuleVersionInTx`
 *    (cerrar la vigente + abrir otra desde ahora) y `closeAbsenceFeeRuleInTx` («Usar la del consultorio»), los dos bajo
 *    el advisory lock del ALCANCE (`kinesoft:absfee:<tenant>:<profesional | clinic>`) y con CAS contra la vigente que
 *    vio el editor. El trigger `absence_fee_rule_guard` solo deja cerrar una vigente (23514 «solo se cierra una
 *    versión vigente») y los únicos parciales `AbsenceFeeRule_{clinic,practitioner}_open_key` dejan una vigente por
 *    alcance (23505): son la red para un escritor que no tome el lock (`isAbsenceFeeRuleConflict`).
 *  - Plazos y seña (`PractitionerBookingPolicy`): `writePractitionerBookingPolicyInTx` con `FOR UPDATE` de la fila y
 *    CAS por `updatedAt`.
 *  - Lectura para Configuración y «Mi agenda»: `loadBookingPolicyConfigInTx`, UNA sentencia (E15: Configuración +1).
 *
 * Por qué un lock por ALCANCE y no del consultorio entero (a diferencia del reparto): las versiones de la multa no se
 * validan como grafo; dos profesionales distintos no se pisan, y el del consultorio no depende de los overrides. La
 * clave incluye el alcance para que la vigente «no había» (`expectedOpenId = null`) quede serializada igual: dos
 * primeros guardados en paralelo del mismo alcance esperan el mismo lock y el segundo ve la versión del primero (→ CAS).
 * Sin `Tenant FOR KEY SHARE` previo: ningún camino toma este lock con la fila del Tenant `FOR UPDATE` (el INSERT toma
 * KEY SHARE de Tenant/Practitioner por sus FK, que no choca con nada que espere este lock).
 *
 * Aislamiento: cada query lleva `tenantId` a mano (en prod la conexión es BYPASSRLS). El profesional se valida ANTES de
 * escribir (`practitionerOfTenantInTx`): la FK compuesta frenaría un id ajeno recién con un 23503 sin copy.
 * Hora: `effectiveFrom` / `effectiveTo` = `now` del server (vigencia por INSTANTE, D-CF2-18 / C-AUS1); si la vigente
 * empezara «después» (reloj de otra instancia unos ms adelantado) se cierra en su propio `effectiveFrom` (CHECK
 * `AbsenceFeeRule_period_check`) y la nueva arranca ahí: duración cero no cubre ningún turno.
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import {
  BOOKING_POLICY_CONFIG_AUDIT,
  absenceFeeRuleValuesOf,
  policyColumnsOf,
  policyValuesOf,
  sameAbsenceFeeRule,
  samePractitionerPolicy,
  type AbsenceFeeRuleValues,
  type AbsenceFeeRuleView,
  type BookingPolicyConfigView,
  type PractitionerBookingPolicyValues,
  type PractitionerBookingPolicyView,
} from "@/lib/practitioner-booking-policy-types";
// CF6b PSM-POL (C-PSM15): el tercer `json_agg` de `loadBookingPolicyConfigInTx` (la regla del plan) usa las piezas de K1.
import { planPolicyRuleFromRow, planPolicyRuleViewOf, type RawPlanPolicyRuleRow } from "@/lib/plan-policy-logic";
import type { PlanPolicyRuleView } from "@/lib/plan-policy-types";

type Tx = DbClient;

// ── Locks y validaciones ───────────────────────────────────────────────────────────────────────────────────────────

/** Clave del advisory lock de la multa de UN alcance (exportada para los tests de carrera). */
export function absenceFeeRuleLockKey(tenantId: string, practitionerId: string | null): string {
  return `kinesoft:absfee:${tenantId}:${practitionerId ?? "clinic"}`;
}

/** Lock EXCLUSIVO del alcance, con alcance de tx (se suelta en el COMMIT/ROLLBACK). Se toma ANTES de leer la vigente. */
export async function lockAbsenceFeeRuleScopeInTx(tx: Tx, tenantId: string, practitionerId: string | null): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${absenceFeeRuleLockKey(tenantId, practitionerId)}, 0))`;
}

/**
 * ¿El profesional es DEL consultorio? Cualquier estado (a uno suspendido se le puede seguir cambiando o cerrando la
 * regla: sus turnos de antes siguen siendo suyos). Un id de otro consultorio cae en el mismo `false` que uno inexistente.
 */
export async function practitionerOfTenantInTx(tx: Tx, tenantId: string, practitionerId: string): Promise<boolean> {
  const p = await tx.practitioner.findFirst({ where: { id: practitionerId, tenantId }, select: { id: true } });
  return p !== null;
}

const RULE_SELECT = {
  id: true,
  practitionerId: true,
  active: true,
  amountKind: true,
  fixedCents: true,
  percentBps: true,
  onNoShow: true,
  onLateCancel: true,
  chargeViaMp: true,
  effectiveFrom: true,
} as const;

type OpenRuleRow = Prisma.AbsenceFeeRuleGetPayload<{ select: typeof RULE_SELECT }>;

/** La versión VIGENTE de un alcance (`practitionerId` null = la del consultorio). Leer bajo el lock del alcance. */
export async function openAbsenceFeeRuleInTx(tx: Tx, tenantId: string, practitionerId: string | null): Promise<OpenRuleRow | null> {
  return tx.absenceFeeRule.findFirst({
    where: { tenantId, practitionerId, effectiveTo: null },
    select: RULE_SELECT,
  });
}

// ── Errores de la base ─────────────────────────────────────────────────────────────────────────────────────────────

/** SQLSTATE de un error de Postgres que atraviesa Prisma (mismo parseo que `lib/patient-documents-internal.ts`). */
function pgErrorCode(e: unknown): string | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (e.meta as { code?: unknown } | undefined)?.code;
    if (typeof meta === "string") return meta;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    const m = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"/.exec(e.message);
    return m?.[1] ?? m?.[2] ?? null;
  }
  return null;
}

function pgErrorText(e: unknown): string {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) return "";
  const meta = e instanceof Prisma.PrismaClientKnownRequestError ? (e.meta as { message?: unknown } | undefined)?.message : null;
  const metaAll = e instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(e.meta ?? {}) : "";
  return `${e.message} ${typeof meta === "string" ? meta : ""} ${metaAll}`;
}

/** Texto del trigger de solo cierre de M33 (`absence_fee_rule_guard`, 23514; AUS-MIG-H5). */
const RULE_GUARD_MESSAGE = "solo se cierra una versión vigente";
const RULE_OPEN_KEYS = ["AbsenceFeeRule_clinic_open_key", "AbsenceFeeRule_practitioner_open_key"];

/**
 * ¿El error es una carrera contra otra escritura de la multa? 23505 / P2002 de los únicos parciales «una vigente por
 * alcance», o el 23514 del trigger de solo cierre (otro la cerró entre la lectura y el UPDATE). Cualquier otro 23514 (un
 * CHECK de forma) NO es una carrera sino un bug (zod debería frenarlo): cae en el error genérico y se loguea (CF2-ZF3).
 */
export function isAbsenceFeeRuleConflict(e: unknown): boolean {
  const code = e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" ? "23505" : pgErrorCode(e);
  const text = pgErrorText(e);
  if (code === "23505") return RULE_OPEN_KEYS.some((k) => text.includes(k)) || e instanceof Prisma.PrismaClientKnownRequestError;
  return code === "23514" && text.includes(RULE_GUARD_MESSAGE);
}

/** El UPDATE de cierre no encontró la vigente (otro la cerró): se TIRA para que `runWithRls` haga ROLLBACK de todo. */
export class AbsenceFeeRuleConflictAbort extends Error {
  constructor() {
    super("absenceFeeRule.conflict");
  }
}

// ── Escrituras de la multa ─────────────────────────────────────────────────────────────────────────────────────────

export type RuleWriteOutcome =
  | { kind: "changed"; id: string }
  | { kind: "same"; id: string | null }
  | { kind: "conflict" };

/** Payload del audit: solo ids, centavos, bps y booleanos (C-AUS8). */
function ruleAuditValues(v: AbsenceFeeRuleValues) {
  return {
    active: v.active,
    amountKind: v.amountKind,
    fixedCents: v.fixedCents,
    percentBps: v.percentBps,
    onNoShow: v.onNoShow,
    onLateCancel: v.onLateCancel,
    chargeViaMp: v.chargeViaMp,
  };
}

/** Cierra la vigente en `at` con CAS a nivel fila (`effectiveTo: null`). Sin fila tocada → conflicto (rollback). */
async function closeOpenRule(tx: Tx, tenantId: string, ruleId: string, at: Date, actorUserId: string): Promise<void> {
  const closed = await tx.absenceFeeRule.updateMany({
    where: { id: ruleId, tenantId, effectiveTo: null },
    data: { effectiveTo: at, closedByUserId: actorUserId },
  });
  if (closed.count !== 1) throw new AbsenceFeeRuleConflictAbort();
}

/**
 * «Guardar desde ahora»: bajo el lock del alcance, CAS contra la vigente, y si cambia algo cierra la vigente en `now` y
 * abre otra desde `now`. Mismo contenido que la vigente = sin write ni audit (un doble clic no ensucia el historial).
 * Sin vigente del CONSULTORIO y con la multa apagada = sin write (sin fila ya es «sin multa», D-AUS-22). Para un
 * profesional, una versión apagada sin vigente SÍ se escribe: es «sin multa para mí» aunque el consultorio tenga una.
 * Asume el gate y el profesional ya validados por el caller.
 */
export async function writeAbsenceFeeRuleVersionInTx(
  tx: Tx,
  args: {
    tenantId: string;
    actorUserId: string;
    practitionerId: string | null;
    expectedOpenId: string | null;
    values: AbsenceFeeRuleValues;
  },
): Promise<RuleWriteOutcome> {
  const { tenantId, actorUserId, practitionerId, expectedOpenId, values } = args;
  await lockAbsenceFeeRuleScopeInTx(tx, tenantId, practitionerId);
  const current = await openAbsenceFeeRuleInTx(tx, tenantId, practitionerId);
  if ((current?.id ?? null) !== expectedOpenId) return { kind: "conflict" };
  const from = current ? absenceFeeRuleValuesOf(current) : null;
  if (from && sameAbsenceFeeRule(from, values)) return { kind: "same", id: current!.id };
  if (!current && practitionerId === null && !values.active) return { kind: "same", id: null };

  let now = new Date();
  if (current && current.effectiveFrom > now) now = current.effectiveFrom;
  if (current) await closeOpenRule(tx, tenantId, current.id, now, actorUserId);
  const created = await tx.absenceFeeRule.create({
    data: {
      tenantId,
      practitionerId,
      ...values,
      effectiveFrom: now,
      createdByUserId: actorUserId,
    },
    select: { id: true },
  });
  await auditInTx(tx, {
    tenantId,
    actorId: actorUserId,
    action: BOOKING_POLICY_CONFIG_AUDIT.feeRuleSet,
    entity: "AbsenceFeeRule",
    entityId: created.id,
    payload: {
      practitionerId,
      effectiveFrom: now.toISOString(),
      closedRuleId: current?.id ?? null,
      from: from ? ruleAuditValues(from) : null,
      to: ruleAuditValues(values),
    },
  });
  return { kind: "changed", id: created.id };
}

/**
 * «Usar la del consultorio»: cierra en `now` la vigente del profesional, sin abrir otra (desde ahí rige la del
 * consultorio). CAS: lo que vio el editor tiene que seguir siendo la vigente; si no, no se cierra a ciegas la que haya.
 */
export async function closeAbsenceFeeRuleInTx(
  tx: Tx,
  args: { tenantId: string; actorUserId: string; practitionerId: string; expectedOpenId: string },
): Promise<RuleWriteOutcome> {
  const { tenantId, actorUserId, practitionerId, expectedOpenId } = args;
  await lockAbsenceFeeRuleScopeInTx(tx, tenantId, practitionerId);
  const current = await openAbsenceFeeRuleInTx(tx, tenantId, practitionerId);
  if (!current || current.id !== expectedOpenId) return { kind: "conflict" };
  let now = new Date();
  if (current.effectiveFrom > now) now = current.effectiveFrom;
  await closeOpenRule(tx, tenantId, current.id, now, actorUserId);
  await auditInTx(tx, {
    tenantId,
    actorId: actorUserId,
    action: BOOKING_POLICY_CONFIG_AUDIT.feeRuleInherit,
    entity: "AbsenceFeeRule",
    entityId: current.id,
    payload: {
      practitionerId,
      effectiveTo: now.toISOString(),
      from: ruleAuditValues(absenceFeeRuleValuesOf(current)),
    },
  });
  return { kind: "changed", id: current.id };
}

// ── Plazos y seña del profesional ──────────────────────────────────────────────────────────────────────────────────

export type PolicyWriteOutcome =
  | { kind: "changed"; updatedAt: Date | null }
  | { kind: "same"; updatedAt: Date | null }
  | { kind: "stale" };

type PolicyLockRow = {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  depositMode: string | null;
  depositKind: string | null;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
  updatedAt: Date;
};

/** Payload del audit de plazos y seña: minutos, modo/tipo, centavos y bps (C-AUS8). */
function policyAuditValues(v: PractitionerBookingPolicyValues) {
  return { cancelMinMinutes: v.cancelMinMinutes, rescheduleMinMinutes: v.rescheduleMinMinutes, deposit: v.deposit };
}

/**
 * Guarda el override del profesional. `FOR UPDATE` de la fila (el `from` del audit es el que se pisó) + CAS por
 * `updatedAt` (`expectedUpdatedAt` null = «no había fila»). Mismo contenido = sin write ni audit. «Usar la del
 * consultorio» en todo = la fila queda con todo NULL (no se borra: es configuración, y el `updatedAt` sigue siendo la
 * versión del form). Sin fila y todo heredado = sin write. Un primer guardado en paralelo: el PK deja pasar uno; el
 * otro es P2002 y el caller lo traduce a conflicto.
 */
export async function writePractitionerBookingPolicyInTx(
  tx: Tx,
  args: {
    tenantId: string;
    actorUserId: string;
    practitionerId: string;
    expectedUpdatedAt: string | null;
    values: PractitionerBookingPolicyValues;
  },
): Promise<PolicyWriteOutcome> {
  const { tenantId, actorUserId, practitionerId, expectedUpdatedAt, values } = args;
  const [prev] = await tx.$queryRaw<PolicyLockRow[]>`
    SELECT "cancelMinMinutes", "rescheduleMinMinutes", "depositMode", "depositKind", "depositFixedCents",
           "depositPercentBps", "updatedAt"
      FROM "PractitionerBookingPolicy"
     WHERE "practitionerId" = ${practitionerId} AND "tenantId" = ${tenantId}
       FOR UPDATE`;
  if (expectedUpdatedAt === null) {
    if (prev) return { kind: "stale" };
  } else if (!prev || prev.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) {
    return { kind: "stale" };
  }
  const from = prev ? policyValuesOf(prev) : null;
  if (from && samePractitionerPolicy(from, values)) return { kind: "same", updatedAt: prev!.updatedAt };
  if (!prev && samePractitionerPolicy({ cancelMinMinutes: null, rescheduleMinMinutes: null, deposit: null }, values)) {
    return { kind: "same", updatedAt: null };
  }

  const cols = policyColumnsOf(values);
  let updatedAt: Date;
  if (prev) {
    // CAS en la misma sentencia (la fila ya está FOR UPDATE: es cinturón y tirantes).
    const u = await tx.practitionerBookingPolicy.updateMany({
      where: { practitionerId, tenantId, updatedAt: prev.updatedAt },
      data: { ...cols, updatedByUserId: actorUserId },
    });
    if (u.count !== 1) return { kind: "stale" };
    updatedAt = (
      await tx.practitionerBookingPolicy.findFirstOrThrow({ where: { practitionerId, tenantId }, select: { updatedAt: true } })
    ).updatedAt;
  } else {
    updatedAt = (
      await tx.practitionerBookingPolicy.create({
        data: { practitionerId, tenantId, ...cols, updatedByUserId: actorUserId },
        select: { updatedAt: true },
      })
    ).updatedAt;
  }
  await auditInTx(tx, {
    tenantId,
    actorId: actorUserId,
    action: BOOKING_POLICY_CONFIG_AUDIT.policyUpdate,
    entity: "PractitionerBookingPolicy",
    entityId: practitionerId,
    payload: { practitionerId, from: from ? policyAuditValues(from) : null, to: policyAuditValues(values) },
  });
  return { kind: "changed", updatedAt };
}

// ── Lectura (Configuración y «Mi agenda») ──────────────────────────────────────────────────────────────────────────

type ConfigRow = {
  rules: Array<{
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
  }> | null;
  policies: Array<{
    practitionerId: string;
    cancelMinMinutes: number | null;
    rescheduleMinMinutes: number | null;
    depositMode: string | null;
    depositKind: string | null;
    depositFixedCents: number | null;
    depositPercentBps: number | null;
    updatedAt: string;
  }> | null;
  /** CF6b PSM-POL (C-PSM15): las vigentes de `PlanPolicyRule` (M38), con el mismo filtro de alcance que `rules`. */
  planRules: Array<Omit<RawPlanPolicyRuleRow, "effectiveFrom" | "effectiveTo"> & { effectiveFrom: string; effectiveTo: null }> | null;
};

/** `timestamp(3)` sin zona sale de `to_json` como «2026-11-14T10:00:00.123»: es UTC (la conexión va en UTC). */
function isoOfDbTimestamp(s: string): string {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`).toISOString();
}

/**
 * Las multas VIGENTES (consultorio + profesionales) y los overrides de plazos y seña, en UNA sentencia (E15:
 * Configuración suma +1 declarada). Con `practitionerId` trae la del consultorio + solo lo de ese profesional («Mi
 * agenda»: un profesional no ve la configuración de los demás). Sin herencia resuelta: la UI muestra «Usar la del
 * consultorio» y el valor heredado con lo que ya carga (plazos del Tenant, `BookingPaymentPolicy`) y `clinicFeeRule`.
 * El gate es del caller (`tenant.sensitive` para todo el equipo; el propio profesional para lo suyo).
 *
 * CF6b PSM-POL (C-PSM15, literal: «la regla del plan entra en Configuración como tercer `json_agg` de
 * `loadBookingPolicyConfigInTx`»): las versiones VIGENTES de `PlanPolicyRule` (M38) viajan en la MISMA sentencia, con el
 * mismo filtro de alcance (`practitionerId` → la del consultorio + la suya). +0 sentencias: `pf2-config-budget` (Titular 45
 * / ADMIN 22 / Profesional 8) no se mueve. Sin herencia resuelta (`effectivePlanPolicyRule` de K1 la resuelve en bloque).
 */
export async function loadBookingPolicyConfigInTx(
  tx: Tx,
  tenantId: string,
  opts: { practitionerId?: string } = {},
): Promise<BookingPolicyConfigView> {
  const only = opts.practitionerId ?? null;
  const [row] = await tx.$queryRaw<ConfigRow[]>`
    SELECT
      (SELECT json_agg(json_build_object(
                'id', r."id", 'practitionerId', r."practitionerId", 'active', r."active", 'amountKind', r."amountKind",
                'fixedCents', r."fixedCents", 'percentBps', r."percentBps", 'onNoShow', r."onNoShow",
                'onLateCancel', r."onLateCancel", 'chargeViaMp', r."chargeViaMp", 'effectiveFrom', r."effectiveFrom")
              ORDER BY r."practitionerId" NULLS FIRST)
         FROM "AbsenceFeeRule" r
        WHERE r."tenantId" = ${tenantId} AND r."effectiveTo" IS NULL
          AND (r."practitionerId" IS NULL OR ${only}::text IS NULL OR r."practitionerId" = ${only}::text)) AS "rules",
      (SELECT json_agg(json_build_object(
                'practitionerId', p."practitionerId", 'cancelMinMinutes', p."cancelMinMinutes",
                'rescheduleMinMinutes', p."rescheduleMinMinutes", 'depositMode', p."depositMode",
                'depositKind', p."depositKind", 'depositFixedCents', p."depositFixedCents",
                'depositPercentBps', p."depositPercentBps", 'updatedAt', p."updatedAt")
              ORDER BY p."practitionerId")
         FROM "PractitionerBookingPolicy" p
        WHERE p."tenantId" = ${tenantId} AND (${only}::text IS NULL OR p."practitionerId" = ${only}::text)) AS "policies",
      (SELECT json_agg(json_build_object(
                'id', q."id", 'practitionerId', q."practitionerId", 'depositKind', q."depositKind",
                'depositFixedCents', q."depositFixedCents", 'depositPercentBps', q."depositPercentBps",
                'feeKind', q."feeKind", 'feeFixedCents', q."feeFixedCents", 'feePercentBps', q."feePercentBps",
                'feeOnNoShow', q."feeOnNoShow", 'feeOnLateCancel', q."feeOnLateCancel", 'chargeViaMp', q."chargeViaMp",
                'effectiveFrom', q."effectiveFrom", 'effectiveTo', q."effectiveTo")
              ORDER BY q."practitionerId" NULLS FIRST)
         FROM "PlanPolicyRule" q
        WHERE q."tenantId" = ${tenantId} AND q."effectiveTo" IS NULL
          AND (q."practitionerId" IS NULL OR ${only}::text IS NULL OR q."practitionerId" = ${only}::text)) AS "planRules"`;

  let clinicFeeRule: AbsenceFeeRuleView | null = null;
  const practitionerFeeRules: Record<string, AbsenceFeeRuleView> = {};
  for (const r of row?.rules ?? []) {
    const view: AbsenceFeeRuleView = {
      id: r.id,
      practitionerId: r.practitionerId,
      effectiveFrom: isoOfDbTimestamp(r.effectiveFrom),
      ...absenceFeeRuleValuesOf(r),
    };
    if (r.practitionerId === null) clinicFeeRule = view;
    else practitionerFeeRules[r.practitionerId] = view;
  }
  const practitionerPolicies: Record<string, PractitionerBookingPolicyView> = {};
  for (const p of row?.policies ?? []) {
    practitionerPolicies[p.practitionerId] = {
      practitionerId: p.practitionerId,
      updatedAt: isoOfDbTimestamp(p.updatedAt),
      ...policyValuesOf(p),
    };
  }
  // CF6b PSM-POL (C-PSM15): la regla del plan vigente, angostada por la pieza pura de K1 (tira con el id ante un valor
  // fuera de los CHECK de M38). `effectiveFrom` llega como `timestamp(3)` sin zona: se normaliza a UTC como las otras.
  let clinicPlanRule: PlanPolicyRuleView | null = null;
  const practitionerPlanRules: Record<string, PlanPolicyRuleView> = {};
  for (const q of row?.planRules ?? []) {
    const view = planPolicyRuleViewOf(
      planPolicyRuleFromRow({ ...q, effectiveFrom: isoOfDbTimestamp(q.effectiveFrom), effectiveTo: null }),
    );
    if (q.practitionerId === null) clinicPlanRule = view;
    else practitionerPlanRules[q.practitionerId] = view;
  }
  return { clinicFeeRule, practitionerFeeRules, practitionerPolicies, clinicPlanRule, practitionerPlanRules };
}
