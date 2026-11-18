/**
 * [AUS-$1..8] · BC3 (cargos por ausencia), suite escrita en W1 por AUS-T para que la implemente AUS-$ en W2
 * (`lib/caja-collected-sql.ts`, `lib/caja-internal.ts`, `lib/dashboard.ts`, `lib/reports/money-ledger-internal.ts`) y,
 * para (d), REP+S. Diseño: `wip-20/bc-design-aus.md` C-AUS5 (plata: el ingreso es la plata, una sola vez) y C-REP+.
 *
 * C-AUS5: un cargo cobrado A MANO (`BookingFee` PAID, `paidVia = MANUAL`) es plata nueva por `paidAt`, monto
 * `amountCents − depositAppliedCents`, fila = `BookingFee.practitionerId`, fuente `manual`, medio = `paymentMethod`, por
 * UN fragmento único de `lib/caja-collected-sql.ts` que interpolan Caja (`collectedLedgerInTx`), Ingresos
 * (`revenueAmountsInTx`, vía `getRevenue`) y Reportes (`reportCollectedLedgerInTx`, sin archivados). Por Mercado Pago ya
 * cuenta la rama online (el link del cargo es un `OnlineCharge` PAID); cubierto por lo pagado de antemano = 0 plata nueva.
 *
 * NACEN `it.fails`: hoy ninguna de las tres sentencias lee `BookingFee`, así que el cargo cobrado a mano no está en ningún
 * lado. Cada caso exige la plata del cargo a mano (además de lo que ya anda: MP y seña), así falla por esa razón y no
 * por otra. El integrador de W2 los da vuelta (`it.fails` → `it`); nunca se borran.
 *
 * Todo se siembra por SQL con el owner (reglas, cargos, cobros: molde `aus-mig`), en un consultorio nuevo por caso y en
 * el mes en curso (AR). Corre en los 3 roles (`test:integration`, `:owner`, `:service`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import type { CajaRosterEntry, CollectedGroup } from "@/lib/caja-types";
import { getRevenue } from "@/lib/dashboard";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { reportCollectedGroupsInTx } from "@/lib/reports/money-ledger-internal";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import { reportPeriodFor } from "@/lib/reports/report-period";
import type { ReportMoneyBlock, ReportScope } from "@/lib/reports/report-types";
import { asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  addRevenueShare,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const $ = (pesos: number) => pesos * 100;
/** Hoy en AR (UTC−3) como DayKey: el cargo se cobra «ahora», así que siempre cae en el mes en curso. */
const todayKey = () => new Date(Date.now() - 3 * HOUR).toISOString().slice(0, 10);

const sumOf = (gs: readonly CollectedGroup[], s?: CollectedGroup["source"], pid?: string) =>
  gs.filter((g) => (!s || g.source === s) && (!pid || g.practitionerId === pid)).reduce((a, g) => a + g.amountCents, 0);

type World = {
  T: EphemeralTenant;
  B: { userId: string; practitionerId: string };
  pat: string;
  ruleId: string;
  acc: string;
};

describe.skipIf(!RUN)("[AUS-$] el cargo por ausencia en Caja, Ingresos y Reportes (C-AUS5)", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  });

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  async function world(): Promise<World> {
    const T = await createEphemeralTenant(db);
    tenants.push(T);
    const B = await addPractitioner(db, T);
    const pat = await addPatient(db, T);
    const ruleId = `ausm$-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', 500000, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, NULL, $3)`,
      ruleId,
      T.tenantId,
      T.userId
    );
    // Cuenta del consultorio: cobra para cualquier profesional (la fila del cobro online es la del profesional del cargo).
    const acc = `ausm$-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false, ${randomBytes(16).toString("base64url")},
        false, 'ACTIVE'::"MpAccountStatus", ${T.userId}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    return { T, B, pat, ruleId, acc };
  }

  let slot = 0;
  /** Turno de hace unas horas, CONFIRMED; `close` lo pasa a NO_SHOW como un UPDATE viejo (el trigger estampa la hora). */
  async function booking(w: World, o: { practitionerId?: string; patientId?: string; close?: boolean } = {}) {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: w.T.tenantId,
        patientId: o.patientId ?? w.pat,
        practitionerId: o.practitionerId ?? w.T.practitionerId,
        serviceId: w.T.serviceId,
        scheduledFor: new Date(Date.now() - 2 * HOUR - slot * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    if (o.close !== false) await closeNoShow(b.id);
    return b.id;
  }
  const closeNoShow = (id: string) => db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, id);

  async function insertCharge(w: World, o: { bookingId?: string; feeId?: string; practitionerId: string; patientId?: string; amount: number }) {
    const id = `ausm$-oc-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt", "feeId")
       VALUES ($1, $2, 'LINK', $3::"OnlineChargeKind", 'ACTIVE', $4, $5, $6, $7, $8, 'ARS', 'Cobro', $9, $10,
               ${NOW_SQL} + interval '7 days', $11, ${NOW_SQL}, ${NOW_SQL}, $12)`,
      id,
      w.T.tenantId,
      o.bookingId ? "DEPOSIT" : "FREE",
      w.acc,
      o.practitionerId,
      o.patientId ?? w.pat,
      o.bookingId ?? null,
      o.amount,
      randomBytes(16).toString("base64url"),
      w.T.userId,
      `ausm$:${randomUUID()}`,
      o.feeId ?? null
    );
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW_SQL},
         "settledAt" = ${NOW_SQL}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id,
      String(70_000_000 + ++slot)
    );
    return id;
  }

  /** Cargo PENDING (o nacido PAID por lo pagado de antemano si `deposit = amount`). */
  async function insertFee(w: World, bookingId: string, o: { practitionerId?: string; patientId?: string; amount: number; deposit?: number }) {
    const id = `ausm$-fee-${uniqueSuffix()}`;
    const deposit = o.deposit ?? 0;
    const bornPaid = deposit > 0 && deposit === o.amount;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "paidAt", "paidVia", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, $8, $9, 'STAFF', $10, $11, ${bornPaid ? NOW_SQL : "NULL"}, $12, ${NOW_SQL})`,
      id,
      w.T.tenantId,
      bookingId,
      o.patientId ?? w.pat,
      o.practitionerId ?? w.T.practitionerId,
      w.ruleId,
      o.amount,
      deposit,
      bornPaid ? "PAID" : "PENDING",
      `fee:${randomUUID()}`,
      w.T.userId,
      bornPaid ? "DEPOSIT" : null
    );
    return id;
  }
  /** «Cobrar» a mano como lo deja AUS-FEE: PAID + MANUAL + medio + quién, `paidAt` = ahora. */
  const collect = (w: World, feeId: string, method: "CASH" | "TRANSFER" = "CASH") =>
    db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = $2::"BookingPaymentMethod",
         "collectedById" = $3, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      feeId,
      method,
      w.T.userId
    );
  /** «Anular cobro» (E11): PAID(MANUAL) → PENDING limpiando los 5 campos del cobro. */
  const uncollect = (feeId: string) =>
    db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PENDING', "paidAt" = NULL, "paidVia" = NULL, "paymentMethod" = NULL, "collectedById" = NULL,
         "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      feeId
    );
  /** Cargo cobrado por MP: link LINK FREE con `feeId`, PAID, y el cargo PAID(ONLINE) en la misma lógica del webhook. */
  async function paidOnline(w: World, bookingId: string, o: { practitionerId: string; amount: number }) {
    const feeId = await insertFee(w, bookingId, o);
    const chargeId = await insertCharge(w, { feeId, practitionerId: o.practitionerId, amount: o.amount });
    await db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'ONLINE', "paidChargeId" = $2, "updatedAt" = ${NOW_SQL}
        WHERE id = $1`,
      feeId,
      chargeId
    );
    return { feeId, chargeId };
  }
  /** Turno con seña PAID por MP y DESPUÉS cerrado NO_SHOW (lo pagado de antemano que consume el cargo). */
  async function withDeposit(w: World, depositCents: number, practitionerId = w.T.practitionerId) {
    const bookingId = await booking(w, { practitionerId, close: false });
    await insertCharge(w, { bookingId, practitionerId, amount: depositCents });
    await closeNoShow(bookingId);
    return bookingId;
  }

  const month = () => revenuePeriod("month", new Date());
  const period = () => reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, todayKey());
  const caja = (w: World, practitionerId: string | null = null) =>
    runWithRls(w.T.tenantId, (tx) => collectedGroupsInTx(tx, w.T.tenantId, month(), { includeInsurer: true, practitionerId }));
  const report = (w: World, practitionerId: string | null = null) =>
    runWithRls(w.T.tenantId, (tx) => reportCollectedGroupsInTx(tx, w.T.tenantId, month(), { includeInsurer: true, practitionerId }));
  async function revenue(w: World) {
    asUser(w.T.userId);
    const r = await getRevenue("month");
    if (!r.ok) throw new Error(r.error);
    return { manual: r.data.manualCents, online: r.data.mpCents };
  }
  const roster = (w: World): CajaRosterEntry[] => [
    { practitionerId: w.T.practitionerId, practitionerName: "A" },
    { practitionerId: w.B.practitionerId, practitionerName: "B" },
  ];
  async function moneyBlock(w: World, scope: Pick<ReportScope, "money" | "practitionerFilter">): Promise<ReportMoneyBlock> {
    const r = await loadReportMoneyBlock({ tenantId: w.T.tenantId, scope, period: period(), roster: roster(w) });
    if (r === null || !r.ok) throw new Error(`bloque (a): ${r === null ? "null" : r.reason}`);
    return r.data;
  }

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-$1] Caja = Ingresos = Reportes con un cargo a mano, uno por MP y uno cubierto por la seña (una sola vez)", async () => {
    const w = await world();
    const a = await insertFee(w, await booking(w), { amount: $(5_000) });
    await collect(w, a, "TRANSFER");
    await paidOnline(w, await booking(w, { practitionerId: w.B.practitionerId }), { practitionerId: w.B.practitionerId, amount: $(3_000) });
    const dep = await withDeposit(w, $(2_000));
    await insertFee(w, dep, { amount: $(2_000), deposit: $(2_000) }); // nace PAID(DEPOSIT): 0 plata nueva

    const g = await caja(w);
    expect({ manual: sumOf(g, "manual"), online: sumOf(g, "online") }).toEqual({ manual: $(5_000), online: $(3_000 + 2_000) });
    // El cargo a mano va a la fila del profesional del cargo, con su medio y el día de `paidAt`.
    expect(g.filter((x) => x.source === "manual")).toMatchObject([
      { practitionerId: w.T.practitionerId, method: "TRANSFER", dayKey: todayKey(), amountCents: $(5_000) },
    ]);
    expect(await revenue(w)).toEqual({ manual: sumOf(g, "manual"), online: sumOf(g, "online") });
    const r = await report(w);
    expect({ manual: sumOf(r, "manual"), online: sumOf(r, "online") }).toEqual({ manual: $(5_000), online: $(5_000) });
  });

  it("[AUS-$2] «Anular cobro» (PAID → PENDING) saca el cargo de Caja, Ingresos y Reportes", async () => {
    const w = await world();
    const f = await insertFee(w, await booking(w), { amount: $(5_000) });
    await collect(w, f);
    expect(sumOf(await caja(w), "manual")).toBe($(5_000));
    expect((await revenue(w)).manual).toBe($(5_000));
    expect(sumOf(await report(w), "manual")).toBe($(5_000));
    await uncollect(f);
    expect(sumOf(await caja(w), "manual")).toBe(0);
    expect((await revenue(w)).manual).toBe(0);
    expect(sumOf(await report(w), "manual")).toBe(0);
  });

  it("[AUS-$3] reparto por fuente: la regla `manual` reparte el cargo a mano; la `online` no lo toca (sin flag nuevo)", async () => {
    const w = await world();
    // B le da 50 % de lo MANUAL a A; lo online no se reparte.
    await addRevenueShare(db, w.T, {
      giverPractitionerId: w.B.practitionerId,
      receiverPractitionerId: w.T.practitionerId,
      shareBps: 5_000,
      appliesManual: true,
      appliesOnline: false,
      appliesInsurer: false,
      effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    });
    const f = await insertFee(w, await booking(w, { practitionerId: w.B.practitionerId }), { practitionerId: w.B.practitionerId, amount: $(4_000) });
    await collect(w, f);
    await paidOnline(w, await booking(w, { practitionerId: w.B.practitionerId }), { practitionerId: w.B.practitionerId, amount: $(3_000) });
    const m = await moneyBlock(w, { money: { kind: "tenant" }, practitionerFilter: null });
    const rowOf = (pid: string) => m.byPractitioner.find((x) => x.practitionerId === pid);
    expect(rowOf(w.B.practitionerId)).toMatchObject({ grossCents: $(7_000), givenCents: $(2_000) });
    expect(rowOf(w.T.practitionerId)).toMatchObject({ receivedCents: $(2_000) });
  });

  it("[AUS-$4] sin doble conteo con la seña: multa $5.000 con seña $2.000 cobrada → a mano entra solo la diferencia", async () => {
    const w = await world();
    const dep = await withDeposit(w, $(2_000));
    const f = await insertFee(w, dep, { amount: $(5_000), deposit: $(2_000) });
    await collect(w, f);
    const g = await caja(w);
    expect({ manual: sumOf(g, "manual"), online: sumOf(g, "online") }).toEqual({ manual: $(3_000), online: $(2_000) });
    expect(await revenue(w)).toEqual({ manual: $(3_000), online: $(2_000) });
    // Nunca toca el copago del turno (C-AUS5).
    expect(await db.booking.findUniqueOrThrow({ where: { id: dep }, select: { paymentStatus: true, copagoCents: true, copagoPaidAt: true } }))
      .toEqual({ paymentStatus: "UNPAID", copagoCents: null, copagoPaidAt: null });
  });

  it("[AUS-$5] profesional = lo suyo: Caja `own` y Reportes `own` cuentan solo los cargos de su fila", async () => {
    const w = await world();
    await collect(w, await insertFee(w, await booking(w), { amount: $(5_000) }));
    const fb = await insertFee(w, await booking(w, { practitionerId: w.B.practitionerId }), { practitionerId: w.B.practitionerId, amount: $(4_000) });
    await collect(w, fb);
    expect(sumOf(await caja(w, w.T.practitionerId), "manual")).toBe($(5_000));
    expect(sumOf(await caja(w, w.B.practitionerId), "manual")).toBe($(4_000));
    const own = await moneyBlock(w, { money: { kind: "own", practitionerId: w.B.practitionerId }, practitionerFilter: null });
    expect(own.byPractitioner).toMatchObject([{ practitionerId: w.B.practitionerId, bySource: { manual: $(4_000) } }]);
  });

  it("[AUS-$6] Secretaria sin montos: (d) cuenta los cargos pendientes pero sin centavos; Caja sin OS igual los cuenta", async () => {
    const w = await world();
    await insertFee(w, await booking(w), { amount: $(5_000) });
    const r = await loadReportReceivablesBlock({
      tenantId: w.T.tenantId,
      scope: { receivables: { kind: "tenant", practitionerId: null, amounts: false } },
      now: new Date(),
    });
    if (r === null || !r.ok) throw new Error(`bloque (d): ${r === null ? "null" : r.reason}`);
    expect(r.data).toMatchObject({ amounts: false, fees: { total: { count: 1, cents: null } } });
    // La caja de la Secretaria (`includeInsurer: false`, D-CF2-16) cuenta el cargo cobrado a mano.
    const f2 = await insertFee(w, await booking(w), { amount: $(1_000) });
    await collect(w, f2);
    const g = await runWithRls(w.T.tenantId, (tx) => collectedGroupsInTx(tx, w.T.tenantId, month(), { includeInsurer: false }));
    expect(sumOf(g, "manual")).toBe($(1_000));
  });

  it("[AUS-$7] huella del fragmento único: `BookingFee` vive en `caja-collected-sql.ts` y las 3 sentencias lo interpolan", () => {
    const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
    const fragment = read("lib/caja-collected-sql.ts");
    expect(fragment).toMatch(/"BookingFee"/);
    for (const consumer of ["lib/caja-internal.ts", "lib/dashboard.ts", "lib/reports/money-ledger-internal.ts"]) {
      const src = read(consumer);
      // Interpola un export del fragmento con «Fee» en el nombre; nunca copia la tabla a mano.
      expect(src, consumer).toMatch(/import\s*(type\s*)?\{[^}]*\b\w*Fee\w*\b[^}]*\}\s*from\s*"@\/lib\/caja-collected-sql"/);
      expect(src, consumer).not.toMatch(/"BookingFee"/);
      // CF6b (PSM-$, P0-17): la seña del plan a mano sigue el mismo molde (fragmento único, huella completa en `[CF6-PSM-$4]`).
      expect(src, consumer).toMatch(/import\s*\{[^}]*\bmanualPlanDepositCollectedItemsSql\b[^}]*\}\s*from\s*"@\/lib\/caja-collected-sql"/);
      expect(src, consumer).not.toMatch(/"PlanDeposit"/);
    }
  });

  it("[AUS-$8] archivados (DEC-REP): el cargo a mano de un paciente archivado sigue en Caja y sale de Reportes", async () => {
    const w = await world();
    const x = await addPatient(db, w.T);
    const f = await insertFee(w, await booking(w, { patientId: x }), { patientId: x, amount: $(5_000) });
    await collect(w, f);
    await db.patient.update({ where: { id: x }, data: { archivedAt: new Date() } });
    expect(sumOf(await caja(w), "manual")).toBe($(5_000));
    expect(sumOf(await report(w), "manual")).toBe(0);
    const m = await moneyBlock(w, { money: { kind: "tenant" }, practitionerFilter: null });
    expect(m.lines.inClinic).toBe(0);
  });
});
