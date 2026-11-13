/**
 * [REP-P1..P3] · BC1 Reportes · paridad de la plata (C-REP2: «Σ bloque (a) = `collectedGroupsInTx` = `revenueAmountsInTx`,
 * por consultorio y por profesional»). Sesión REP-T (W3). Enmienda DEC (13-nov, decisión 5 de Martin, sesión DEC-REP):
 * la paridad es contra esas sentencias RESTRINGIDAS a pacientes no archivados: acá = Caja / Ingresos − la plata del
 * archivado (un solo cobro a mano de A, `M.aArchived`), con literales. El detalle de todas las ramas está en
 * `rep-dec-archived.test.ts` ([DEC-REP1..6]). Corre en los 3 roles (`test:integration` = `kinesoft_app`
 * con RLS; `:owner` = BYPASSRLS, como prod; `:service`) y con TZ=UTC.
 *
 * Por qué otro archivo además de `rep-money.test.ts` (REP-Q1, W2): aquel mide el bloque contra el fixture de la Caja
 * de CF2, que NO tiene pagos del plan (PP-PLANPAY, M28). Acá el consultorio tiene las CUATRO familias de plata a la
 * vez, con montos a mano:
 *   - cobrado en el consultorio (efectivo y transferencia, y el RESTO de un turno con seña y de uno con asignación
 *     parcial del plan: el manual va neto de lo cobrado de antemano, helper único `lib/caja-collected-sql.ts`);
 *   - una seña online (`OnlineCharge` DEPOSIT PAID);
 *   - un pago del plan (`OnlineCharge` LINK FREE con `programId`, PAID) con dos asignaciones a turnos REALIZADOS (una
 *     que cubre el turno entero y una parcial), con los guards y triggers reales de M18/M28;
 *   - aranceles de obra social confirmados (`insurerPaidAt` × `fixedFeeCents` de la cobertura vigente);
 *   - una regla de reparto B → A (20 % sobre copagos y online) para que la liquidación no sea trivial;
 *   - y un paciente ARCHIVADO con un cobro (REV-W2-3 → decisión 5, ver [REP-P3]).
 *
 * Símbolos REALES: `loadReportMoneyBlock` (el bloque (a)), `collectedGroupsInTx` (Caja), `getRevenue` →
 * `revenueAmountsInTx` (el widget de Ingresos del Inicio, el único camino exportado a esa SQL) y `loadCajaPage` (la
 * página `/caja`, para las filas por profesional con el reparto). El alcance sale de `reportScopeFor` con las caps
 * reales del miembro. Se mockean la sesión, `next/cache` (setup) y el reloj (`Date`).
 *
 *   [REP-P1] Consultorio: líneas literales; Σ líneas = Σ `collectedGroupsInTx` = `revenueAmountsInTx` fuente por fuente
 *            (sin el archivado); el pago del plan cae en «Pagos online» y la seña en «Señas online»; filas por
 *            profesional = `/caja` Mes (sin el archivado).
 *   [REP-P2] Por profesional: `?pro` de la Titular = alcance `own` del Profesional = Ingresos del Profesional = sus
 *            grupos de Caja = `/caja` del Profesional; y para la Titular, `?pro` = sus grupos de Caja (sin el archivado).
 *   [REP-P3] Decisión 5 de Martin (13-nov; antes REV-W2-3, que la contaba): el bloque (a) NO cuenta la plata cobrada a un
 *            paciente que después se archivó, aunque Caja e Ingresos sí (hallazgo DEC-REP-1); la operación (bloque (b))
 *            tampoco cuenta su turno (C-REP4).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getRevenue } from "@/lib/dashboard";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import type { Capability } from "@/lib/capabilities";
import { collectedGroupsInTx, loadCajaPage } from "@/lib/caja-internal";
import type { CajaRosterEntry, CollectedGroup, PractitionerSettlement } from "@/lib/caja-types";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import type { ReportMoneyBlock, ReportPeriod, ReportScope } from "@/lib/reports/report-types";
import { createPlan, addPlanSession } from "@/tests/helpers/plan-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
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

/** Montos a mano (centavos). Cada uno distinto para que una fuga o un doble conteo se vea. */
const M = {
  aTransfer: 600_000, // A · transferencia 06/10
  aArchived: 200_000, // A · efectivo 12/10, paciente archivado después (REV-W2-3)
  bCash: 1_000_000, // B · efectivo 05/10
  planPayment: 1_000_000, // pago del plan (cuenta de B) 08/10 08:30
  planFull: 750_000, // asignación que cubre entero el turno 1 del plan
  planPartial: 250_000, // asignación parcial al turno 2 del plan (cuota $7.500)
  planQuota: 750_000,
  deposit: 150_000, // seña online de B (turno con copago $5.000)
  depositQuota: 500_000,
  fee: 450_000, // arancel de la OS vigente
  prevA: 100_000, // A · septiembre (el período anterior)
  foreign: 555_555, // el otro consultorio
} as const;

const EXPECTED = {
  A: { manual: M.aTransfer + M.aArchived, online: 0, insurer: M.fee },
  B: {
    // efectivo + resto del turno 2 del plan (cuota − asignado) + resto del turno con seña (cuota − seña)
    manual: M.bCash + (M.planQuota - M.planPartial) + (M.depositQuota - M.deposit),
    online: M.deposit + M.planPayment,
    insurer: M.fee,
  },
} as const;
const total = (s: { manual: number; online: number; insurer: number }) => s.manual + s.online + s.insurer;
const TENANT = {
  manual: EXPECTED.A.manual + EXPECTED.B.manual,
  online: EXPECTED.A.online + EXPECTED.B.online,
  insurer: EXPECTED.A.insurer + EXPECTED.B.insurer,
};
/**
 * Lo de Caja / Ingresos (que SIGUEN contando archivados) menos la plata del archivado: lo que muestra Reportes (decisión
 * 5). El archivado tiene un solo cobro, a mano, de A, en un turno propio: un grupo (A · manual · CASH · 12/10) de 1 cobro.
 */
const withoutArchived = <S extends { manual: number; online: number; insurer: number }>(s: S, isA: boolean): S =>
  isA ? { ...s, manual: s.manual - M.aArchived } : s;
const REPORT_TENANT = withoutArchived(TENANT, true);
const REPORT = { A: withoutArchived(EXPECTED.A, true), B: EXPECTED.B } as const;

const sumOf = (gs: readonly CollectedGroup[], s?: CollectedGroup["source"]) =>
  gs.filter((g) => !s || g.source === s).reduce((a, g) => a + g.amountCents, 0);
const bySource = (gs: readonly CollectedGroup[]) => ({
  manual: sumOf(gs, "manual"),
  online: sumOf(gs, "online"),
  insurer: sumOf(gs, "insurer"),
});
const linesBySource = (b: ReportMoneyBlock) => ({
  manual: b.lines.inClinic,
  online: b.lines.onlineDeposits + b.lines.onlinePayments,
  insurer: b.lines.insurer,
});

describe.skipIf(!RUN)("[REP-P] Reportes · paridad de la plata con Caja e Ingresos (C-REP2)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  let archivedPatient: string;
  let period: ReportPeriod;
  let teamIds: string[];

  /** Turno COMPLETED; `paid` = cobro a mano como `setBookingCopagoPaid` (PAID, fecha, medio y quién cobró). */
  async function booking(o: {
    pid: string;
    patientId: string;
    at: Date;
    copago?: number | null;
    paid?: { at: Date; method: "CASH" | "TRANSFER" };
    insurerPaidAt?: Date;
    programId?: string;
    sessionId?: string;
    tenant?: EphemeralTenant;
  }): Promise<string> {
    const t = o.tenant ?? T;
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId,
        practitionerId: o.pid,
        serviceId: t.serviceId,
        scheduledFor: o.at,
        durationMin: 45,
        status: "COMPLETED",
        idempotencyKey: randomUUID(),
        copagoCents: o.copago ?? null,
        programId: o.programId ?? null,
        sessionId: o.sessionId ?? null,
        insurerPaidAt: o.insurerPaidAt ?? null,
        ...(o.paid
          ? { paymentStatus: "PAID" as const, copagoPaidAt: o.paid.at, copagoPaymentMethod: o.paid.method, copagoCollectedById: t.userId }
          : {}),
      },
      select: { id: true },
    });
    return b.id;
  }

  async function markManual(bookingId: string, at: Date, method: "CASH" | "TRANSFER") {
    await db.booking.update({
      where: { id: bookingId },
      data: { paymentStatus: "PAID", copagoPaidAt: at, copagoPaymentMethod: method, copagoCollectedById: T.userId },
    });
  }

  let mpSeq = 0;
  /** ACTIVE → PAID con comprobante (molde `pay` de `caja-fixture.ts`): `approvedAt` = `settledAt` = `at`. */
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
    O = await createEphemeralTenant(db);
    A = { userId: T.userId, practitionerId: T.practitionerId };
    B = await addPractitioner(db, T, "PRACTITIONER");

    // Paciente con OS vigente (arancel) y paciente del plan (sin cobertura).
    const insurerId = await addInsurer(db, T, { name: `OS Paridad ${uniqueSuffix()}`, fixedFeeCents: M.fee });
    const p1 = await addPatient(db, T, { firstName: "Paridad", lastName: "Uno" });
    await db.coverage.create({ data: { patientId: p1, insurer: "OS Paridad", insurerId } });
    const pPlan = await addPatient(db, T, { firstName: "Paridad", lastName: "Plan" });
    archivedPatient = await addPatient(db, T, { firstName: "Paridad", lastName: "Archivada" });

    // Regla B → A 20 % sobre copagos y online (no OS), vigente desde agosto.
    await addRevenueShare(db, T, {
      giverPractitionerId: B.practitionerId,
      receiverPractitionerId: A.practitionerId,
      shareBps: 2000,
      appliesManual: true,
      appliesOnline: true,
      appliesInsurer: false,
      effectiveFrom: ar("2026-08-01T00:00:00"),
    });

    // Cuenta MP ACTIVE de B (la exige `online_charge_guard` para insertar cargas).
    const mpAccountId = `rept-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${mpAccountId}, ${T.tenantId}, ${B.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '987654321', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId}, now() AT TIME ZONE 'UTC',
        now() AT TIME ZONE 'UTC')`;

    // ── Cobrado en el consultorio
    await booking({ pid: B.practitionerId, patientId: p1, at: ar("2026-10-05T09:00:00"), copago: M.bCash, paid: { at: ar("2026-10-05T10:00:00"), method: "CASH" } });
    await booking({ pid: A.practitionerId, patientId: p1, at: ar("2026-10-06T09:00:00"), copago: M.aTransfer, paid: { at: ar("2026-10-06T10:00:00"), method: "TRANSFER" } });
    // REV-W2-3: cobrado y DESPUÉS el paciente se archiva.
    await booking({ pid: A.practitionerId, patientId: archivedPatient, at: ar("2026-10-12T09:00:00"), copago: M.aArchived, paid: { at: ar("2026-10-12T10:00:00"), method: "CASH" } });
    await db.patient.update({ where: { id: archivedPatient }, data: { archivedAt: ar("2026-10-16T10:00:00") } });
    // Septiembre (el anterior) y el otro consultorio.
    await booking({ pid: A.practitionerId, patientId: p1, at: ar("2026-09-15T09:00:00"), copago: M.prevA, paid: { at: ar("2026-09-15T10:00:00"), method: "CASH" } });
    const po = await addPatient(db, O);
    await booking({ tenant: O, pid: O.practitionerId, patientId: po, at: ar("2026-10-05T11:00:00"), copago: M.foreign, paid: { at: ar("2026-10-05T12:00:00"), method: "CASH" } });

    // ── Seña online de B: se paga antes del cobro a mano del resto (el manual va neto).
    const withDeposit = await booking({ pid: B.practitionerId, patientId: p1, at: ar("2026-10-10T09:00:00"), copago: M.depositQuota });
    const depositId = `rept-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${depositId}, ${T.tenantId}, 'TURNERO'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${mpAccountId}, ${B.practitionerId}, ${p1}, ${withDeposit},
        ${M.deposit}, 'ARS', (now() AT TIME ZONE 'UTC') + interval '1 day', ${`rept:${randomUUID()}`},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await pay(depositId, ar("2026-10-10T08:00:00"));
    await markManual(withDeposit, ar("2026-10-10T10:00:00"), "TRANSFER");

    // ── Pago del plan (responsable B, su cuenta) con dos asignaciones a turnos realizados.
    const plan = await createPlan(db, T, { patientId: pPlan, practitionerId: B.practitionerId, sessionPractitionerId: B.practitionerId, sessions: 0, totalSessions: 2 });
    const s1 = await addPlanSession(db, plan.programId, { index: 1, practitionerId: B.practitionerId, scheduledFor: ar("2026-10-08T10:00:00") });
    const s2 = await addPlanSession(db, plan.programId, { index: 2, practitionerId: B.practitionerId, scheduledFor: ar("2026-10-09T10:00:00") });
    const full = await booking({ pid: B.practitionerId, patientId: pPlan, at: ar("2026-10-08T10:00:00"), copago: M.planQuota, programId: plan.programId, sessionId: s1 });
    const partial = await booking({ pid: B.practitionerId, patientId: pPlan, at: ar("2026-10-09T10:00:00"), copago: M.planQuota, programId: plan.programId, sessionId: s2 });
    const planChargeId = `rept-plan-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
        "bookingId", "programId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt",
        "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${planChargeId}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${mpAccountId}, ${B.practitionerId}, ${pPlan}, NULL, ${plan.programId},
        ${M.planPayment}, 'ARS', 'Saldo del plan', ${randomBytes(16).toString("base64url")}, ${T.userId},
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`plan:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await pay(planChargeId, ar("2026-10-08T08:30:00"));
    // Asignaciones como las escribe el webhook (PLANPAY-a), con la fecha del pago: antes del cobro a mano del resto.
    const allocatedAt = ar("2026-10-08T08:31:00");
    for (const [bookingId, cents] of [
      [full, M.planFull],
      [partial, M.planPartial],
    ] as const) {
      await db.$executeRaw`
        INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "chargeId", "programId", "patientId", "bookingId", cents,
          "createdByUserId", "createdAt")
        VALUES (${`rept-al-${uniqueSuffix()}`}, ${T.tenantId}, ${planChargeId}, ${plan.programId}, ${pPlan}, ${bookingId},
          ${cents}, NULL, (${allocatedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'))`;
    }
    // El turno cubierto entero queda pagado TOTAL online (medio MP sin quién cobró: no es manual); el parcial se
    // completa en efectivo al día siguiente (el manual cuenta solo el resto).
    await db.booking.update({
      where: { id: full },
      data: { paymentStatus: "PAID", copagoPaidAt: allocatedAt, copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null },
    });
    await markManual(partial, ar("2026-10-09T11:00:00"), "CASH");

    // ── Aranceles de OS confirmados (A y B, mismo paciente con cobertura).
    await booking({ pid: A.practitionerId, patientId: p1, at: ar("2026-10-07T09:00:00"), insurerPaidAt: ar("2026-10-14T09:00:00") });
    await booking({ pid: B.practitionerId, patientId: p1, at: ar("2026-10-07T11:00:00"), insurerPaidAt: ar("2026-10-14T09:30:00") });

    teamIds = [A.practitionerId, B.practitionerId];
    period = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, TODAY);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    asAnonymous();
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  const roster = (): CajaRosterEntry[] => [
    { practitionerId: A.practitionerId, practitionerName: "A" },
    { practitionerId: B.practitionerId, practitionerName: "B" },
  ];

  async function scopeOf(userId: string, pro: string | null = null): Promise<ReportScope> {
    asUser(userId);
    const actor = await getActor();
    const caps: ReadonlySet<Capability> = await memberCapabilitiesForActor(actor);
    return reportScopeFor({ caps, practitionerId: actor.practitionerId, support: !!actor.support }, { requestedPro: pro, teamPractitionerIds: teamIds });
  }

  async function money(scope: ReportScope): Promise<ReportMoneyBlock> {
    const r = await loadReportMoneyBlock({ tenantId: T.tenantId, scope, period, roster: roster() });
    if (r === null || !r.ok) throw new Error(`bloque (a): ${r === null ? "null" : r.reason}`);
    return r.data;
  }

  const cajaGroups = () => runWithRls(T.tenantId, (tx) => collectedGroupsInTx(tx, T.tenantId, period, { includeInsurer: true }));

  async function revenueAs(userId: string) {
    asUser(userId);
    const rev = await getRevenue("month");
    if (!rev.ok) throw new Error(rev.error);
    return { manual: rev.data.manualCents, online: rev.data.mpCents, insurer: rev.data.insurerCents };
  }

  async function cajaPageAs(userId: string) {
    asUser(userId);
    const actor = await getActor();
    const page = await loadCajaPage(actor, await memberCapabilitiesForActor(actor), { vista: "mes", mes: "2026-10" });
    if (!page) throw new Error("sin /caja");
    return page;
  }

  /** Lo comparable de una fila: el bloque (a) renombra los campos de la liquidación de Caja, no los recalcula. */
  const reportRow = (r: ReportMoneyBlock["byPractitioner"][number]) => ({
    practitionerId: r.practitionerId,
    bySource: r.bySource,
    gross: r.grossCents,
    given: r.givenCents,
    received: r.receivedCents,
    net: r.netCents,
    count: r.count,
  });
  const cajaRow = (r: PractitionerSettlement) => ({
    practitionerId: r.practitionerId,
    bySource: r.bySource,
    gross: r.gross,
    given: r.given,
    received: r.received,
    net: r.net,
    count: r.count,
  });

  it("[REP-P1] consultorio: Σ líneas = Σ collectedGroupsInTx = revenueAmountsInTx, con manual, seña, plan y OS", async () => {
    const scope = await scopeOf(T.userId);
    expect(scope.money.kind).toBe("tenant");
    const b = await money(scope);
    // Literales a mano: la seña en «Señas online», el pago del plan en «Pagos online».
    expect(b.lines).toEqual({ onlineDeposits: M.deposit, onlinePayments: M.planPayment, inClinic: REPORT_TENANT.manual, insurer: TENANT.insurer });
    expect(b.total).toMatchObject({ current: total(REPORT_TENANT), previous: M.prevA });
    // C-REP2 enmendado, fuente por fuente: = Caja = Ingresos del Inicio, sin el archivado.
    const groups = await cajaGroups();
    expect(linesBySource(b)).toEqual(withoutArchived(bySource(groups), true));
    expect(linesBySource(b)).toEqual(withoutArchived(await revenueAs(T.userId), true));
    expect(b.total.current).toBe(sumOf(groups) - M.aArchived);
    // El pago del plan está UNA vez (no se suman además las asignaciones) y como pago del plan en Caja.
    expect(groups.filter((g) => g.planPayment).reduce((a, g) => a + g.amountCents, 0)).toBe(M.planPayment);
    // Filas por profesional (bruto, reparto y neto) = `/caja` Mes de la Titular, tal cual.
    const caja = await cajaPageAs(T.userId);
    // (El orden es el de los nombres de cada roster; acá se compara por id.)
    const byId = <R extends { practitionerId: string }>(rs: R[]) => [...rs].sort((x, y) => x.practitionerId.localeCompare(y.practitionerId));
    // La fila de A de Caja sin el cobro del archivado (un grupo de 1 cobro, sin reparto: la regla es B → A).
    const cajaRows = byId(
      caja.settlement.rows
        .filter((r) => teamIds.includes(r.practitionerId))
        .map(cajaRow)
        .map((r) =>
          r.practitionerId === A.practitionerId
            ? {
                ...r,
                bySource: { ...r.bySource, manual: r.bySource.manual - M.aArchived },
                gross: r.gross - M.aArchived,
                net: r.net - M.aArchived,
                count: r.count - 1,
              }
            : r
        )
    );
    expect(byId(b.byPractitioner.map(reportRow))).toEqual(cajaRows);
    // Y no es trivial (a mano): B destina 20 % de copagos + seña ($18.500 + $1.500) y 20 % de lo que el plan le pagó por
    // turnos que atendió ($10.000, P5-e, con su regla sobre `online`); el pago del plan en sí no lleva regla.
    const rowB = b.byPractitioner.find((r) => r.practitionerId === B.practitionerId)!;
    expect(rowB.givenCents).toBe(0.2 * (EXPECTED.B.manual + M.deposit) + 0.2 * (M.planFull + M.planPartial));
    expect(rowB.grossCents).toBe(total(EXPECTED.B));
    expect(b.byPractitioner.find((r) => r.practitionerId === A.practitionerId)!.grossCents).toBe(total(REPORT.A));
  });

  it("[REP-P2] por profesional: ?pro de la Titular = own del Profesional = Ingresos = sus grupos de Caja = /caja", async () => {
    const groups = await cajaGroups();
    for (const [label, p, exp] of [
      ["A", A, REPORT.A],
      ["B", B, REPORT.B],
    ] as const) {
      const mine = groups.filter((g) => g.practitionerId === p.practitionerId);
      const filtered = await money(await scopeOf(T.userId, p.practitionerId));
      expect([label, linesBySource(filtered)]).toEqual([label, exp]);
      expect([label, linesBySource(filtered)]).toEqual([label, withoutArchived(bySource(mine), p === A)]);
      expect([label, filtered.total.current]).toEqual([label, total(exp)]);
      expect([label, filtered.byPractitioner.map((r) => r.practitionerId)]).toEqual([label, [p.practitionerId]]);
    }

    // El Profesional (own): lo mismo que la Titular filtrando por él, = su Ingresos y = su `/caja`.
    const scope = await scopeOf(B.userId);
    expect(scope.money).toEqual({ kind: "own", practitionerId: B.practitionerId });
    const own = await money(scope);
    const filteredB = await money(await scopeOf(T.userId, B.practitionerId));
    expect({ ...own, scope: "tenant" }).toEqual(filteredB);
    expect(own.lines).toEqual({ onlineDeposits: M.deposit, onlinePayments: M.planPayment, inClinic: EXPECTED.B.manual, insurer: EXPECTED.B.insurer });
    expect(linesBySource(own)).toEqual(await revenueAs(B.userId));
    const caja = await cajaPageAs(B.userId);
    expect(own.byPractitioner.map(reportRow)).toEqual(caja.settlement.rows.map(cajaRow));
  });

  it("[REP-P3] decisión 5: la plata de un paciente archivado NO cuenta en (a) (Caja e Ingresos sí); su turno no cuenta en (b)", async () => {
    const scope = await scopeOf(T.userId);
    const b = await money(scope);
    const groups = await cajaGroups();
    // Los $2.000 del archivado NO están en «Cobrado en el consultorio» de A; en Caja y en Ingresos siguen (DEC-REP-1).
    expect(b.lines.inClinic).toBe(TENANT.manual - M.aArchived);
    expect(b.byPractitioner.find((r) => r.practitionerId === A.practitionerId)!.bySource.manual).toBe(M.aTransfer);
    expect(sumOf(groups.filter((g) => g.practitionerId === A.practitionerId), "manual")).toBe(M.aTransfer + M.aArchived);
    expect((await revenueAs(T.userId)).manual).toBe(TENANT.manual);
    // Operación (C-REP4): el turno del archivado NO está entre los realizados del bloque (b).
    const ops = await loadReportBookingsBlock({ tenantId: T.tenantId, scope, period, now: NOW, roster: roster() });
    if (!ops.ok) throw new Error(ops.reason);
    // Realizados de octubre sin el archivado: B efectivo, A transferencia, seña, 2 del plan, 2 de OS = 7.
    expect(ops.data.totals.done).toBe(7);
    const rowA = ops.data.byPractitioner.find((r) => r.practitionerId === A.practitionerId)!;
    expect(rowA.counts.done).toBe(2); // transferencia + OS; el del archivado no
  });
});
