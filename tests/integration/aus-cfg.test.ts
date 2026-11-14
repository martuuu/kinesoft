/**
 * [AUS-CFG] BC3 W1 · configuración de la regla por profesional (C-AUS1, decisiones 15 y 33; D-AUS-13/14/15/22; M33).
 *
 * Las actions REALES (`setAbsenceFeeRule`, `inheritAbsenceFeeRule`, `setPractitionerBookingPolicy`) y el lector
 * `loadBookingPolicyConfigInTx` contra Postgres, con la cookie mockeada (`asUser`); corre igual en `test:integration`
 * (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 *
 *   [AUS-CFG1]  gate de la multa: la del consultorio solo `tenant.sensitive`; la de un profesional, él mismo o
 *               `tenant.sensitive`. Secretaria y Facturación (aun con «Configuración») y otro profesional: rechazo, nada
 *               escrito ni auditado.
 *   [AUS-CFG2]  cambiar = cerrar la vigente + abrir otra desde el mismo instante (historial contiguo, `closedByUserId`);
 *               lo mismo = sin write ni audit; audit `absence_fee_rule.set` sin PHI (solo ids, centavos, bps, booleanos).
 *   [AUS-CFG3]  CAS: `expectedOpenId` viejo o null con una vigente → conflicto, nada escrito.
 *   [AUS-CFG4]  apagar: sin fila del consultorio + apagada = no-op (D-AUS-22); con fila → versión `active=false`; para
 *               un profesional, apagada sin vigente SÍ se escribe. Prendida sin «ausente» ni «tardía» → zod.
 *   [AUS-CFG5]  «Usar la del consultorio»: cierra la del profesional sin abrir otra (audit `.inherit`); id viejo →
 *               conflicto; la del consultorio queda intacta.
 *   [AUS-CFG6]  aislamiento: profesional o regla de otro consultorio → «no encontrado», nada tocado.
 *   [AUS-CFG7]  carrera: dos primeros guardados del mismo alcance en paralelo → gana uno, el otro conflicto; una vigente
 *               y un audit. Alcances distintos no se bloquean.
 *   [AUS-CFG8]  red de la base: el 23514 del trigger de solo cierre es conflicto; un 23514 de un CHECK de forma no.
 *   [AUS-CFG9]  plazos y seña: crea la fila, audit {from,to}; lo mismo = no-op; «Usar la del consultorio» en todo deja la
 *               fila en NULL; CAS por `updatedAt`; bordes 0 / 20160 pasan la base; seña inválida → zod sin escribir.
 *   [AUS-CFG10] gate de plazos y seña: el propio profesional o `tenant.sensitive`; Secretaria, Facturación y otro
 *               profesional no; un profesional de otro consultorio → «no encontrado».
 *   [AUS-CFG11] el lector: UNA sentencia (E15), vigentes del consultorio y de profesionales + overrides; con
 *               `practitionerId` solo lo suyo + el consultorio; nada de otro consultorio.
 *   [AUS-CFG12] carrera del primer guardado de plazos y seña: gana uno, el otro conflicto.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { inheritAbsenceFeeRule, setAbsenceFeeRule } from "@/lib/absence-fee-rules";
import { setPractitionerBookingPolicy } from "@/lib/practitioner-booking-policy";
import {
  absenceFeeRuleLockKey,
  isAbsenceFeeRuleConflict,
  loadBookingPolicyConfigInTx,
} from "@/lib/absence-fee-rules-internal";
import { BOOKING_POLICY_CONFIG_AUDIT, BOOKING_POLICY_CONFIG_COPY as COPY } from "@/lib/practitioner-booking-policy-types";
import { runWithRls } from "@/lib/rls";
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

const RULE = {
  active: true,
  amountKind: "FIXED" as const,
  fixedCents: 500_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: true,
  chargeViaMp: true,
};

const POLICY_KEYS = ["practitionerId", "from", "to"];
const RULE_SET_KEYS = ["practitionerId", "effectiveFrom", "closedRuleId", "from", "to"];
const RULE_VALUE_KEYS = ["active", "amountKind", "fixedCents", "percentBps", "onNoShow", "onLateCancel", "chargeViaMp"];

describe.skipIf(!RUN)("[AUS-CFG] multa y política por profesional: actions de configuración", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  let t0: Date;

  async function freshTenant() {
    const t = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    tenants.push(t);
    return t;
  }
  const rules = (tenantId: string, practitionerId?: string | null) =>
    db.absenceFeeRule.findMany({
      where: { tenantId, ...(practitionerId !== undefined ? { practitionerId } : {}) },
      orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }],
    });
  const audits = (tenantId: string) =>
    db.auditEvent.findMany({
      where: {
        tenantId,
        createdAt: { gte: t0 },
        action: { in: Object.values(BOOKING_POLICY_CONFIG_AUDIT) },
      },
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

  it("[AUS-CFG1] gate de la multa: consultorio = tenant.sensitive; profesional = él mismo o tenant.sensitive", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    const secretaria = (await addStaff(db, A, "ASSISTANT", { grantSettings: true })).userId;
    const facturacion = (await addStaff(db, A, "BILLING", { grantSettings: true, grantBilling: true })).userId;

    for (const who of [secretaria, facturacion, p2.userId]) {
      asUser(who);
      const clinic = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
      expect(clinic, who).toEqual({ ok: false, error: COPY.forbiddenClinic });
      const other = await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE });
      expect(other, who).toEqual({ ok: false, error: COPY.forbiddenPractitioner });
    }
    expect(await rules(A.tenantId)).toEqual([]);
    expect(await audits(A.tenantId)).toEqual([]);

    // El propio profesional, la suya (desde «Mi agenda»).
    asUser(p2.userId);
    const own = await setAbsenceFeeRule({ practitionerId: p2.practitionerId, expectedOpenId: null, ...RULE, fixedCents: 300_000 });
    expect(own.ok).toBe(true);
    // El Titular: la del consultorio y la de cualquier profesional.
    asUser(A.userId);
    expect((await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE })).ok).toBe(true);
    expect((await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE })).ok).toBe(true);

    const rows = await rules(A.tenantId);
    expect(rows.map((r) => [r.practitionerId, r.effectiveTo])).toEqual(
      expect.arrayContaining([
        [p2.practitionerId, null],
        [null, null],
        [p1.practitionerId, null],
      ]),
    );
    expect(rows).toHaveLength(3);
    const p2Row = rows.find((r) => r.practitionerId === p2.practitionerId)!;
    expect(p2Row).toMatchObject({ createdByUserId: p2.userId, fixedCents: 300_000, amountKind: "FIXED", active: true });
  });

  it("[AUS-CFG2] cambiar = cerrar + abrir contiguo; lo mismo = no-op; audit sin PHI", async () => {
    const A = await freshTenant();
    asUser(A.userId);
    const first = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const firstId = first.data.id!;

    const same = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: firstId, ...RULE });
    expect(same).toEqual({ ok: true, data: { id: firstId } });
    expect(await rules(A.tenantId)).toHaveLength(1);

    const pct = { ...RULE, amountKind: "PERCENT" as const, fixedCents: null, percentBps: 5_000, chargeViaMp: false };
    const second = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: firstId, ...pct });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const rows = await rules(A.tenantId);
    expect(rows).toHaveLength(2);
    const [old, cur] = rows;
    expect(old.id).toBe(firstId);
    expect(old.effectiveTo).not.toBeNull();
    expect(old.closedByUserId).toBe(A.userId);
    expect(old.effectiveTo!.getTime()).toBe(cur.effectiveFrom.getTime());
    expect(cur).toMatchObject({ id: second.data.id, effectiveTo: null, amountKind: "PERCENT", percentBps: 5_000, fixedCents: null });
    // La versión vieja quedó tal cual (append-only).
    expect(old).toMatchObject({ amountKind: "FIXED", fixedCents: 500_000, chargeViaMp: true, active: true });

    const evs = await audits(A.tenantId);
    expect(evs.map((e) => [e.action, e.entity, e.entityId])).toEqual([
      [BOOKING_POLICY_CONFIG_AUDIT.feeRuleSet, "AbsenceFeeRule", firstId],
      [BOOKING_POLICY_CONFIG_AUDIT.feeRuleSet, "AbsenceFeeRule", second.data.id],
    ]);
    const payload = evs[1].payload as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual([...RULE_SET_KEYS].sort());
    expect(payload).toMatchObject({ practitionerId: null, closedRuleId: firstId, to: { amountKind: "PERCENT", percentBps: 5_000 } });
    expect(Object.keys(payload.to as object).sort()).toEqual([...RULE_VALUE_KEYS].sort());
    expect(Object.keys(payload.from as object).sort()).toEqual([...RULE_VALUE_KEYS].sort());
    // Sin nombres (C-AUS8): el fullName de la factory es «Test <sufijo>».
    expect(JSON.stringify(evs.map((e) => e.payload))).not.toMatch(/Test |Kine |@test\.local/);
  });

  it("[AUS-CFG3] CAS: id viejo o null con una vigente → conflicto, nada escrito", async () => {
    const A = await freshTenant();
    asUser(A.userId);
    const first = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: first.data.id, ...RULE, fixedCents: 700_000 });
    expect(second.ok).toBe(true);
    const before = await rules(A.tenantId);
    const auditsBefore = (await audits(A.tenantId)).length;

    expect(await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: first.data.id, ...RULE, fixedCents: 900_000 })).toEqual({
      ok: false,
      error: COPY.conflict,
    });
    expect(await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE, fixedCents: 900_000 })).toEqual({
      ok: false,
      error: COPY.conflict,
    });
    expect(await rules(A.tenantId)).toEqual(before);
    expect(await audits(A.tenantId)).toHaveLength(auditsBefore);
  });

  it("[AUS-CFG4] apagar: sin fila del consultorio = no-op; con fila → active=false; profesional apagado sin vigente se escribe", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const off = { ...RULE, active: false, onNoShow: false, onLateCancel: false };

    expect(await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...off })).toEqual({ ok: true, data: { id: null } });
    expect(await rules(A.tenantId)).toEqual([]);
    expect(await audits(A.tenantId)).toEqual([]);

    // Prendida sin «por ausente» ni «por tardía»: zod (espejo de AbsenceFeeRule_triggers_check), sin escribir.
    const bad = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE, onNoShow: false, onLateCancel: false });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors?.onNoShow?.[0]).toMatch(/ausencia/);
    // FIXED sin monto / PERCENT fuera de rango.
    expect((await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE, fixedCents: null })).ok).toBe(false);
    expect(
      (await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE, amountKind: "PERCENT", fixedCents: null, percentBps: 10_001 })).ok,
    ).toBe(false);
    expect(await rules(A.tenantId)).toEqual([]);

    const on = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    expect(on.ok).toBe(true);
    if (!on.ok) return;
    const offed = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: on.data.id, ...off });
    expect(offed.ok).toBe(true);
    const clinic = await rules(A.tenantId, null);
    expect(clinic.map((r) => [r.active, r.effectiveTo === null])).toEqual([
      [true, false],
      [false, true],
    ]);

    // Profesional: «sin multa para mí» aunque el consultorio tenga (ahora apagada, igual vale como override).
    const pOff = await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...off });
    expect(pOff.ok).toBe(true);
    const mine = await rules(A.tenantId, p1.practitionerId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ active: false, onNoShow: false, onLateCancel: false, effectiveTo: null });
  });

  it("[AUS-CFG5] «Usar la del consultorio» cierra la del profesional sin abrir otra", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const clinic = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    expect(clinic.ok).toBe(true);
    asUser(p1.userId);
    const own = await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE, fixedCents: 200_000 });
    expect(own.ok).toBe(true);
    if (!own.ok || !clinic.ok) return;
    const own2 = await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: own.data.id, ...RULE, fixedCents: 250_000 });
    expect(own2.ok).toBe(true);
    if (!own2.ok) return;

    // Id viejo → conflicto, no se cierra a ciegas la vigente.
    expect(await inheritAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: own.data.id! })).toEqual({
      ok: false,
      error: COPY.conflict,
    });
    expect((await rules(A.tenantId, p1.practitionerId)).filter((r) => r.effectiveTo === null)).toHaveLength(1);

    const inh = await inheritAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: own2.data.id! });
    expect(inh).toEqual({ ok: true, data: null });
    const mine = await rules(A.tenantId, p1.practitionerId);
    expect(mine).toHaveLength(2);
    expect(mine.every((r) => r.effectiveTo !== null)).toBe(true);
    expect(mine[1].closedByUserId).toBe(p1.userId);
    // Ya no hay vigente: un segundo «heredar» con el mismo id es conflicto.
    expect((await inheritAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: own2.data.id! })).ok).toBe(false);
    // La del consultorio, intacta.
    expect(await rules(A.tenantId, null)).toEqual([expect.objectContaining({ id: clinic.data.id, effectiveTo: null })]);
    const evs = await audits(A.tenantId);
    const inheritEv = evs.find((e) => e.action === BOOKING_POLICY_CONFIG_AUDIT.feeRuleInherit)!;
    expect(inheritEv).toMatchObject({ entity: "AbsenceFeeRule", entityId: own2.data.id, actorId: p1.userId });
    expect(Object.keys(inheritEv.payload as object).sort()).toEqual(["effectiveTo", "from", "practitionerId"]);
    // Un profesional sin «Configuración» no hereda la de otro.
    const p2 = await addPractitioner(db, A);
    const p2Rule = await (async () => {
      asUser(p2.userId);
      return setAbsenceFeeRule({ practitionerId: p2.practitionerId, expectedOpenId: null, ...RULE });
    })();
    expect(p2Rule.ok).toBe(true);
    if (!p2Rule.ok) return;
    asUser(p1.userId);
    expect(await inheritAbsenceFeeRule({ practitionerId: p2.practitionerId, expectedOpenId: p2Rule.data.id! })).toEqual({
      ok: false,
      error: COPY.forbiddenPractitioner,
    });
  });

  it("[AUS-CFG6] aislamiento: profesional o regla de otro consultorio → no encontrado", async () => {
    const A = await freshTenant();
    const B = await freshTenant();
    asUser(B.userId);
    const bRule = await setAbsenceFeeRule({ practitionerId: B.practitionerId, expectedOpenId: null, ...RULE });
    expect(bRule.ok).toBe(true);
    if (!bRule.ok) return;

    asUser(A.userId);
    expect(await setAbsenceFeeRule({ practitionerId: B.practitionerId, expectedOpenId: null, ...RULE })).toEqual({
      ok: false,
      error: COPY.notFound,
    });
    expect(await inheritAbsenceFeeRule({ practitionerId: B.practitionerId, expectedOpenId: bRule.data.id! })).toEqual({
      ok: false,
      error: COPY.notFound,
    });
    expect(
      await setPractitionerBookingPolicy({
        practitionerId: B.practitionerId,
        cancelMinMinutes: 60,
        rescheduleMinMinutes: null,
        deposit: null,
        expectedUpdatedAt: null,
      }),
    ).toEqual({ ok: false, error: COPY.notFound });
    expect(await rules(B.tenantId)).toEqual([expect.objectContaining({ id: bRule.data.id, effectiveTo: null })]);
    expect(await rules(A.tenantId)).toEqual([]);
    expect(await db.practitionerBookingPolicy.count({ where: { practitionerId: B.practitionerId } })).toBe(0);
  });

  it("[AUS-CFG7] carrera: dos primeros guardados del mismo alcance → gana uno; alcances distintos no se bloquean", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const results = await Promise.all([
      setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE, fixedCents: 111_100 }),
      setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE, fixedCents: 222_200 }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: COPY.conflict }]);
    const open = (await rules(A.tenantId, null)).filter((r) => r.effectiveTo === null);
    expect(open).toHaveLength(1);
    expect(await audits(A.tenantId)).toHaveLength(1);

    // Con el lock del consultorio tomado por otra tx, el alcance de un profesional no espera.
    const holder = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${absenceFeeRuleLockKey(A.tenantId, null)}, 0))`;
      const r = await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE });
      expect(r.ok).toBe(true);
      expect(await countAdvisoryWaiters(db, absenceFeeRuleLockKey(A.tenantId, p1.practitionerId))).toBe(0);
    });
    await holder;
  });

  it("[AUS-CFG8] red de la base: el 23514 del trigger es conflicto; un CHECK de forma no", async () => {
    const A = await freshTenant();
    asUser(A.userId);
    const first = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    const second = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: first.ok ? first.data.id : null, ...RULE, fixedCents: 600_000 });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok) return;
    // Re-cerrar una versión ya cerrada: el trigger (23514 «solo se cierra una versión vigente»).
    const guardErr = await db.absenceFeeRule
      .updateMany({ where: { id: first.data.id! }, data: { effectiveTo: new Date() } })
      .then(() => null, (e: unknown) => e);
    expect(guardErr).not.toBeNull();
    expect(isAbsenceFeeRuleConflict(guardErr)).toBe(true);
    // Un CHECK de forma (monto fuera de rango) también es 23514 pero NO es una carrera.
    const checkErr = await db.absenceFeeRule
      .create({
        data: {
          tenantId: A.tenantId,
          practitionerId: A.practitionerId,
          active: true,
          amountKind: "FIXED",
          fixedCents: 1,
          onNoShow: true,
          onLateCancel: false,
          chargeViaMp: false,
          effectiveFrom: new Date(),
        },
      })
      .then(() => null, (e: unknown) => e);
    expect(checkErr).not.toBeNull();
    expect(isAbsenceFeeRuleConflict(checkErr)).toBe(false);
  });

  it("[AUS-CFG9] plazos y seña: crea, no-op, heredar todo, CAS, bordes y zod", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(p1.userId);
    const base = { practitionerId: p1.practitionerId, expectedUpdatedAt: null as string | null };
    const deposit = { mode: "REQUIRED" as const, kind: "FIXED" as const, fixedCents: 300_000, percentBps: null };

    const created = await setPractitionerBookingPolicy({ ...base, cancelMinMinutes: 1440, rescheduleMinMinutes: null, deposit });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const row = await db.practitionerBookingPolicy.findUniqueOrThrow({ where: { practitionerId: p1.practitionerId } });
    expect(row).toMatchObject({
      tenantId: A.tenantId,
      cancelMinMinutes: 1440,
      rescheduleMinMinutes: null,
      depositMode: "REQUIRED",
      depositKind: "FIXED",
      depositFixedCents: 300_000,
      depositPercentBps: null,
      updatedByUserId: p1.userId,
    });
    expect(created.data.updatedAt).toBe(row.updatedAt.toISOString());

    // Lo mismo = sin write ni audit.
    const same = await setPractitionerBookingPolicy({
      ...base,
      expectedUpdatedAt: created.data.updatedAt,
      cancelMinMinutes: 1440,
      rescheduleMinMinutes: null,
      deposit,
    });
    expect(same).toEqual({ ok: true, data: { updatedAt: created.data.updatedAt } });

    // CAS: sin fila esperada pero hay → conflicto; updatedAt viejo → conflicto.
    expect(
      await setPractitionerBookingPolicy({ ...base, cancelMinMinutes: 60, rescheduleMinMinutes: null, deposit: null }),
    ).toEqual({ ok: false, error: COPY.conflict });
    expect(
      await setPractitionerBookingPolicy({
        ...base,
        expectedUpdatedAt: new Date(row.updatedAt.getTime() - 1000).toISOString(),
        cancelMinMinutes: 60,
        rescheduleMinMinutes: null,
        deposit: null,
      }),
    ).toEqual({ ok: false, error: COPY.conflict });

    // Bordes de los plazos (= CHECK de M33) y seña %, pasan la base.
    const edges = await setPractitionerBookingPolicy({
      ...base,
      expectedUpdatedAt: created.data.updatedAt,
      cancelMinMinutes: 0,
      rescheduleMinMinutes: 20_160,
      deposit: { mode: "OPTIONAL", kind: "PERCENT", fixedCents: null, percentBps: 10_000 },
    });
    expect(edges.ok).toBe(true);
    if (!edges.ok) return;

    // Fuera de rango / seña incompleta → zod, sin escribir.
    const bad1 = await setPractitionerBookingPolicy({ ...base, expectedUpdatedAt: edges.data.updatedAt, cancelMinMinutes: 20_161, rescheduleMinMinutes: null, deposit: null });
    expect(bad1.ok).toBe(false);
    const bad2 = await setPractitionerBookingPolicy({
      ...base,
      expectedUpdatedAt: edges.data.updatedAt,
      cancelMinMinutes: null,
      rescheduleMinMinutes: null,
      deposit: { mode: "REQUIRED", kind: "FIXED", fixedCents: null, percentBps: null },
    });
    expect(bad2.ok).toBe(false);
    if (!bad2.ok) expect(bad2.error).toBe("Poné el monto de la seña.");
    const bad3 = await setPractitionerBookingPolicy({
      ...base,
      expectedUpdatedAt: edges.data.updatedAt,
      cancelMinMinutes: null,
      rescheduleMinMinutes: null,
      deposit: { mode: "REQUIRED", kind: "COPAGO", fixedCents: 100, percentBps: null },
    });
    expect(bad3.ok).toBe(false);

    // «Usar la del consultorio» en todo: la fila queda en NULL (no se borra).
    const inherit = await setPractitionerBookingPolicy({
      ...base,
      expectedUpdatedAt: edges.data.updatedAt,
      cancelMinMinutes: null,
      rescheduleMinMinutes: null,
      deposit: null,
    });
    expect(inherit.ok).toBe(true);
    expect(await db.practitionerBookingPolicy.findUniqueOrThrow({ where: { practitionerId: p1.practitionerId } })).toMatchObject({
      cancelMinMinutes: null,
      rescheduleMinMinutes: null,
      depositMode: null,
      depositKind: null,
      depositFixedCents: null,
      depositPercentBps: null,
    });

    const evs = (await audits(A.tenantId)).filter((e) => e.action === BOOKING_POLICY_CONFIG_AUDIT.policyUpdate);
    expect(evs).toHaveLength(3);
    expect(evs.every((e) => e.entity === "PractitionerBookingPolicy" && e.entityId === p1.practitionerId)).toBe(true);
    expect(Object.keys(evs[0].payload as object).sort()).toEqual([...POLICY_KEYS].sort());
    expect(evs[0].payload).toMatchObject({ from: null, to: { cancelMinMinutes: 1440, deposit } });
    expect(evs[2].payload).toMatchObject({ to: { cancelMinMinutes: null, rescheduleMinMinutes: null, deposit: null } });
    expect(JSON.stringify(evs.map((e) => e.payload))).not.toMatch(/Test |Kine |@test\.local/);

    // Otro profesional sin fila, todo heredado = no-op (no crea fila).
    const p2 = await addPractitioner(db, A);
    asUser(p2.userId);
    expect(
      await setPractitionerBookingPolicy({ practitionerId: p2.practitionerId, expectedUpdatedAt: null, cancelMinMinutes: null, rescheduleMinMinutes: null, deposit: null }),
    ).toEqual({ ok: true, data: { updatedAt: null } });
    expect(await db.practitionerBookingPolicy.count({ where: { practitionerId: p2.practitionerId } })).toBe(0);
  });

  it("[AUS-CFG10] gate de plazos y seña: el propio o tenant.sensitive", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    const secretaria = (await addStaff(db, A, "ASSISTANT", { grantSettings: true })).userId;
    const facturacion = (await addStaff(db, A, "BILLING", { grantSettings: true, grantBilling: true })).userId;
    const input = { practitionerId: p1.practitionerId, expectedUpdatedAt: null, cancelMinMinutes: 120, rescheduleMinMinutes: 120, deposit: null };
    for (const who of [secretaria, facturacion, p2.userId]) {
      asUser(who);
      expect(await setPractitionerBookingPolicy(input), who).toEqual({ ok: false, error: COPY.forbiddenPractitioner });
    }
    expect(await db.practitionerBookingPolicy.count({ where: { tenantId: A.tenantId } })).toBe(0);
    expect(await audits(A.tenantId)).toEqual([]);

    asUser(A.userId);
    const byOwner = await setPractitionerBookingPolicy(input);
    expect(byOwner.ok).toBe(true);
    asUser(p2.userId);
    expect((await setPractitionerBookingPolicy({ ...input, practitionerId: p2.practitionerId })).ok).toBe(true);
    // Un Administrador/a con «Configuración» (tenant.sensitive) también.
    const admin = await addPractitioner(db, A, "ADMIN");
    asUser(admin.userId);
    if (!byOwner.ok) return;
    expect((await setPractitionerBookingPolicy({ ...input, expectedUpdatedAt: byOwner.data.updatedAt, cancelMinMinutes: 240 })).ok).toBe(true);
  });

  it("[AUS-CFG11] el lector: una sentencia, vigentes + overrides, filtro por profesional, sin otro consultorio", async () => {
    const A = await freshTenant();
    const B = await freshTenant();
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    asUser(B.userId);
    expect((await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE })).ok).toBe(true);
    asUser(A.userId);
    const c1 = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    if (!c1.ok) throw new Error("setup");
    const c2 = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: c1.data.id, ...RULE, fixedCents: 800_000 });
    const r1 = await setAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE, chargeViaMp: false });
    const r2 = await setAbsenceFeeRule({ practitionerId: p2.practitionerId, expectedOpenId: null, ...RULE, onNoShow: false });
    const pol = await setPractitionerBookingPolicy({
      practitionerId: p1.practitionerId,
      expectedUpdatedAt: null,
      cancelMinMinutes: 720,
      rescheduleMinMinutes: null,
      deposit: { mode: "OFF", kind: "COPAGO", fixedCents: null, percentBps: null },
    });
    if (!c2.ok || !r1.ok || !r2.ok || !pol.ok) throw new Error("setup");

    let calls = 0;
    const view = await runWithRls(A.tenantId, (tx) => {
      const counted = new Proxy(tx, {
        get(target, prop, recv) {
          const v = Reflect.get(target, prop, recv);
          if (typeof prop === "string" && prop.startsWith("$query")) {
            return (...args: unknown[]) => {
              calls += 1;
              return (v as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          return v;
        },
      });
      return loadBookingPolicyConfigInTx(counted, A.tenantId);
    });
    expect(calls).toBe(1);
    expect(view.clinicFeeRule).toMatchObject({ id: c2.data.id, practitionerId: null, fixedCents: 800_000, active: true });
    expect(Object.keys(view.practitionerFeeRules).sort()).toEqual([p1.practitionerId, p2.practitionerId].sort());
    expect(view.practitionerFeeRules[p1.practitionerId]).toMatchObject({ id: r1.data.id, chargeViaMp: false, amountKind: "FIXED" });
    expect(view.practitionerFeeRules[p2.practitionerId]).toMatchObject({ id: r2.data.id, onNoShow: false });
    const dbRule = await db.absenceFeeRule.findUniqueOrThrow({ where: { id: c2.data.id! } });
    expect(view.clinicFeeRule!.effectiveFrom).toBe(dbRule.effectiveFrom.toISOString());
    expect(view.practitionerPolicies).toEqual({
      [p1.practitionerId]: {
        practitionerId: p1.practitionerId,
        updatedAt: pol.data.updatedAt,
        cancelMinMinutes: 720,
        rescheduleMinMinutes: null,
        deposit: { mode: "OFF", kind: "COPAGO", fixedCents: null, percentBps: null },
      },
    });

    const mine = await runWithRls(A.tenantId, (tx) => loadBookingPolicyConfigInTx(tx, A.tenantId, { practitionerId: p2.practitionerId }));
    expect(mine.clinicFeeRule?.id).toBe(c2.data.id);
    expect(Object.keys(mine.practitionerFeeRules)).toEqual([p2.practitionerId]);
    expect(mine.practitionerPolicies).toEqual({});

    const empty = await runWithRls(A.tenantId, (tx) => loadBookingPolicyConfigInTx(tx, A.tenantId, { practitionerId: B.practitionerId }));
    expect(Object.keys(empty.practitionerFeeRules)).toEqual([]);
    expect(empty.clinicFeeRule?.id).toBe(c2.data.id);
  });

  it("[AUS-CFG12] carrera del primer guardado de plazos y seña: gana uno", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(p1.userId);
    const mk = (m: number) =>
      setPractitionerBookingPolicy({ practitionerId: p1.practitionerId, expectedUpdatedAt: null, cancelMinMinutes: m, rescheduleMinMinutes: null, deposit: null });
    const results = await Promise.all([mk(60), mk(120)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: COPY.conflict }]);
    expect(await db.practitionerBookingPolicy.count({ where: { practitionerId: p1.practitionerId } })).toBe(1);
    expect((await audits(A.tenantId)).filter((e) => e.action === BOOKING_POLICY_CONFIG_AUDIT.policyUpdate)).toHaveLength(1);
  });
});
