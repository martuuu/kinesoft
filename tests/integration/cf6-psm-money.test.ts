/**
 * [CF6-PSM-$1..6] CF6b · PSM-T (W1) → PSM-$ (W2a: `lib/caja-collected-sql.ts`, `lib/caja-internal.ts`, `lib/dashboard.ts`,
 * `lib/reports/money-ledger-internal.ts`, `lib/tenant-export-logic.ts`) · la seña del plan en Caja, Ingresos y Reportes
 * (ADR-052). Diseño: `wip-20/cf6-design-psm.md` §B.3 C-PSM10 (literal abajo), §B.4 D-CF6-B12/B16, §B.6 y enmienda P0-17.
 * Molde: `tests/integration/aus-money.test.ts` (C-AUS5).
 *
 * C-PSM10 (literal): «La seña a mano cuenta una vez, por `paidAt`, fuente `manual`, medio = `paymentMethod`, fila =
 * `PlanDeposit.practitionerId`, con la regla de reparto `appliesManual` de esa fila. Va por un fragmento único
 * `manualPlanDepositCollectedItemsSql` en `lib/caja-collected-sql.ts`, que interpolan `collectedLedgerInTx`,
 * `revenueAmountsInTx` y `reportCollectedLedgerInTx` (este con el predicado de archivados). `"PlanDeposit"` aparece solo
 * ahí. Sus asignaciones no son plata nueva: restan del cobro a mano del turno por `collectedInAdvanceCentsSql` (sin cambios)
 * y no entran al reparto `plan` de P5. La seña por MP y los cargos van por las ramas que ya existen. Paridad: Caja =
 * Ingresos = Σ (a) de Reportes, sin archivados.»
 *
 *   [CF6-PSM-$1] seña a mano: Caja = Ingresos = Reportes, por profesional (la fila del responsable) y por medio.
 *   [CF6-PSM-$2] turno cubierto en parte por la seña ($5.000 de $10.000) y el resto en efectivo: manual del turno = cuota −
 *                asignado; Caja suma la seña UNA vez ($15.000 + $5.000 = $20.000, no $25.000).
 *   [CF6-PSM-$3] «Anular cobro» (PAID → PENDING) la saca de Caja, Ingresos y Reportes.
 *   [CF6-PSM-$4] huella: `"PlanDeposit"` solo en el fragmento `manualPlanDepositCollectedItemsSql` de `caja-collected-sql.ts`;
 *                las 3 sentencias lo interpolan y ninguna copia la tabla (tampoco el resto de `lib/reports/`).
 *   [CF6-PSM-$5] paciente archivado: la seña sigue en Caja y sale de Reportes.
 *   [CF6-PSM-$6] la seña no entra al reparto `plan` de P5: un turno de OTRO profesional cubierto por la seña y realizado no
 *                le suma nada a ese profesional; la plata queda en la fila del responsable.
 *
 * Fixtures por el owner (la seña PAID(MANUAL) y sus asignaciones como las deja PSM-DEP); lecturas reales. `PSM_T_SHOW=1`
 * corre los `it.fails` como `it` para leer el motivo.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import type { CollectedGroup } from "@/lib/caja-types";
import { getRevenue } from "@/lib/dashboard";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { reportCollectedGroupsInTx } from "@/lib/reports/money-ledger-internal";
import { setBookingCopagoPaid } from "@/lib/bookings";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const itFails = process.env.PSM_T_SHOW === "1" ? it : it.fails;
const T_OUT = 180_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const $ = (pesos: number) => pesos * 100;

const sumOf = (gs: readonly CollectedGroup[], s?: CollectedGroup["source"], pid?: string) =>
  gs.filter((g) => (!s || g.source === s) && (!pid || g.practitionerId === pid)).reduce((a, g) => a + g.amountCents, 0);

type World = { T: EphemeralTenant; B: { userId: string; practitionerId: string }; ruleId: string };

describe.skipIf(!RUN)("[CF6-PSM-$] la seña del plan en Caja, Ingresos y Reportes (C-PSM10)", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  let seq = 0;

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    asAnonymous();
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  }, T_OUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  async function world(): Promise<World> {
    const T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    tenants.push(T);
    const B = await addPractitioner(db, T);
    // La foto de los planes de la suite: seña fija $15.000 (versión cerrada), multa fija.
    const ruleId = `psmt-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, 'FIXED', 1500000, NULL, 'FIXED', 500000, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp,
               '2026-02-01 00:00:00'::timestamp, $3)`,
      ruleId,
      T.tenantId,
      T.userId
    );
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${`psmt-acc-${uniqueSuffix()}`}, ${T.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, false, 'ACTIVE'::"MpAccountStatus", ${T.userId}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    return { T, B, ruleId };
  }

  /** Plan 10 × $10.000 con la foto; responsable `resp`; turnos: `[practitionerId, "past-completed" | "future"]`. */
  async function plan(w: World, o: { resp?: string; patientId?: string; bookings?: { pro?: string; when: "past-completed" | "future" }[] } = {}) {
    const resp = o.resp ?? w.T.practitionerId;
    const patientId = o.patientId ?? (await addPatient(db, w.T));
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: w.T.tenantId, patientId, title: `Plan PSM-T ${uniqueSuffix()}`, totalSessions: 10, frequency: 1, startDate: new Date(),
        discipline: "KINESIOLOGY", practitionerId: resp, serviceId: w.T.serviceId, pricingMode: "PER_SESSION", pricePerSessionCents: CUOTA,
        planRuleId: w.ruleId,
      },
      select: { id: true },
    });
    const bookingIds: string[] = [];
    const bs = o.bookings ?? [];
    for (let i = 1; i <= 10; i++) {
      seq += 1;
      const spec = bs[i - 1];
      const past = spec?.when === "past-completed";
      const when = past ? new Date(Date.now() - 3 * HOUR - seq * 60_000) : new Date(Date.now() + (i + 1) * DAY + seq * 60_000);
      const pro = spec?.pro ?? resp;
      const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: pro, scheduledFor: when, priceCents: CUOTA });
      if (!spec) continue;
      const b = await db.booking.create({
        data: {
          tenantId: w.T.tenantId, patientId, practitionerId: pro, serviceId: w.T.serviceId, scheduledFor: when, durationMin: 45,
          status: past ? "COMPLETED" : "CONFIRMED", copagoCents: CUOTA, pricedByPlan: true, programId: p.id, sessionId, idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
      bookingIds.push(b.id);
    }
    return { programId: p.id, patientId, bookingIds, resp };
  }
  /** La seña de $15.000 cobrada a mano HOY (medio `method`, cobró el Titular), en la fila del responsable. */
  async function paidDeposit(w: World, p: { programId: string; patientId: string; resp: string }, method: "CASH" | "TRANSFER" = "CASH") {
    const id = `psmt-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 1500000, $7, $8, ${NOW_SQL})`,
      id, w.T.tenantId, p.programId, p.patientId, p.resp, w.ruleId, `plandep:${p.programId}`, w.T.userId
    );
    await db.$executeRawUnsafe(
      `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = $2::"BookingPaymentMethod",
         "collectedById" = $3, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id, method, w.T.userId
    );
    return id;
  }
  async function alloc(w: World, p: { programId: string; patientId: string }, depositId: string, bookingId: string, cents: number) {
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents, "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      `psmt-al-${uniqueSuffix()}`, w.T.tenantId, depositId, p.programId, p.patientId, bookingId, cents, w.T.userId
    );
    if (cents === CUOTA) {
      await runWithRls(w.T.tenantId, (tx) =>
        applyOnlineChargeToBookingInTx(tx, { tenantId: w.T.tenantId, bookingId, effect: "mark-paid", copagoBasisCents: null })
      );
    }
  }
  const uncollectSql = (id: string) =>
    db.$executeRawUnsafe(
      `UPDATE "PlanDeposit" SET status = 'PENDING', "paidAt" = NULL, "paidVia" = NULL, "paymentMethod" = NULL, "collectedById" = NULL,
         "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id
    );

  const month = () => revenuePeriod("month", new Date());
  const caja = (w: World, practitionerId: string | null = null) =>
    runWithRls(w.T.tenantId, (tx) => collectedGroupsInTx(tx, w.T.tenantId, month(), { includeInsurer: true, practitionerId }));
  const report = (w: World, practitionerId: string | null = null) =>
    runWithRls(w.T.tenantId, (tx) => reportCollectedGroupsInTx(tx, w.T.tenantId, month(), { includeInsurer: true, practitionerId }));
  async function revenue(w: World) {
    asUser(w.T.userId);
    const r = await getRevenue("month");
    asAnonymous();
    if (!r.ok) throw new Error(r.error);
    return { manual: r.data.manualCents, online: r.data.mpCents };
  }

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  itFails("[CF6-PSM-$1] seña a mano: Caja = Ingresos = Reportes, en la fila del responsable y con su medio", async () => {
    const w = await world();
    const a = await plan(w);
    await paidDeposit(w, a, "CASH");
    const b = await plan(w, { resp: w.B.practitionerId });
    await paidDeposit(w, b, "TRANSFER");
    const g = await caja(w);
    expect(g.filter((x) => x.source === "manual").map((x) => ({ p: x.practitionerId, m: x.method, c: x.amountCents })).sort((x, y) => x.c - y.c)).toEqual([
      { p: w.T.practitionerId, m: "CASH", c: $(15_000) },
      { p: w.B.practitionerId, m: "TRANSFER", c: $(15_000) },
    ]);
    expect(sumOf(g, "online")).toBe(0);
    expect(await revenue(w)).toEqual({ manual: $(30_000), online: 0 });
    const r = await report(w);
    expect(sumOf(r, "manual", w.T.practitionerId)).toBe($(15_000));
    expect(sumOf(r, "manual", w.B.practitionerId)).toBe($(15_000));
    // Caja de un profesional (`own`): solo lo suyo.
    expect(sumOf(await caja(w, w.B.practitionerId), "manual")).toBe($(15_000));
  }, T_OUT);

  itFails("[CF6-PSM-$2] turno cubierto en parte por la seña y el resto en efectivo: la seña cuenta una vez ($20.000, no $25.000)", async () => {
    const w = await world();
    const p = await plan(w, { bookings: [{ when: "future" }, { when: "future" }] });
    const d = await paidDeposit(w, p);
    await alloc(w, p, d, p.bookingIds[0], CUOTA);
    await alloc(w, p, d, p.bookingIds[1], $(5_000));
    const b2 = await db.booking.findUniqueOrThrow({ where: { id: p.bookingIds[1] } });
    asUser(w.T.userId);
    expect(await setBookingCopagoPaid(b2.id, { paid: true, method: "CASH" }, b2.updatedAt.toISOString())).toMatchObject({ ok: true });
    asAnonymous();
    const g = await caja(w);
    expect(sumOf(g, "manual")).toBe($(20_000));
    expect(sumOf(g, "online")).toBe(0);
    expect((await revenue(w)).manual).toBe($(20_000));
    expect(sumOf(await report(w), "manual")).toBe($(20_000));
  }, T_OUT);

  itFails("[CF6-PSM-$3] «Anular cobro» de la seña la saca de Caja, Ingresos y Reportes", async () => {
    const w = await world();
    const p = await plan(w);
    const d = await paidDeposit(w, p);
    expect(sumOf(await caja(w), "manual")).toBe($(15_000));
    expect((await revenue(w)).manual).toBe($(15_000));
    expect(sumOf(await report(w), "manual")).toBe($(15_000));
    await uncollectSql(d);
    expect(sumOf(await caja(w), "manual")).toBe(0);
    expect((await revenue(w)).manual).toBe(0);
    expect(sumOf(await report(w), "manual")).toBe(0);
  }, T_OUT);

  itFails("[CF6-PSM-$4] huella: `\"PlanDeposit\"` solo en `manualPlanDepositCollectedItemsSql`; las 3 sentencias lo interpolan", () => {
    const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
    const fragment = read("lib/caja-collected-sql.ts");
    expect(fragment).toMatch(/export function manualPlanDepositCollectedItemsSql\(/);
    // La tabla aparece solo adentro del fragmento (entre su declaración y la siguiente `export`).
    const start = fragment.indexOf("export function manualPlanDepositCollectedItemsSql(");
    const next = fragment.indexOf("\nexport ", start + 1);
    const body = fragment.slice(start, next < 0 ? undefined : next);
    expect(body).toMatch(/"PlanDeposit"/);
    expect(fragment.replace(body, "")).not.toMatch(/"PlanDeposit"/);
    for (const consumer of ["lib/caja-internal.ts", "lib/dashboard.ts", "lib/reports/money-ledger-internal.ts"]) {
      const src = read(consumer);
      expect(src, consumer).toMatch(/import\s*\{[^}]*\bmanualPlanDepositCollectedItemsSql\b[^}]*\}\s*from\s*"@\/lib\/caja-collected-sql"/);
      expect(src, consumer).toMatch(/manualPlanDepositCollectedItemsSql\(/);
      expect(src, consumer).not.toMatch(/"PlanDeposit"/);
    }
    for (const f of readdirSync(path.join(process.cwd(), "lib/reports"))) {
      if (!/\.ts$/.test(f)) continue;
      expect(read(`lib/reports/${f}`), f).not.toMatch(/"PlanDeposit"/);
    }
  });

  itFails("[CF6-PSM-$5] paciente archivado: la seña sigue en Caja y sale de Reportes", async () => {
    const w = await world();
    const x = await addPatient(db, w.T);
    const p = await plan(w, { patientId: x });
    await paidDeposit(w, p);
    await db.patient.update({ where: { id: x }, data: { archivedAt: new Date() } });
    expect(sumOf(await caja(w), "manual")).toBe($(15_000));
    expect((await revenue(w)).manual).toBe($(15_000));
    expect(sumOf(await report(w), "manual")).toBe(0);
  }, T_OUT);

  itFails("[CF6-PSM-$6] la seña no entra al reparto `plan` de P5: el turno realizado de otro profesional no le suma nada", async () => {
    const w = await world();
    // Plan del Titular con la primera sesión atendida por B (P5) y ya realizada, cubierta entera por la seña.
    const p = await plan(w, { bookings: [{ pro: w.B.practitionerId, when: "past-completed" }, { when: "future" }] });
    const d = await paidDeposit(w, p);
    await alloc(w, p, d, p.bookingIds[0], CUOTA);
    await alloc(w, p, d, p.bookingIds[1], $(5_000));
    const g = await caja(w);
    expect(sumOf(g, undefined, w.B.practitionerId)).toBe(0);
    expect(sumOf(g, "manual", w.T.practitionerId)).toBe($(15_000));
    expect(sumOf(g)).toBe($(15_000));
    const r = await report(w);
    expect(sumOf(r, undefined, w.B.practitionerId)).toBe(0);
    expect(sumOf(r)).toBe($(15_000));
  }, T_OUT);
});
