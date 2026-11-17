/**
 * [CF6-MH-S] CF6a W1 · MH-S: historial de la multa por ausencia (C-MH1, C-MH2; default B19 = últimas 30, sin paginar).
 *
 * La action REAL `getAbsenceFeeRuleHistory` y el lector `loadAbsenceFeeRuleHistoryInTx` contra Postgres, con la cookie
 * mockeada (`asUser`). Corre igual en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y
 * `:service`.
 *
 *   [CF6-MH-S1] orden y vigencias: la vigente arriba (effectiveTo null), las cerradas contiguas (el «hasta» de una = el
 *               «desde» de la siguiente), valores tal cual y quién la creó y la cerró (nombre de la membresía).
 *   [CF6-MH-S2] el alcance de un profesional trae las suyas MÁS las del consultorio (lo que rigió en sus huecos), nunca
 *               las de otro profesional; `rulingId` = la que rige hoy; tope de 30 por alcance (`truncated`).
 *   [CF6-MH-S3] gate y nombres: el consultorio solo con `tenant.sensitive`; un profesional, él mismo o
 *               `tenant.sensitive`. El profesional sin `tenant.sensitive` ve valores y fechas de las del consultorio SIN
 *               nombres; un usuario que no es miembro sale como «Soporte».
 *   [CF6-MH-S4] otro consultorio no ve nada (un profesional ajeno = «no encontrado»; su consultorio, solo lo suyo) y el
 *               lector es UNA sentencia de datos (ni un findMany suelto).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getAbsenceFeeRuleHistory } from "@/lib/absence-fee-history";
import { loadAbsenceFeeRuleHistoryInTx } from "@/lib/absence-fee-history-internal";
import {
  ABSENCE_FEE_HISTORY_COPY as HCOPY,
  ABSENCE_FEE_HISTORY_LIMIT,
  type AbsenceFeeRuleHistoryView,
} from "@/lib/absence-fee-history-types";
import { inheritAbsenceFeeRule, setAbsenceFeeRule } from "@/lib/absence-fee-rules";
import { runWithRls } from "@/lib/rls";
import { asUser } from "@/tests/helpers/actor";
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

const DAY = 86_400_000;

function okView(r: Awaited<ReturnType<typeof getAbsenceFeeRuleHistory>>): AbsenceFeeRuleHistoryView {
  if (!r.ok) throw new Error(`esperaba ok: ${r.error}`);
  return r.data;
}

describe.skipIf(!RUN)("[CF6-MH-S] historial de la multa por ausencia", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];

  async function freshTenant() {
    const t = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    tenants.push(t);
    return t;
  }
  const nameOf = async (userId: string) => (await db.userProfile.findUniqueOrThrow({ where: { id: userId } })).fullName!;
  async function set(input: Parameters<typeof setAbsenceFeeRule>[0]) {
    const r = await setAbsenceFeeRule(input);
    if (!r.ok || !r.data.id) throw new Error(`setup: ${JSON.stringify(r)}`);
    return r.data.id;
  }

  beforeAll(async () => {
    db = ownerClient();
  });
  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  });

  it("[CF6-MH-S1] orden y vigencias: vigente arriba, cerradas contiguas, valores y quién creó y cerró", async () => {
    const A = await freshTenant();
    const admin = await addPractitioner(db, A, "ADMIN"); // ADMIN con «Configuración» = tenant.sensitive
    asUser(A.userId);
    const v1 = await set({ practitionerId: null, expectedOpenId: null, ...RULE });
    asUser(admin.userId);
    const v2 = await set({ practitionerId: null, expectedOpenId: v1, ...RULE, amountKind: "PERCENT", fixedCents: null, percentBps: 2_500 });
    asUser(A.userId);
    const v3 = await set({ practitionerId: null, expectedOpenId: v2, ...RULE, active: false, onLateCancel: false });

    const view = okView(await getAbsenceFeeRuleHistory({ practitionerId: null }));
    expect(view.practitionerId).toBeNull();
    expect(view.limit).toBe(ABSENCE_FEE_HISTORY_LIMIT);
    expect(view.limit).toBe(30);
    expect(view.truncated).toBe(false);
    expect(view.rulingId).toBe(v3);
    expect(view.entries.map((e) => e.id)).toEqual([v3, v2, v1]);

    const rows = await db.absenceFeeRule.findMany({ where: { tenantId: A.tenantId }, orderBy: { effectiveFrom: "desc" } });
    const [e3, e2, e1] = view.entries;
    // Vigencias: lo que dice la base, en ISO; la vigente sin «hasta»; contiguas.
    for (const [e, r] of [[e3, rows[0]], [e2, rows[1]], [e1, rows[2]]] as const) {
      expect(e.effectiveFrom).toBe(r.effectiveFrom.toISOString());
      expect(e.effectiveTo).toBe(r.effectiveTo ? r.effectiveTo.toISOString() : null);
      expect(e.scope).toBe("clinic");
    }
    expect(e3.effectiveTo).toBeNull();
    expect(e2.effectiveTo).toBe(e3.effectiveFrom);
    expect(e1.effectiveTo).toBe(e2.effectiveFrom);

    // Valores tal cual.
    expect(e1).toMatchObject({ active: true, amountKind: "FIXED", fixedCents: 500_000, percentBps: null, onNoShow: true, onLateCancel: true, chargeViaMp: true });
    expect(e2).toMatchObject({ active: true, amountKind: "PERCENT", fixedCents: null, percentBps: 2_500 });
    expect(e3).toMatchObject({ active: false, onLateCancel: false });

    // Quién: creó y cerró, por nombre de la membresía (el Titular las ve).
    const owner = await nameOf(A.userId);
    const adm = await nameOf(admin.userId);
    expect(e1).toMatchObject({ namesHidden: false, createdBy: { kind: "member", name: owner }, closedBy: { kind: "member", name: adm } });
    expect(e2).toMatchObject({ createdBy: { kind: "member", name: adm }, closedBy: { kind: "member", name: owner } });
    expect(e3).toMatchObject({ createdBy: { kind: "member", name: owner }, closedBy: null });

    // El DTO no lleva ids de usuario ni el tenant (C-MH2: sin PHI ni datos que la UI no muestra).
    expect(Object.keys(e1).sort()).toEqual(
      [
        "id", "scope", "practitionerId", "effectiveFrom", "effectiveTo", "createdBy", "closedBy", "namesHidden",
        "active", "amountKind", "fixedCents", "percentBps", "onNoShow", "onLateCancel", "chargeViaMp",
      ].sort(),
    );
  });

  it("[CF6-MH-S2] alcance del profesional: las suyas + las del consultorio, nunca de otro; rige la suya; tope de 30", async () => {
    const A = await freshTenant();
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    asUser(A.userId);
    const c1 = await set({ practitionerId: null, expectedOpenId: null, ...RULE });
    asUser(p1.userId);
    const r1 = await set({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE, fixedCents: 300_000 });
    expect((await inheritAbsenceFeeRule({ practitionerId: p1.practitionerId, expectedOpenId: r1 })).ok).toBe(true);
    asUser(A.userId);
    const c2 = await set({ practitionerId: null, expectedOpenId: c1, ...RULE, fixedCents: 700_000 });
    asUser(p2.userId);
    const o1 = await set({ practitionerId: p2.practitionerId, expectedOpenId: null, ...RULE, fixedCents: 900_000 });

    // p1 hoy hereda: rige la vigente del consultorio.
    asUser(p1.userId);
    const mine = okView(await getAbsenceFeeRuleHistory({ practitionerId: p1.practitionerId }));
    expect(mine.practitionerId).toBe(p1.practitionerId);
    expect(mine.rulingId).toBe(c2);
    expect(mine.entries.map((e) => e.id)).toEqual([c2, r1, c1]);
    expect(mine.entries.map((e) => e.scope)).toEqual(["clinic", "practitioner", "clinic"]);
    expect(mine.entries.map((e) => e.id)).not.toContain(o1);
    const own = mine.entries.find((e) => e.id === r1)!;
    expect(own).toMatchObject({ practitionerId: p1.practitionerId, fixedCents: 300_000 });
    expect(own.effectiveTo).not.toBeNull(); // «Usar la del consultorio» la cerró

    // p2 tiene la suya vigente: rige la suya aunque el consultorio tenga otra.
    asUser(A.userId);
    const theirs = okView(await getAbsenceFeeRuleHistory({ practitionerId: p2.practitionerId }));
    expect(theirs.rulingId).toBe(o1);
    expect(new Set(theirs.entries.map((e) => e.id))).toEqual(new Set([o1, c2, c1]));
    expect(theirs.entries.map((e) => e.id)).not.toContain(r1);

    // Tope (B19): 32 versiones cerradas viejas de p1 → se traen las 30 más nuevas del alcance; las del consultorio igual.
    const base = Date.UTC(2025, 0, 1);
    await db.absenceFeeRule.createMany({
      data: Array.from({ length: 32 }, (_, i) => ({
        tenantId: A.tenantId,
        practitionerId: p1.practitionerId,
        ...RULE,
        fixedCents: 100_000 + i * 100,
        effectiveFrom: new Date(base + i * DAY),
        effectiveTo: new Date(base + (i + 1) * DAY),
        createdByUserId: p1.userId,
        closedByUserId: p1.userId,
      })),
    });
    asUser(p1.userId);
    const capped = okView(await getAbsenceFeeRuleHistory({ practitionerId: p1.practitionerId }));
    expect(capped.truncated).toBe(true);
    const ownIds = capped.entries.filter((e) => e.scope === "practitioner");
    expect(ownIds).toHaveLength(ABSENCE_FEE_HISTORY_LIMIT);
    expect(ownIds[0].id).toBe(r1); // la más nueva del alcance
    // La más vieja que entra es la #3 del lote (las #1 y #2 quedan afuera).
    expect(ownIds.at(-1)!.fixedCents).toBe(100_000 + 3 * 100);
    expect(capped.entries.filter((e) => e.scope === "clinic").map((e) => e.id)).toEqual([c2, c1]);
    // Orden global por «desde», de la más nueva a la más vieja.
    const froms = capped.entries.map((e) => Date.parse(e.effectiveFrom));
    expect([...froms].sort((a, b) => b - a)).toEqual(froms);
  });

  it("[CF6-MH-S3] gate y nombres: sin tenant.sensitive, las del consultorio sin nombres; un no miembro es «Soporte»", async () => {
    const A = await freshTenant();
    const X = await freshTenant(); // su Titular no es miembro de A: hace de soporte / superadmin
    const p1 = await addPractitioner(db, A);
    const p2 = await addPractitioner(db, A);
    const secretaria = (await addStaff(db, A, "ASSISTANT", { grantSettings: true })).userId;
    const facturacion = (await addStaff(db, A, "BILLING", { grantSettings: true, grantBilling: true })).userId;

    // Una versión vieja del consultorio escrita por alguien que no es miembro (Plataforma) y otra sin autor.
    const base = Date.UTC(2025, 5, 1);
    const ghost = await db.absenceFeeRule.create({
      data: {
        tenantId: A.tenantId, practitionerId: null, ...RULE, fixedCents: 111_100,
        effectiveFrom: new Date(base), effectiveTo: new Date(base + DAY),
        createdByUserId: X.userId, closedByUserId: null,
      },
    });
    const orphan = await db.absenceFeeRule.create({
      data: {
        tenantId: A.tenantId, practitionerId: null, ...RULE, fixedCents: 222_200,
        effectiveFrom: new Date(base + DAY), effectiveTo: new Date(base + 2 * DAY),
        createdByUserId: null, closedByUserId: X.userId,
      },
    });
    asUser(A.userId);
    const c1 = await set({ practitionerId: null, expectedOpenId: null, ...RULE });
    asUser(p1.userId);
    const r1 = await set({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE, fixedCents: 300_000 });

    // Sin permiso: nada.
    for (const who of [secretaria, facturacion, p2.userId]) {
      asUser(who);
      expect(await getAbsenceFeeRuleHistory({ practitionerId: null }), who).toEqual({ ok: false, error: HCOPY.forbiddenClinic });
      expect(await getAbsenceFeeRuleHistory({ practitionerId: p1.practitionerId }), who).toEqual({
        ok: false,
        error: HCOPY.forbiddenPractitioner,
      });
    }
    asUser(p1.userId);
    expect(await getAbsenceFeeRuleHistory({ practitionerId: null })).toEqual({ ok: false, error: HCOPY.forbiddenClinic });
    expect(await getAbsenceFeeRuleHistory({ bogus: 1 })).toEqual({ ok: false, error: HCOPY.invalid });

    // El Titular: todo con nombres; el no miembro sale «Soporte»; sin autor = null.
    asUser(A.userId);
    const full = okView(await getAbsenceFeeRuleHistory({ practitionerId: p1.practitionerId }));
    const g = full.entries.find((e) => e.id === ghost.id)!;
    const o = full.entries.find((e) => e.id === orphan.id)!;
    expect(g).toMatchObject({ namesHidden: false, createdBy: { kind: "support" }, closedBy: null });
    expect(o).toMatchObject({ namesHidden: false, createdBy: null, closedBy: { kind: "support" } });
    expect(full.entries.find((e) => e.id === c1)).toMatchObject({ createdBy: { kind: "member", name: await nameOf(A.userId) } });
    // El nombre de quien no es miembro no viaja ni por error.
    expect(JSON.stringify(full)).not.toContain(await nameOf(X.userId));

    // El propio profesional (sin tenant.sensitive): las suyas con nombre; las del consultorio, valores y fechas sin nombres.
    asUser(p1.userId);
    const mine = okView(await getAbsenceFeeRuleHistory({ practitionerId: p1.practitionerId }));
    expect(mine.entries.map((e) => e.id).sort()).toEqual([r1, c1, ghost.id, orphan.id].sort());
    for (const e of mine.entries.filter((x) => x.scope === "clinic")) {
      expect(e).toMatchObject({ namesHidden: true, createdBy: null, closedBy: null });
    }
    expect(mine.entries.find((e) => e.id === c1)).toMatchObject({ fixedCents: 500_000, active: true, effectiveTo: null });
    expect(mine.entries.find((e) => e.id === ghost.id)).toMatchObject({
      fixedCents: 111_100,
      effectiveFrom: new Date(base).toISOString(),
      effectiveTo: new Date(base + DAY).toISOString(),
    });
    expect(mine.entries.find((e) => e.id === r1)).toMatchObject({
      namesHidden: false,
      createdBy: { kind: "member", name: await nameOf(p1.userId) },
    });
    const json = JSON.stringify(mine);
    expect(json).not.toContain(await nameOf(A.userId));
    expect(json).not.toContain("support");
  });

  it("[CF6-MH-S4] otro consultorio no ve nada y el lector es una sola sentencia de datos", async () => {
    const A = await freshTenant();
    const B = await freshTenant();
    const p1 = await addPractitioner(db, A);
    asUser(A.userId);
    const c1 = await set({ practitionerId: null, expectedOpenId: null, ...RULE });
    const r1 = await set({ practitionerId: p1.practitionerId, expectedOpenId: null, ...RULE, fixedCents: 300_000 });
    asUser(B.userId);
    const b1 = await set({ practitionerId: null, expectedOpenId: null, ...RULE, fixedCents: 999_900 });

    // El Titular de B, con el profesional de A: «no encontrado», sin filas.
    expect(await getAbsenceFeeRuleHistory({ practitionerId: p1.practitionerId })).toEqual({ ok: false, error: HCOPY.notFound });
    // Su consultorio: solo lo suyo.
    const own = okView(await getAbsenceFeeRuleHistory({ practitionerId: null }));
    expect(own.entries.map((e) => e.id)).toEqual([b1]);
    expect(JSON.stringify(own)).not.toContain(c1);
    expect(JSON.stringify(own)).not.toContain(r1);
    // El lector, con el tenant de B y el profesional de A, tampoco devuelve filas de A.
    const cross = await runWithRls(B.tenantId, (tx) =>
      loadAbsenceFeeRuleHistoryInTx(tx, B.tenantId, { practitionerId: p1.practitionerId, showClinicNames: true }),
    );
    expect(cross).toBeNull();

    // Una sentencia de datos: el tx solo deja pasar `$queryRaw`; cualquier otro acceso (un findMany suelto) rompe.
    let calls = 0;
    const view = await runWithRls(A.tenantId, (tx) => {
      const counted = new Proxy(tx, {
        get(target, prop, recv) {
          const v = Reflect.get(target, prop, recv);
          if (prop === "$queryRaw") {
            return (...args: unknown[]) => {
              calls += 1;
              return (v as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          if (typeof prop === "string") throw new Error(`[CF6-MH-S4] acceso inesperado al tx: ${prop}`);
          return v;
        },
      });
      return loadAbsenceFeeRuleHistoryInTx(counted, A.tenantId, { practitionerId: p1.practitionerId, showClinicNames: true });
    });
    expect(calls).toBe(1);
    expect(view!.entries.map((e) => e.id)).toEqual([r1, c1]);
    expect(view!.rulingId).toBe(r1);
  });
});
