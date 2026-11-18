/**
 * [CF6-PSM-POL] CF6b W1 · PSM-POL (M38, ADR-052; `wip-20/cf6-design-psm.md` §B.3 C-PSM1 / C-PSM15, P0-14, §B.6).
 *
 * Las actions REALES (`setPlanPolicyRule`, `inheritPlanPolicyRule`, `getPlanPolicyForPlan`) y los lectores
 * (`loadBookingPolicyConfigInTx`, `loadPlanPolicyForPlanInTx`) contra Postgres, con la cookie mockeada (`asUser`). Corre igual
 * en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 *
 *   [CF6-PSM-POL1] cerrar y abrir con CAS: cambiar = cerrar la vigente + abrir contiguo; lo mismo = sin write; CAS viejo o
 *                  null con una vigente → conflicto; apagar = versión NONE/NONE; consultorio NONE sin vigente = no-op;
 *                  gate (consultorio = `tenant.sensitive`; profesional = él o `tenant.sensitive`); otro consultorio →
 *                  «no encontrado». Nada se borra (append-only).
 *   [CF6-PSM-POL2] dos guardados en paralelo del mismo alcance (los dos «no había vigente», esperando el MISMO lock
 *                  `kinesoft:planpol:<tenant>:clinic`) → uno guarda y el otro da conflicto; una vigente, un audit. Un
 *                  alcance distinto no espera ese lock.
 *   [CF6-PSM-POL3] `inherit` («Usar la del consultorio»): cierra la propia sin abrir otra; id viejo → conflicto; la del
 *                  consultorio intacta; desde ahí rige la del consultorio EN BLOQUE (lectura del alta).
 *   [CF6-PSM-POL4] audit sin PHI (claves exactas: ids, centavos, bps, tipos, booleanos) + red de la base: el 23514 del
 *                  trigger y el parcial único son conflicto; un CHECK de forma no.
 *   [CF6-PSM-POL5] Configuración +0: la regla del plan viaja en la MISMA sentencia de `loadBookingPolicyConfigInTx`
 *                  (filtro por profesional, nada de otro consultorio); la lectura del alta (P0-14) es UNA sentencia, con
 *                  la herencia en bloque, la foto (`snapshotId`) y el resumen; gate de lectura.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getPlanPolicyForPlan, inheritPlanPolicyRule, setPlanPolicyRule } from "@/lib/plan-policy";
import {
  isPlanPolicyRuleConflict,
  loadPlanPolicyForPlanInTx,
  planPolicyErrorOf,
} from "@/lib/plan-policy-internal";
import { loadBookingPolicyConfigInTx } from "@/lib/absence-fee-rules-internal";
import { PLAN_POLICY_AUDIT, PLAN_POLICY_COPY as COPY, planPolicyLockKey } from "@/lib/plan-policy-types";
import { formatARS } from "@/lib/format";
import { runWithRls, type DbClient } from "@/lib/rls";
import { asUser } from "@/tests/helpers/actor";
import { countAdvisoryWaiters } from "@/tests/helpers/advisory-wait";
import {
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

/** Seña 20 % del total + multa 100 % del precio de la sesión por las dos causas, con link de MP. */
const RULE = {
  depositKind: "PERCENT" as const,
  depositFixedCents: null,
  depositPercentBps: 2_000,
  feeKind: "PERCENT" as const,
  feeFixedCents: null,
  feePercentBps: 10_000,
  feeOnNoShow: true,
  feeOnLateCancel: true,
  chargeViaMp: true,
};
const OFF = {
  depositKind: "NONE" as const,
  depositFixedCents: null,
  depositPercentBps: null,
  feeKind: "NONE" as const,
  feeFixedCents: null,
  feePercentBps: null,
  feeOnNoShow: false,
  feeOnLateCancel: false,
  chargeViaMp: false,
};
const VALUE_KEYS = Object.keys(RULE);
const SET_KEYS = ["ruleId", "closedRuleId", "practitionerId", ...VALUE_KEYS];

/** Cuenta las sentencias crudas (`$query*` / `$execute*`) que corre `fn` sobre el tx (molde de `[AUS-CFG11]`). */
function counting(tx: DbClient, onCall: () => void): DbClient {
  return new Proxy(tx, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof prop === "string" && (prop.startsWith("$query") || prop.startsWith("$execute"))) {
        return (...args: unknown[]) => {
          onCall();
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return v;
    },
  });
}

async function waitUntil(cond: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timeout esperando: ${what}`);
}

describe.skipIf(!RUN)("[CF6-PSM-POL] regla del plan (seña y multa): versionado, gate, audit y lecturas", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  let t0: Date;

  async function freshTenant() {
    const t = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    tenants.push(t);
    return t;
  }
  const rules = (tenantId: string, practitionerId?: string | null) =>
    db.planPolicyRule.findMany({
      where: { tenantId, ...(practitionerId !== undefined ? { practitionerId } : {}) },
      orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }],
    });
  const audits = (tenantId: string) =>
    db.auditEvent.findMany({
      where: { tenantId, createdAt: { gte: t0 }, action: { in: Object.values(PLAN_POLICY_AUDIT) } },
      orderBy: { createdAt: "asc" },
    });

  beforeAll(async () => {
    db = ownerClient();
  });
  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => {
    t0 = new Date(Date.now() - 1);
  });

  it("[CF6-PSM-POL1] cerrar y abrir con CAS; apagar = NONE; gate y aislamiento", async () => {
    const A = await freshTenant();
    const B = await freshTenant();
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    const secretaria = (await addStaff(db, A, "ASSISTANT", { grantSettings: true })).userId;
    const facturacion = (await addStaff(db, A, "BILLING", { grantSettings: true, grantBilling: true })).userId;

    // Gate: Secretaria y Facturación (aun con «Configuración») y otro profesional → rechazo, nada escrito ni auditado.
    for (const who of [secretaria, facturacion, p2.userId]) {
      asUser(who);
      expect(await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE }), who).toEqual({
        ok: false,
        error: COPY.forbiddenClinic,
      });
      expect(await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE }), who).toEqual({
        ok: false,
        error: COPY.forbiddenPractitioner,
      });
    }
    expect(await rules(A.tenantId)).toEqual([]);
    expect(await audits(A.tenantId)).toEqual([]);

    // Consultorio NONE/NONE sin vigente = no-op (sin fila ya es «sin seña ni multa del plan»).
    asUser(A.userId);
    expect(await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...OFF })).toEqual({ ok: true, data: { id: null } });
    expect(await rules(A.tenantId)).toEqual([]);

    // zod (espejo de los CHECK de M38): multa prendida sin causa; FIXED sin monto; % fuera de rango → sin escribir.
    const bad = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE, feeOnNoShow: false, feeOnLateCancel: false });
    expect(bad.ok).toBe(false);
    expect((await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE, depositKind: "FIXED", depositPercentBps: null })).ok).toBe(false);
    expect((await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE, feePercentBps: 10_001 })).ok).toBe(false);
    expect(await rules(A.tenantId)).toEqual([]);

    // Primera versión, «sin cambios» y cambio contiguo.
    const first = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const firstId = first.data.id!;
    expect(await setPlanPolicyRule({ practitionerId: null, expectedOpenId: firstId, ...RULE })).toEqual({ ok: true, data: { id: firstId } });
    expect(await rules(A.tenantId)).toHaveLength(1);

    const fixedFee = { ...RULE, feeKind: "FIXED" as const, feePercentBps: null, feeFixedCents: 500_000, feeOnLateCancel: false };
    const second = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: firstId, ...fixedFee });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    let rows = await rules(A.tenantId, null);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: firstId, closedByUserId: A.userId, feeKind: "PERCENT", feePercentBps: 10_000 });
    expect(rows[0].effectiveTo!.getTime()).toBe(rows[1].effectiveFrom.getTime());
    expect(rows[1]).toMatchObject({ id: second.data.id, effectiveTo: null, feeKind: "FIXED", feeFixedCents: 500_000, createdByUserId: A.userId });

    // CAS: id viejo, o null con una vigente → conflicto, nada escrito ni auditado.
    const auditsBefore = (await audits(A.tenantId)).length;
    expect(await setPlanPolicyRule({ practitionerId: null, expectedOpenId: firstId, ...RULE })).toEqual({ ok: false, error: COPY.conflict });
    expect(await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE })).toEqual({ ok: false, error: COPY.conflict });
    expect(await rules(A.tenantId, null)).toEqual(rows);
    expect(await audits(A.tenantId)).toHaveLength(auditsBefore);

    // Apagar = una versión NONE/NONE (no se borra la anterior).
    const off = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: second.data.id, ...OFF });
    expect(off.ok).toBe(true);
    rows = await rules(A.tenantId, null);
    expect(rows.map((r) => [r.depositKind, r.feeKind, r.effectiveTo === null])).toEqual([
      ["PERCENT", "PERCENT", false],
      ["PERCENT", "FIXED", false],
      ["NONE", "NONE", true],
    ]);

    // El propio profesional, la suya (desde «Mi agenda»); el Titular, la de cualquiera. Un profesional NONE/NONE sin
    // vigente SÍ se escribe: «sin seña ni multa en mis planes» (manda en bloque sobre la del consultorio).
    asUser(p2.userId);
    const own = await setPlanPolicyRule({ practitionerId: p2.practitionerId, expectedOpenId: null, ...OFF });
    expect(own.ok).toBe(true);
    asUser(A.userId);
    expect((await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE })).ok).toBe(true);
    expect((await rules(A.tenantId, p2.practitionerId)).map((r) => [r.depositKind, r.feeKind, r.createdByUserId])).toEqual([
      ["NONE", "NONE", p2.userId],
    ]);
    // Un Admin con «Configuración» (`tenant.sensitive`) edita la de cualquier profesional.
    const admin = await addPractitioner(db, A, "ADMIN");
    asUser(admin.userId);
    expect((await setPlanPolicyRule({ practitionerId: p2.practitionerId, expectedOpenId: own.ok ? own.data.id : null, ...RULE })).ok).toBe(true);

    // Aislamiento: el profesional de otro consultorio → «no encontrado», nada tocado en ninguno de los dos.
    asUser(A.userId);
    const countA = (await rules(A.tenantId)).length;
    expect(await setPlanPolicyRule({ practitionerId: B.practitionerId, expectedOpenId: null, ...RULE })).toEqual({
      ok: false,
      error: COPY.notFound,
    });
    expect(await rules(B.tenantId)).toEqual([]);
    expect(await rules(A.tenantId)).toHaveLength(countA);
  });

  it("[CF6-PSM-POL2] dos guardados en paralelo del mismo alcance → uno guarda y el otro conflicto", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const key = planPolicyLockKey(A.tenantId, null);

    // Con el lock del consultorio tomado, los dos guardados quedan ESPERANDO esa clave (no un lock cualquiera de la base).
    let results: Awaited<ReturnType<typeof setPlanPolicyRule>>[] = [];
    await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        const pending = Promise.all([
          setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE, depositPercentBps: 1_000 }),
          setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE, depositPercentBps: 3_000 }),
        ]);
        await waitUntil(async () => (await countAdvisoryWaiters(db, key)) === 2, "dos guardados esperando el lock del consultorio");
        // Mientras tanto, el alcance de un profesional no espera ese lock.
        const other = await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE });
        expect(other.ok).toBe(true);
        expect(await countAdvisoryWaiters(db, planPolicyLockKey(A.tenantId, p1.practitionerId))).toBe(0);
        // Se suelta el lock al terminar el callback; `pending` se resuelve después.
        void pending.then((r) => (results = r));
      },
      { timeout: 20_000 },
    );
    await waitUntil(async () => results.length === 2, "los dos guardados terminan");

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: COPY.conflict }]);
    const clinic = await rules(A.tenantId, null);
    expect(clinic).toHaveLength(1);
    expect(clinic[0].effectiveTo).toBeNull();
    expect((await audits(A.tenantId)).filter((e) => e.action === PLAN_POLICY_AUDIT.set && e.entityId === clinic[0].id)).toHaveLength(1);
    expect((await audits(A.tenantId)).filter((e) => e.action === PLAN_POLICY_AUDIT.set)).toHaveLength(2); // + la del profesional
  });

  it("[CF6-PSM-POL3] inherit: cierra la propia sin abrir otra; rige la del consultorio en bloque", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const clinic = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    expect(clinic.ok).toBe(true);
    asUser(p1.userId);
    // La propia: solo multa fija, sin seña (manda en bloque: nada de la seña del consultorio).
    const ownValues = { ...OFF, feeKind: "FIXED" as const, feeFixedCents: 300_000, feeOnNoShow: true };
    const own = await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...ownValues });
    expect(own.ok).toBe(true);
    if (!own.ok || !clinic.ok) return;
    const own2 = await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: own.data.id, ...ownValues, feeFixedCents: 350_000 });
    expect(own2.ok).toBe(true);
    if (!own2.ok) return;

    const before = await getPlanPolicyForPlan({ practitionerId: p1.practitionerId });
    expect(before).toMatchObject({ ok: true, data: { scope: "practitioner", snapshotId: own2.data.id, hasDeposit: false, hasFee: true, feeFixedCents: 350_000 } });

    // Id viejo → conflicto: no se cierra a ciegas la vigente.
    expect(await inheritPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: own.data.id! })).toEqual({
      ok: false,
      error: COPY.conflict,
    });
    expect((await rules(A.tenantId, p1.practitionerId)).filter((r) => r.effectiveTo === null)).toHaveLength(1);

    expect(await inheritPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: own2.data.id! })).toEqual({ ok: true, data: null });
    const mine = await rules(A.tenantId, p1.practitionerId);
    expect(mine).toHaveLength(2);
    expect(mine.every((r) => r.effectiveTo !== null)).toBe(true);
    expect(mine[1].closedByUserId).toBe(p1.userId);
    // Ya no hay vigente propia: un segundo «heredar» con el mismo id es conflicto.
    expect(await inheritPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: own2.data.id! })).toEqual({
      ok: false,
      error: COPY.conflict,
    });
    // La del consultorio, intacta, y ahora rige EN BLOQUE para sus planes nuevos (seña y multa del consultorio).
    expect(await rules(A.tenantId, null)).toEqual([expect.objectContaining({ id: clinic.data.id, effectiveTo: null })]);
    const after = await getPlanPolicyForPlan({ practitionerId: p1.practitionerId });
    expect(after).toMatchObject({ ok: true, data: { scope: "clinic", snapshotId: clinic.data.id, hasDeposit: true, hasFee: true } });

    // Un profesional sin «Configuración» no hereda la de otro.
    const p2 = await addPractitioner(db, A);
    asUser(p2.userId);
    const p2Rule = await setPlanPolicyRule({ practitionerId: p2.practitionerId, expectedOpenId: null, ...RULE });
    if (!p2Rule.ok) throw new Error("setup");
    asUser(p1.userId);
    expect(await inheritPlanPolicyRule({ practitionerId: p2.practitionerId, expectedOpenId: p2Rule.data.id! })).toEqual({
      ok: false,
      error: COPY.forbiddenPractitioner,
    });
  });

  it("[CF6-PSM-POL4] audit sin PHI; red de la base (trigger y parcial = conflicto, CHECK no)", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const first = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    if (!first.ok) throw new Error("setup");
    const second = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: first.data.id, ...RULE, chargeViaMp: false });
    if (!second.ok) throw new Error("setup");
    asUser(p1.userId);
    const own = await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE, depositKind: "FIXED", depositPercentBps: null, depositFixedCents: 2_000_000 });
    if (!own.ok) throw new Error("setup");
    expect((await inheritPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: own.data.id! })).ok).toBe(true);

    const evs = await audits(A.tenantId);
    expect(evs.map((e) => [e.action, e.entity, e.entityId, e.actorId])).toEqual([
      [PLAN_POLICY_AUDIT.set, "PlanPolicyRule", first.data.id, A.userId],
      [PLAN_POLICY_AUDIT.set, "PlanPolicyRule", second.data.id, A.userId],
      [PLAN_POLICY_AUDIT.set, "PlanPolicyRule", own.data.id, p1.userId],
      [PLAN_POLICY_AUDIT.inherit, "PlanPolicyRule", own.data.id, p1.userId],
    ]);
    for (const e of evs.slice(0, 3)) expect(Object.keys(e.payload as object).sort()).toEqual([...SET_KEYS].sort());
    expect(evs[1].payload).toMatchObject({ ruleId: second.data.id, closedRuleId: first.data.id, practitionerId: null, chargeViaMp: false, depositPercentBps: 2_000 });
    expect(evs[2].payload).toMatchObject({ closedRuleId: null, practitionerId: p1.practitionerId, depositKind: "FIXED", depositFixedCents: 2_000_000 });
    expect(evs[3].payload).toEqual({ ruleId: own.data.id, practitionerId: p1.practitionerId });
    // Solo ids, centavos, bps, tipos y booleanos: ningún valor es texto libre (el fullName de la factory es «Test <sufijo>»).
    const allowedStrings = new Set([first.data.id, second.data.id, own.data.id, p1.practitionerId, "NONE", "FIXED", "PERCENT"]);
    for (const e of evs) {
      for (const v of Object.values(e.payload as Record<string, unknown>)) {
        expect(v === null || typeof v === "number" || typeof v === "boolean" || allowedStrings.has(v as string), String(v)).toBe(true);
      }
    }
    expect(JSON.stringify(evs.map((e) => e.payload))).not.toMatch(/Test |Kine |@test\.local/);

    // Red de la base (para un escritor que no tome el lock):
    // (a) re-cerrar una versión ya cerrada → 23514 de `plan_policy_rule_guard` = conflicto.
    const guardErr = await db.planPolicyRule
      .updateMany({ where: { id: first.data.id! }, data: { effectiveTo: new Date() } })
      .then(() => null, (e: unknown) => e);
    expect(guardErr).not.toBeNull();
    expect(isPlanPolicyRuleConflict(guardErr)).toBe(true);
    expect(planPolicyErrorOf(guardErr)?.code).toBe("conflict");
    // (b) una segunda vigente del consultorio → parcial único `PlanPolicyRule_clinic_open_key` = conflicto.
    const dupErr = await db.planPolicyRule
      .create({ data: { tenantId: A.tenantId, practitionerId: null, ...RULE, effectiveFrom: new Date() } })
      .then(() => null, (e: unknown) => e);
    expect(dupErr).not.toBeNull();
    expect(isPlanPolicyRuleConflict(dupErr)).toBe(true);
    // (c) un CHECK de forma (monto fijo de $0,01) también es 23514 pero NO es una carrera: K1 lo mapea a «invalid».
    const checkErr = await db.planPolicyRule
      .create({ data: { tenantId: A.tenantId, practitionerId: p1.practitionerId, ...RULE, depositKind: "FIXED", depositPercentBps: null, depositFixedCents: 1, effectiveFrom: new Date() } })
      .then(() => null, (e: unknown) => e);
    expect(checkErr).not.toBeNull();
    expect(isPlanPolicyRuleConflict(checkErr)).toBe(false);
    expect(planPolicyErrorOf(checkErr)?.code).toBe("invalid");
    // (d) DELETE: el trigger lo rechaza y la versión sigue ahí (nunca se borra).
    const delErr = await db.planPolicyRule.deleteMany({ where: { id: first.data.id! } }).then(() => null, (e: unknown) => e);
    expect(delErr).not.toBeNull();
    expect(await db.planPolicyRule.count({ where: { id: first.data.id! } })).toBe(1);
  });

  it("[CF6-PSM-POL5] Configuración +0 (tercer json_agg) y la lectura del alta en una sentencia", async () => {
    const A = await freshTenant();
    const B = await freshTenant();
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    const secretaria = (await addStaff(db, A, "ASSISTANT", { grantSettings: true })).userId;
    asUser(B.userId);
    expect((await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE })).ok).toBe(true);
    asUser(A.userId);
    const c1 = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    if (!c1.ok) throw new Error("setup");
    const c2 = await setPlanPolicyRule({ practitionerId: null, expectedOpenId: c1.data.id, ...RULE, depositPercentBps: 1_250 });
    const fixed = { ...OFF, feeKind: "FIXED" as const, feeFixedCents: 500_000, feeOnNoShow: true, chargeViaMp: true };
    const r1 = await setPlanPolicyRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...fixed });
    if (!c2.ok || !r1.ok) throw new Error("setup");

    // (a) Configuración: UNA sentencia trae multas, overrides y la regla del plan (C-PSM15 +0).
    let calls = 0;
    const view = await runWithRls(A.tenantId, (tx) => loadBookingPolicyConfigInTx(counting(tx, () => (calls += 1)), A.tenantId));
    expect(calls).toBe(1);
    expect(view.clinicPlanRule).toMatchObject({ id: c2.data.id, practitionerId: null, depositKind: "PERCENT", depositPercentBps: 1_250 });
    const dbClinic = await db.planPolicyRule.findUniqueOrThrow({ where: { id: c2.data.id! } });
    expect(view.clinicPlanRule!.effectiveFrom).toBe(dbClinic.effectiveFrom.toISOString());
    expect(Object.keys(view.practitionerPlanRules)).toEqual([p1.practitionerId]);
    expect(view.practitionerPlanRules[p1.practitionerId]).toEqual({
      id: r1.data.id,
      practitionerId: p1.practitionerId,
      effectiveFrom: (await db.planPolicyRule.findUniqueOrThrow({ where: { id: r1.data.id! } })).effectiveFrom.toISOString(),
      ...fixed,
    });
    // Con «Mi agenda» sola: la del consultorio + la suya; nunca la de otro profesional ni de otro consultorio.
    const mine = await runWithRls(A.tenantId, (tx) => loadBookingPolicyConfigInTx(tx, A.tenantId, { practitionerId: p2.practitionerId }));
    expect(mine.clinicPlanRule?.id).toBe(c2.data.id);
    expect(mine.practitionerPlanRules).toEqual({});
    const foreign = await runWithRls(A.tenantId, (tx) => loadBookingPolicyConfigInTx(tx, A.tenantId, { practitionerId: B.practitionerId }));
    expect(foreign.practitionerPlanRules).toEqual({});
    expect(foreign.clinicPlanRule?.id).toBe(c2.data.id);

    // (b) Lectura del alta (P0-14): UNA sentencia; herencia en bloque; foto y resumen.
    calls = 0;
    const forP1 = await runWithRls(A.tenantId, (tx) => loadPlanPolicyForPlanInTx(counting(tx, () => (calls += 1)), A.tenantId, p1.practitionerId));
    expect(calls).toBe(1);
    expect(forP1).toEqual({
      rule: view.practitionerPlanRules[p1.practitionerId],
      scope: "practitioner",
      snapshotId: r1.data.id,
      hasDeposit: false,
      hasFee: true,
      feeFixedCents: 500_000,
      lines: [`Si el paciente falta, se cobra un cargo de ${formatARS(500_000)}, que se suma a lo que debe del plan.`],
    });
    asUser(p2.userId);
    const forP2 = await getPlanPolicyForPlan({ practitionerId: p2.practitionerId });
    expect(forP2).toEqual({
      ok: true,
      data: {
        rule: view.clinicPlanRule,
        scope: "clinic",
        snapshotId: c2.data.id,
        hasDeposit: true,
        hasFee: true,
        feeFixedCents: null,
        lines: [
          "Seña del plan: el 12,5 % del total.",
          "Si el paciente falta o cancela tarde, se cobra un cargo del 100 % del precio de la sesión, que se suma a lo que debe del plan.",
        ],
      },
    });
    // Sin responsable: la del consultorio.
    expect(await getPlanPolicyForPlan({ practitionerId: null })).toMatchObject({ ok: true, data: { scope: "clinic", snapshotId: c2.data.id } });
    // Una versión propia NONE/NONE manda en bloque: sin foto (C-PSM2) y el resumen dice que no hay nada.
    asUser(A.userId);
    expect((await setPlanPolicyRule({ practitionerId: p2.practitionerId, expectedOpenId: null, ...OFF })).ok).toBe(true);
    expect(await getPlanPolicyForPlan({ practitionerId: p2.practitionerId })).toMatchObject({
      ok: true,
      data: { scope: "practitioner", snapshotId: null, hasDeposit: false, hasFee: false, lines: ["Sin seña ni cargo por ausencia."] },
    });
    // Un profesional de otro consultorio → «no encontrado» (nunca resuelve con un id ajeno). Un consultorio sin regla → null.
    expect(await getPlanPolicyForPlan({ practitionerId: B.practitionerId })).toEqual({ ok: false, error: COPY.notFound });
    const C = await freshTenant();
    asUser(C.userId);
    expect(await getPlanPolicyForPlan({ practitionerId: C.practitionerId })).toMatchObject({
      ok: true,
      data: { rule: null, scope: null, snapshotId: null, lines: ["Sin seña ni cargo por ausencia."] },
    });
    // Gate de lectura: la Secretaria no arma planes ni maneja lo delicado.
    asUser(secretaria);
    const denied = await getPlanPolicyForPlan({ practitionerId: null });
    expect(denied.ok).toBe(false);
  });
});
