/**
 * [DEC-REP1..6] · DEC (13-nov), decisión 5 de Martin: «la plata de pacientes archivados SALE de Reportes». Sesión
 * DEC-REP. Corre en los 3 roles (`test:integration` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS, como prod;
 * `:service`) y con TZ=UTC.
 *
 * Enmienda de C-REP2: Σ bloque (a) = `collectedGroupsInTx` / `revenueAmountsInTx` RESTRINGIDOS a pacientes no
 * archivados (`archivedAt IS NULL`, también «Import deshecho»); los cobros sin paciente (invitado de la recepción) siguen
 * contando. La versión restringida vive en `lib/reports/money-ledger-internal.ts` (Caja e Inicio no se tocan y SIGUEN
 * contando archivados: hallazgo DEC-REP-1 para el cierre del Bloque C).
 *
 * El consultorio tiene, en octubre (el período) y septiembre (el anterior), plata de pacientes ACTIVOS, de un invitado
 * y de DOS archivados (X a mano, Z por «Import deshecho»), en TODAS las ramas de la caja: cobro a mano, seña online con
 * el resto a mano, pago legado (`Payment`), pago del plan con una asignación realizada (reparto P5-e y «por realizar»)
 * y arancel de obra social; y deudas (copago pendiente y sesión de OS sin liquidar) de activos y de archivados.
 *
 *   [DEC-REP1] Antes de archivar, la versión restringida = la de Caja, sentencia por sentencia (grupos + plan, consultorio
 *              y por profesional, período y anterior): el cinturón contra que la copia se desvíe de Caja.
 *   [DEC-REP2] Archivados: el bloque (a) del consultorio pierde EXACTAMENTE la plata de X y Z (literales a mano, también
 *              del anterior) y la del invitado sigue; Caja (`collectedGroupsInTx`) no cambia (sigue contándolos).
 *   [DEC-REP3] Reparto: lo que B destinaba a A por cobros y asignaciones del plan de archivados ya no se destina; filas
 *              por profesional y medios con literales.
 *   [DEC-REP4] Por profesional: `own` de B y `?pro` de A, sin los archivados.
 *   [DEC-REP5] Por cobrar (d): el copago pendiente de X y la sesión de OS sin liquidar de Z contaban y ya no.
 *   [DEC-REP6] Un archivado RESTAURADO vuelve a contar (la regla es el estado de hoy, no una foto).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { collectedGroupsInTx, collectedLedgerInTx, type CollectedLedger } from "@/lib/caja-internal";
import type { CajaRosterEntry, CollectedGroup } from "@/lib/caja-types";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportCollectedLedgerInTx } from "@/lib/reports/money-ledger-internal";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import type { ReportMoneyBlock, ReportPeriod, ReportReceivablesBlock, ReportScope } from "@/lib/reports/report-types";
import { createPlan, addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addInsurer,
  addPatient,
  addPractitioner,
  addRevenueShare,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const NOW = ar("2026-10-20T18:00:00");
const TODAY = "2026-10-20";

/** Montos a mano (centavos), todos distintos para que una fuga o un doble conteo se vean. */
const M = {
  // Activos
  aTransfer: 600_000, // A · p1 · transferencia 06/10
  bCash: 1_000_000, // B · p1 · efectivo 05/10
  guest: 70_000, // A · invitado sin ficha · efectivo 07/10 (sigue contando)
  fee: 450_000, // arancel de la OS
  prevActive: 100_000, // A · p1 · septiembre
  owedActive: 210_000, // copago pendiente de p1 (16/10)
  // Archivados
  xCash: 200_000, // A · X · efectivo 12/10
  xDeposit: 150_000, // B · X · seña online 10/10
  xQuota: 500_000, // cuota del turno con seña (el resto a mano: 350.000)
  xLegacy: 80_000, // B · X · `Payment` legado PAID 11/10
  xPlan: 1_000_000, // B · X · pago del plan 08/10
  xPlanAlloc: 750_000, // asignación a un turno realizado de B (08/10)
  prevX: 90_000, // A · X · septiembre
  owedX: 330_000, // copago pendiente de X (15/10)
} as const;
const X_REST = M.xQuota - M.xDeposit;

const scopeTenant = (pro: string | null = null): Pick<ReportScope, "money" | "practitionerFilter"> => ({
  money: { kind: "tenant" },
  practitionerFilter: pro,
});
const scopeOwn = (pid: string): Pick<ReportScope, "money" | "practitionerFilter"> => ({
  money: { kind: "own", practitionerId: pid },
  practitionerFilter: null,
});

const sumOf = (gs: readonly CollectedGroup[], s?: CollectedGroup["source"]) =>
  gs.filter((g) => !s || g.source === s).reduce((a, g) => a + g.amountCents, 0);

describe.skipIf(!RUN)("[DEC-REP] Reportes · la plata de pacientes archivados sale de (a) y (d) (decisión 5)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  let X: string;
  let Z: string;
  let period: ReportPeriod;
  /** Lo que daban Reportes y Caja ANTES de archivar (se toma en `beforeAll`). */
  let before: {
    money: ReportMoneyBlock;
    receivables: ReportReceivablesBlock;
    cajaGroups: CollectedGroup[];
    drift: Array<{ label: string; report: CollectedLedger; caja: CollectedLedger }>;
  };

  const roster = (): CajaRosterEntry[] => [
    { practitionerId: A.practitionerId, practitionerName: "A" },
    { practitionerId: B.practitionerId, practitionerName: "B" },
  ];

  async function money(scope: Pick<ReportScope, "money" | "practitionerFilter">): Promise<ReportMoneyBlock> {
    const r = await loadReportMoneyBlock({ tenantId: T.tenantId, scope, period, roster: roster() });
    if (r === null || !r.ok) throw new Error(`bloque (a): ${r === null ? "null" : r.reason}`);
    return r.data;
  }

  async function receivables(): Promise<ReportReceivablesBlock> {
    const r = await loadReportReceivablesBlock({
      tenantId: T.tenantId,
      scope: { receivables: { kind: "tenant", practitionerId: null, amounts: true } },
      now: NOW,
    });
    if (r === null || !r.ok) throw new Error(`bloque (d): ${r === null ? "null" : r.reason}`);
    return r.data;
  }

  const cajaGroups = () => runWithRls(T.tenantId, (tx) => collectedGroupsInTx(tx, T.tenantId, period, { includeInsurer: true }));

  /** Las dos versiones de la sentencia, en las combinaciones que usa el bloque (a). */
  async function driftPairs() {
    const out: Array<{ label: string; report: CollectedLedger; caja: CollectedLedger }> = [];
    for (const [label, range] of [
      ["período", period],
      ["anterior", period.previous],
    ] as const) {
      for (const pid of [null, A.practitionerId, B.practitionerId]) {
        const opts = { includeInsurer: true, practitionerId: pid };
        const [report, caja] = await runWithRls(T.tenantId, async (tx) => [
          await reportCollectedLedgerInTx(tx, T.tenantId, range, opts),
          await collectedLedgerInTx(tx, T.tenantId, range, opts),
        ]);
        out.push({ label: `${label} · ${pid ?? "consultorio"}`, report, caja });
      }
    }
    return out;
  }

  async function booking(o: {
    pid: string;
    patientId: string | null;
    at: Date;
    copago?: number | null;
    paid?: { at: Date; method: "CASH" | "TRANSFER" };
    paymentStatus?: "PAID";
    insurerPaidAt?: Date;
    programId?: string;
    sessionId?: string;
  }): Promise<string> {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: o.patientId,
        practitionerId: o.pid,
        serviceId: T.serviceId,
        scheduledFor: o.at,
        durationMin: 45,
        status: "COMPLETED",
        idempotencyKey: randomUUID(),
        copagoCents: o.copago ?? null,
        programId: o.programId ?? null,
        sessionId: o.sessionId ?? null,
        insurerPaidAt: o.insurerPaidAt ?? null,
        ...(o.paymentStatus ? { paymentStatus: o.paymentStatus } : {}),
        ...(o.paid
          ? { paymentStatus: "PAID" as const, copagoPaidAt: o.paid.at, copagoPaymentMethod: o.paid.method, copagoCollectedById: T.userId }
          : {}),
      },
      select: { id: true },
    });
    return b.id;
  }

  let mpSeq = 0;
  /** ACTIVE → PAID con comprobante (molde de `rep-parity`): `approvedAt` = `settledAt` = `at`. */
  async function pay(chargeId: string, at: Date) {
    const iso = at.toISOString();
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpPaymentId" = ${`${Date.now()}${++mpSeq}`},
        "mpStatus" = 'approved', "paidAmountCents" = "amountCents",
        "approvedAt" = (${iso}::timestamptz AT TIME ZONE 'UTC'), "settledAt" = (${iso}::timestamptz AT TIME ZONE 'UTC'),
        "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
        "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${chargeId}`;
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    A = { userId: T.userId, practitionerId: T.practitionerId };
    B = await addPractitioner(db, T, "PRACTITIONER");
    period = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, TODAY);

    const insurerId = await addInsurer(db, T, { name: `OS DEC ${uniqueSuffix()}`, fixedFeeCents: M.fee });
    const p1 = await addPatient(db, T, { firstName: "Activa", lastName: "Uno" }); // sin cobertura
    const pOS = await addPatient(db, T, { firstName: "Activa", lastName: "OS" });
    await db.coverage.create({ data: { patientId: pOS, insurer: "OS DEC", insurerId } });
    X = await addPatient(db, T, { firstName: "Archivada", lastName: "Mano" }); // sin cobertura
    Z = await addPatient(db, T, { firstName: "Archivada", lastName: "Import" });
    await db.coverage.create({ data: { patientId: Z, insurer: "OS DEC", insurerId } });

    // Regla B → A 20 % sobre copagos y online (no OS).
    await addRevenueShare(db, T, {
      giverPractitionerId: B.practitionerId,
      receiverPractitionerId: A.practitionerId,
      shareBps: 2000,
      appliesManual: true,
      appliesOnline: true,
      appliesInsurer: false,
      effectiveFrom: ar("2026-08-01T00:00:00"),
    });
    const mpAccountId = `decrep-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${mpAccountId}, ${T.tenantId}, ${B.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '987654322', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId}, now() AT TIME ZONE 'UTC',
        now() AT TIME ZONE 'UTC')`;

    // ── Activos (y el invitado)
    await booking({ pid: B.practitionerId, patientId: p1, at: ar("2026-10-05T09:00:00"), copago: M.bCash, paid: { at: ar("2026-10-05T10:00:00"), method: "CASH" } });
    await booking({ pid: A.practitionerId, patientId: p1, at: ar("2026-10-06T09:00:00"), copago: M.aTransfer, paid: { at: ar("2026-10-06T10:00:00"), method: "TRANSFER" } });
    await booking({ pid: A.practitionerId, patientId: null, at: ar("2026-10-07T15:00:00"), copago: M.guest, paid: { at: ar("2026-10-07T16:00:00"), method: "CASH" } });
    // OS confirmada de pOS (copago 0: «Lo paga la obra social», F2) y una sesión de OS sin liquidar.
    await booking({ pid: A.practitionerId, patientId: pOS, at: ar("2026-10-07T09:00:00"), copago: 0, insurerPaidAt: ar("2026-10-14T09:00:00") });
    await booking({ pid: A.practitionerId, patientId: pOS, at: ar("2026-10-17T09:00:00"), copago: 0 });
    await booking({ pid: A.practitionerId, patientId: p1, at: ar("2026-09-15T09:00:00"), copago: M.prevActive, paid: { at: ar("2026-09-15T10:00:00"), method: "CASH" } });
    await booking({ pid: A.practitionerId, patientId: p1, at: ar("2026-10-16T09:00:00"), copago: M.owedActive }); // se debe

    // ── X (se archiva a mano): todas las ramas de la caja + una deuda.
    await booking({ pid: A.practitionerId, patientId: X, at: ar("2026-10-12T09:00:00"), copago: M.xCash, paid: { at: ar("2026-10-12T10:00:00"), method: "CASH" } });
    await booking({ pid: A.practitionerId, patientId: X, at: ar("2026-09-16T09:00:00"), copago: M.prevX, paid: { at: ar("2026-09-16T10:00:00"), method: "CASH" } });
    await booking({ pid: A.practitionerId, patientId: X, at: ar("2026-10-15T09:00:00"), copago: M.owedX }); // se debe
    // Seña online de B y el resto a mano.
    const withDeposit = await booking({ pid: B.practitionerId, patientId: X, at: ar("2026-10-10T09:00:00"), copago: M.xQuota });
    const depositId = `decrep-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${depositId}, ${T.tenantId}, 'TURNERO'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${mpAccountId}, ${B.practitionerId}, ${X}, ${withDeposit},
        ${M.xDeposit}, 'ARS', (now() AT TIME ZONE 'UTC') + interval '1 day', ${`decrep:${randomUUID()}`},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await pay(depositId, ar("2026-10-10T08:00:00"));
    await db.booking.update({
      where: { id: withDeposit },
      data: { paymentStatus: "PAID", copagoPaidAt: ar("2026-10-10T10:00:00"), copagoPaymentMethod: "TRANSFER", copagoCollectedById: T.userId },
    });
    // Pago legado (`Payment` PAID): el turno queda PAID sin cobro a mano.
    const legacy = await booking({ pid: B.practitionerId, patientId: X, at: ar("2026-10-11T09:00:00"), paymentStatus: "PAID" });
    await db.payment.create({
      data: { bookingId: legacy, status: "PAID", amountCents: M.xLegacy, createdAt: ar("2026-10-11T08:00:00") },
    });
    // Pago del plan de X (cuenta de B) con una asignación a un turno realizado de B.
    const plan = await createPlan(db, T, { patientId: X, practitionerId: B.practitionerId, sessionPractitionerId: B.practitionerId, sessions: 0, totalSessions: 2 });
    const s1 = await addPlanSession(db, plan.programId, { index: 1, practitionerId: B.practitionerId, scheduledFor: ar("2026-10-08T10:00:00") });
    const planBooking = await booking({ pid: B.practitionerId, patientId: X, at: ar("2026-10-08T10:00:00"), copago: M.xPlanAlloc, programId: plan.programId, sessionId: s1 });
    const planChargeId = `decrep-plan-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
        "bookingId", "programId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt",
        "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${planChargeId}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${mpAccountId}, ${B.practitionerId}, ${X}, NULL, ${plan.programId},
        ${M.xPlan}, 'ARS', 'Saldo del plan', ${randomBytes(16).toString("base64url")}, ${T.userId},
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`plan:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await pay(planChargeId, ar("2026-10-08T08:30:00"));
    const allocatedAt = ar("2026-10-08T08:31:00");
    await db.$executeRaw`
      INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "chargeId", "programId", "patientId", "bookingId", cents,
        "createdByUserId", "createdAt")
      VALUES (${`decrep-al-${uniqueSuffix()}`}, ${T.tenantId}, ${planChargeId}, ${plan.programId}, ${X}, ${planBooking},
        ${M.xPlanAlloc}, NULL, (${allocatedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'))`;
    await db.booking.update({
      where: { id: planBooking },
      data: { paymentStatus: "PAID", copagoPaidAt: allocatedAt, copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null },
    });

    // ── Z (se archiva por «Import deshecho»): arancel confirmado de B y una sesión de OS sin liquidar.
    await booking({ pid: B.practitionerId, patientId: Z, at: ar("2026-10-07T11:00:00"), copago: 0, insurerPaidAt: ar("2026-10-14T09:30:00") });
    await booking({ pid: B.practitionerId, patientId: Z, at: ar("2026-10-16T11:00:00"), copago: 0 });

    // Foto de ANTES (con el reloj del reporte: la antigüedad de (d) se cuenta contra NOW).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      before = {
        money: await money(scopeTenant()),
        receivables: await receivables(),
        cajaGroups: await cajaGroups(),
        drift: await driftPairs(),
      };
    } finally {
      vi.useRealTimers();
    }

    // Se archivan: X a mano, Z por «Import deshecho» (M30: `archivedReason` exige `archivedAt`).
    await db.patient.update({ where: { id: X }, data: { archivedAt: ar("2026-10-18T10:00:00") } });
    await db.patient.update({ where: { id: Z }, data: { archivedAt: ar("2026-10-18T10:05:00"), archivedReason: "import_undo" } });
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  it("[DEC-REP1] sin archivados, la versión restringida = la sentencia de Caja (grupos y plan, consultorio y por profesional)", () => {
    expect(before.drift).toHaveLength(6);
    for (const d of before.drift) expect([d.label, d.report]).toEqual([d.label, d.caja]);
    // Y el fixture no es trivial: están las 4 fuentes + el plan realizado + «por realizar».
    const all = before.drift[0].caja;
    expect(new Set(all.groups.map((g) => g.source))).toEqual(new Set(["manual", "online", "insurer"]));
    expect(all.plan.realized.map((r) => r.amountCents)).toEqual([M.xPlanAlloc]);
    expect(all.plan.pending.map((p) => p.endCents)).toEqual([M.xPlan - M.xPlanAlloc]);
    // Antes de archivar, el bloque (a) contaba a X y Z (= Caja).
    expect(before.money.total.current).toBe(sumOf(before.cajaGroups));
    expect(before.money.lines).toEqual({
      onlineDeposits: M.xDeposit,
      onlinePayments: M.xLegacy + M.xPlan,
      inClinic: M.aTransfer + M.bCash + M.guest + M.xCash + X_REST,
      insurer: 2 * M.fee,
    });
    expect(before.money.total.previous).toBe(M.prevActive + M.prevX);
  });

  it("[DEC-REP2] archivados: (a) pierde exactamente su plata (también del anterior); el invitado sigue; Caja no cambia", async () => {
    const b = await money(scopeTenant());
    expect(b.lines).toEqual({ onlineDeposits: 0, onlinePayments: 0, inClinic: M.aTransfer + M.bCash + M.guest, insurer: M.fee });
    expect(b.total).toMatchObject({ current: M.aTransfer + M.bCash + M.guest + M.fee, previous: M.prevActive });
    // La serie suma lo mismo que el total (ningún día con plata de archivados).
    expect(b.series.reduce((a, p) => a + p.value, 0)).toBe(b.total.current);
    expect(b.series.find((p) => p.key === "2026-10-12")?.value).toBe(0); // solo había el efectivo de X
    // Caja (y el Inicio, misma sentencia) SIGUE contando archivados: hallazgo DEC-REP-1 para el cierre del Bloque C.
    const caja = await cajaGroups();
    expect(sumOf(caja)).toBe(sumOf(before.cajaGroups));
    expect(sumOf(caja) - b.total.current).toBe(M.xCash + X_REST + M.xDeposit + M.xLegacy + M.xPlan + M.fee);
  });

  it("[DEC-REP3] reparto y medios: sin la plata de archivados (literales)", async () => {
    const b = await money(scopeTenant());
    const row = (pid: string) => b.byPractitioner.find((r) => r.practitionerId === pid)!;
    // Antes: B destinaba 20 % de copagos + online de X + 20 % de la asignación realizada del plan de X.
    const beforeB = before.money.byPractitioner.find((r) => r.practitionerId === B.practitionerId)!;
    expect(beforeB.givenCents).toBe(0.2 * (M.bCash + X_REST + M.xDeposit + M.xLegacy) + 0.2 * M.xPlanAlloc);
    // Ahora: solo el efectivo de p1.
    expect(row(B.practitionerId)).toMatchObject({
      bySource: { manual: M.bCash, online: 0, insurer: 0 },
      grossCents: M.bCash,
      givenCents: 0.2 * M.bCash,
      receivedCents: 0,
      netCents: 0.8 * M.bCash,
      count: 1,
    });
    expect(row(A.practitionerId)).toMatchObject({
      bySource: { manual: M.aTransfer + M.guest, online: 0, insurer: M.fee },
      grossCents: M.aTransfer + M.guest + M.fee,
      givenCents: 0,
      receivedCents: 0.2 * M.bCash,
      netCents: M.aTransfer + M.guest + M.fee + 0.2 * M.bCash,
      count: 3,
    });
    const methods = Object.fromEntries(b.methods.map((m) => [m.method, m.cents]));
    expect(methods).toEqual({ CASH: M.bCash + M.guest, TRANSFER: M.aTransfer });
  });

  it("[DEC-REP4] por profesional: own de B y ?pro de A, sin archivados", async () => {
    const own = await money(scopeOwn(B.practitionerId));
    expect(own.lines).toEqual({ onlineDeposits: 0, onlinePayments: 0, inClinic: M.bCash, insurer: 0 });
    expect(own.total).toMatchObject({ current: M.bCash, previous: 0 });
    expect(own.byPractitioner.map((r) => [r.practitionerId, r.netCents])).toEqual([[B.practitionerId, 0.8 * M.bCash]]);
    const proA = await money(scopeTenant(A.practitionerId));
    expect(proA.lines).toEqual({ onlineDeposits: 0, onlinePayments: 0, inClinic: M.aTransfer + M.guest, insurer: M.fee });
    expect(proA.total).toMatchObject({ current: M.aTransfer + M.guest + M.fee, previous: M.prevActive });
  });

  it("[DEC-REP5] por cobrar (d): el copago de X y la sesión de OS de Z contaban y ya no", async () => {
    expect(before.receivables.copagosTotal).toEqual({ count: 2, cents: M.owedActive + M.owedX });
    expect(before.receivables.insurerTotal).toEqual({ sessions: 2, cents: 2 * M.fee });
    const r = await receivables();
    expect(r.copagosTotal).toEqual({ count: 1, cents: M.owedActive });
    expect(r.insurerTotal).toEqual({ sessions: 1, cents: M.fee });
  });

  it("[DEC-REP6] un archivado restaurado vuelve a contar", async () => {
    await db.patient.update({ where: { id: X }, data: { archivedAt: null } });
    try {
      const b = await money(scopeTenant());
      expect(b.lines.inClinic).toBe(M.aTransfer + M.bCash + M.guest + M.xCash + X_REST);
      expect(b.lines.onlineDeposits).toBe(M.xDeposit);
      expect(b.lines.onlinePayments).toBe(M.xLegacy + M.xPlan);
      expect(b.lines.insurer).toBe(M.fee); // Z sigue archivado
    } finally {
      await db.patient.update({ where: { id: X }, data: { archivedAt: ar("2026-10-18T10:00:00") } });
    }
  });
});
