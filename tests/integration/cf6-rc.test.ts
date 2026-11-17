/**
 * [CF6-RC-S1..5] · CF6a · RC-S (W2): cargos por ausencia POR PROFESIONAL en Reportes (anexo B §B.7 de
 * `wip-20/cf6-design-psm.md`, C-RC1..C-RC4, default B20). Contra la base real con M33, en los 3 roles
 * (`test:integration` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS como prod; `:service`). Fixtures por SQL con el
 * owner, un consultorio efímero por caso, el mes en curso; la LECTURA pasa por los loaders reales (`@/lib/db` se cambia
 * por el que cuenta sentencias, nada del código bajo test se reemplaza).
 *
 * Contratos (literales):
 *   - C-RC1 (a): la columna `json` de la sentencia de señas devuelve por profesional generados, cobrados a mano, por MP y
 *     con la seña, y perdonados (conteo y centavos); fila = `BookingFee.practitionerId`; para MP, `onlineChargeRowSql`;
 *     +0 sentencias; total = Σ filas; es desglose, no suma a las líneas ni al total (C-REP2).
 *   - C-RC2 (b), parte server: los conteos por profesional de «Por profesional» (`ReportBookingsPractitionerRow.fees`).
 *   - C-RC3: el Profesional ve solo lo suyo; con `?pro`, esa fila; la Secretaria ve conteos de (b) y NUNCA montos de (a).
 *   - C-RC4: el Excel suma las mismas filas por profesional; `[REP-B1]` y `[REP-Q5]` no se mueven.
 *
 *   [CF6-RC-S1] Σ por profesional = total (en (a) y en (b)).
 *   [CF6-RC-S2] paridad (a) = Caja: total de (a) = Caja, y «Cargos cobrados» de cada fila = su plata en Caja.
 *   [CF6-RC-S3] el Profesional ve solo lo suyo; `?pro`, esa fila; la Secretaria, conteos de (b) y nada de (a).
 *   [CF6-RC-S4] presupuestos sin cambio: (a) en 1 tx y 4 sentencias (`SET LOCAL` + ledger + anterior + señas).
 *   [CF6-RC-S5] filas del Excel: las mismas por profesional, Σ = total por concepto; el Profesional, solo la suya.
 * Solo ids, conteos y centavos.
 */
import { vi, afterAll, beforeAll, describe, expect, it } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import type { CajaRosterEntry } from "@/lib/caja-types";
import { capabilitiesFor } from "@/lib/capabilities";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import type { ReportBookingsBlock, ReportFeeMoney, ReportMoneyBlock, ReportScope } from "@/lib/reports/report-types";
import { REPORT_FEE_MONEY_KEYS } from "@/lib/reports/report-types";
import { moneyFeeXlsxRows } from "@/lib/reports/xlsx-internal";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const $ = (pesos: number) => pesos * 100;
const todayKey = () => new Date(Date.now() - 3 * HOUR).toISOString().slice(0, 10);

type World = {
  T: EphemeralTenant;
  P1: string;
  P2: string;
  pat: string;
  ruleId: string;
  acc: string;
  roster: CajaRosterEntry[];
};

describe.skipIf(!RUN)("[CF6-RC-S] Reportes: cargos por ausencia por profesional (C-RC1..C-RC4)", () => {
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
    const P2 = (await addPractitioner(db, T)).practitionerId;
    const pat = await addPatient(db, T);
    const ruleId = `cf6rc-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', 500000, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, NULL, $3)`,
      ruleId,
      T.tenantId,
      T.userId
    );
    const acc = `cf6rc-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false, ${randomBytes(16).toString("base64url")},
        false, 'ACTIVE'::"MpAccountStatus", ${T.userId}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    const roster = [
      { practitionerId: T.practitionerId, practitionerName: "Ana" },
      { practitionerId: P2, practitionerName: "Bruno" },
    ];
    return { T, P1: T.practitionerId, P2, pat, ruleId, acc, roster };
  }

  let slot = 0;
  /** Cargo PENDING sobre un turno NO_SHOW nuevo (hace 2 h) del profesional `pid`. */
  async function fee(w: World, pid: string, amount: number, deposit = 0): Promise<string> {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: w.T.tenantId,
        patientId: w.pat,
        practitionerId: pid,
        serviceId: w.T.serviceId,
        scheduledFor: new Date(Date.now() - 2 * HOUR + slot * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, b.id);
    const id = `cf6rc-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, $8, 'PENDING', 'STAFF', $9, $10, ${NOW_SQL})`,
      id,
      w.T.tenantId,
      b.id,
      w.pat,
      pid,
      w.ruleId,
      amount,
      deposit,
      `fee:${randomUUID()}`,
      w.T.userId
    );
    return id;
  }
  const collect = (w: World, feeId: string) =>
    db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
         "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      feeId,
      w.T.userId
    );
  const waive = (w: World, feeId: string) =>
    db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'WAIVED', "waivedAt" = ${NOW_SQL}, "waivedByUserId" = $2, "waiveReason" = 'manual',
         "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      feeId,
      w.T.userId
    );
  /** Cobro por Mercado Pago: el LINK FREE con `feeId` (`practitionerId` = el del cargo, como lo crea la app) PAID. */
  async function payByMp(w: World, feeId: string, pid: string, amount: number) {
    const chargeId = `cf6rc-oc-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt", "feeId")
       VALUES ($1, $2, 'LINK', 'FREE', 'ACTIVE', $3, $4, $5, $6, 'ARS', 'Cargo por ausencia', $7, $8,
               now() + interval '7 days', $9, now(), now(), $10)`,
      chargeId,
      w.T.tenantId,
      w.acc,
      pid,
      w.pat,
      amount,
      randomBytes(16).toString("base64url"),
      w.T.userId,
      `fee:${feeId}:auto`,
      feeId
    );
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW_SQL},
         "settledAt" = ${NOW_SQL}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "updatedAt" = now() WHERE id = $1`,
      chargeId,
      String(Math.floor(Math.random() * 1e9))
    );
    await db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'ONLINE', "paidChargeId" = $2,
         "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      feeId,
      chargeId
    );
  }

  /**
   * El consultorio con cargos de los dos profesionales y SOLO plata de cargos (así la plata de cada fila en Caja es la de
   * sus cargos):
   *   Ana (P1):   5.000 a mano · 3.000 perdonado · 2.000 pendiente · 4.000 con 1.000 de seña y el resto (3.000) a mano.
   *   Bruno (P2): 4.000 a mano · 2.500 por MP.
   */
  async function seeded(): Promise<World> {
    const w = await world();
    await collect(w, await fee(w, w.P1, $(5_000)));
    await waive(w, await fee(w, w.P1, $(3_000)));
    await fee(w, w.P1, $(2_000));
    await collect(w, await fee(w, w.P1, $(4_000), $(1_000)));
    await collect(w, await fee(w, w.P2, $(4_000)));
    await payByMp(w, await fee(w, w.P2, $(2_500)), w.P2, $(2_500));
    return w;
  }

  const period = () => reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, todayKey());
  type MoneyScope = Pick<ReportScope, "money" | "practitionerFilter">;
  async function moneyBlock(w: World, scope: MoneyScope = { money: { kind: "tenant" }, practitionerFilter: null }): Promise<ReportMoneyBlock> {
    const r = await loadReportMoneyBlock({ tenantId: w.T.tenantId, scope, period: period(), roster: w.roster });
    if (r === null || !r.ok) throw new Error(`bloque (a): ${r === null ? "null" : r.reason}`);
    return r.data;
  }
  async function bookingsBlock(w: World, scope: Pick<ReportScope, "operations" | "patientLists">): Promise<ReportBookingsBlock> {
    const r = await loadReportBookingsBlock({ tenantId: w.T.tenantId, scope, period: period(), now: new Date(), roster: w.roster });
    if (!r.ok) throw new Error(`bloque (b): ${r.reason}`);
    return r.data;
  }
  const scopeOf = (w: World, role: "OWNER" | "PRACTITIONER" | "ASSISTANT", practitionerId: string | null, pro: string | null = null) =>
    reportScopeFor(
      { caps: capabilitiesFor(role), practitionerId, support: false },
      { requestedPro: pro, teamPractitionerIds: [w.P1, w.P2] }
    );

  const e = (count: number, cents: number) => ({ count, cents });
  const ANA = {
    generated: e(4, $(14_000)),
    collectedManual: e(2, $(8_000)), // 5.000 + (4.000 − 1.000 de seña)
    collectedOnline: e(0, 0),
    collectedDeposit: e(1, $(1_000)),
    waived: e(1, $(3_000)),
  };
  const BRUNO = {
    generated: e(2, $(6_500)),
    collectedManual: e(1, $(4_000)),
    collectedOnline: e(1, $(2_500)),
    collectedDeposit: e(0, 0),
    waived: e(0, 0),
  };
  const totalsOf = (f: ReportFeeMoney) => Object.fromEntries(REPORT_FEE_MONEY_KEYS.map((k) => [k, f[k]]));
  const sumRows = (f: ReportFeeMoney) =>
    Object.fromEntries(
      REPORT_FEE_MONEY_KEYS.map((k) => [
        k,
        (f.byPractitioner ?? []).reduce((a, r) => e(a.count + r[k].count, a.cents + r[k].cents), e(0, 0)),
      ])
    );

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-RC-S1] Σ por profesional = total: (a) en plata por fila (con MP en la fila de Caja) y (b) en conteos", async () => {
    const w = await seeded();
    const a = await moneyBlock(w);
    expect(a.fees.byPractitioner).toEqual([
      { practitionerId: w.P1, practitionerName: "Ana", ...ANA },
      { practitionerId: w.P2, practitionerName: "Bruno", ...BRUNO },
    ]);
    expect(totalsOf(a.fees)).toEqual(sumRows(a.fees));
    expect(a.fees.generated).toEqual(e(6, $(20_500)));
    // Es un desglose (C-REP2): las líneas y el total son los de Caja, no se les suma nada.
    expect(a.lines.inClinic).toBe($(12_000));
    expect(a.lines.onlinePayments).toBe($(2_500));
    expect(a.total.current).toBe($(14_500));

    // (b) C-RC2, parte server: conteos por profesional (la columna «Cargos» de «Por profesional»), Σ = total.
    const b = await bookingsBlock(w, scopeOf(w, "OWNER", w.P1));
    const row = (pid: string) => b.byPractitioner.find((r) => r.practitionerId === pid)?.fees;
    expect(row(w.P1)).toEqual({ generated: 4, paid: 2, waived: 1 });
    expect(row(w.P2)).toEqual({ generated: 2, paid: 2, waived: 0 });
    const sum = b.byPractitioner.reduce(
      (s, r) => ({ generated: s.generated + r.fees.generated, paid: s.paid + r.fees.paid, waived: s.waived + r.fees.waived }),
      { generated: 0, paid: 0, waived: 0 }
    );
    expect(sum).toEqual(b.fees);
  });

  it("[CF6-RC-S2] paridad (a) = Caja: el total, y «Cargos cobrados» (a mano + MP) de cada fila = su plata en Caja", async () => {
    const w = await seeded();
    const a = await moneyBlock(w);
    const caja = await runWithRls(w.T.tenantId, (tx) =>
      collectedGroupsInTx(tx, w.T.tenantId, revenuePeriod("month", new Date()), { includeInsurer: true })
    );
    const cajaOf = (pid: string | null) => caja.filter((g) => pid == null || g.practitionerId === pid).reduce((s, g) => s + g.amountCents, 0);
    expect(a.total.current).toBe(cajaOf(null));
    const tableRow = (pid: string) => a.byPractitioner.find((r) => r.practitionerId === pid);
    // Solo hay plata de cargos: la columna de cada fila es su bruto de Caja (lo cubierto por la seña no es plata nueva).
    expect(tableRow(w.P1)?.feesCollectedCents).toBe($(8_000));
    expect(tableRow(w.P2)?.feesCollectedCents).toBe($(6_500));
    for (const pid of [w.P1, w.P2]) {
      expect(tableRow(pid)?.feesCollectedCents, pid).toBe(cajaOf(pid));
      expect(tableRow(pid)?.feesCollectedCents, pid).toBe(tableRow(pid)?.grossCents);
    }
    expect(a.byPractitioner.reduce((s, r) => s + (r.feesCollectedCents ?? 0), 0)).toBe(a.total.current);
  });

  it("[CF6-RC-S3] el Profesional ve solo lo suyo; con ?pro, esa fila; la Secretaria ve conteos de (b) y nunca (a)", async () => {
    const w = await seeded();

    // Profesional (Bruno): (a) solo su fila y su total; la tabla, solo él.
    const pro = scopeOf(w, "PRACTITIONER", w.P2);
    expect(pro.money).toEqual({ kind: "own", practitionerId: w.P2 });
    const own = await moneyBlock(w, pro);
    expect(own.fees.byPractitioner?.map((r) => r.practitionerId)).toEqual([w.P2]);
    expect(totalsOf(own.fees)).toEqual(BRUNO);
    expect(own.byPractitioner.map((r) => r.practitionerId)).toEqual([w.P2]);
    expect(own.byPractitioner[0].feesCollectedCents).toBe($(6_500));
    // (b) del Profesional: el consultorio agregado sin filas de colegas; sus conteos en `mine` ([REP-Q5] intacto).
    const ownB = await bookingsBlock(w, pro);
    expect(ownB.byPractitioner).toEqual([]);
    expect(ownB.mine?.fees).toEqual({ generated: 2, paid: 2, waived: 0 });
    expect(ownB.fees).toEqual({ generated: 2, paid: 2, waived: 0 });

    // Titular con ?pro = Ana: esa fila.
    const filtered = scopeOf(w, "OWNER", w.P1, w.P1);
    expect(filtered.practitionerFilter).toBe(w.P1);
    const a = await moneyBlock(w, filtered);
    expect(a.fees.byPractitioner?.map((r) => r.practitionerId)).toEqual([w.P1]);
    expect(totalsOf(a.fees)).toEqual(ANA);

    // Secretaria: sin (a) (ni bloque ni transacción); los conteos por profesional de (b), sí.
    const desk = scopeOf(w, "ASSISTANT", null);
    expect(desk.money).toEqual({ kind: "none" });
    const { result: none, m } = await measure(() => loadReportMoneyBlock({ tenantId: w.T.tenantId, scope: desk, period: period(), roster: w.roster }));
    expect(none).toBeNull();
    expect([m.transactions, m.statements]).toEqual([0, 0]);
    const deskB = await bookingsBlock(w, desk);
    expect(deskB.byPractitioner.find((r) => r.practitionerId === w.P1)?.fees).toEqual({ generated: 4, paid: 2, waived: 1 });
    expect(deskB.byPractitioner.find((r) => r.practitionerId === w.P2)?.fees).toEqual({ generated: 2, paid: 2, waived: 0 });
    // Ningún monto en (b): solo conteos (el DTO no tiene centavos de cargos).
    expect(JSON.stringify(deskB)).not.toMatch(/Cents/);
  });

  it("[CF6-RC-S4] presupuesto sin cambio: (a) en 1 tx y 4 sentencias, con y sin alcance propio", async () => {
    const w = await seeded();
    const team = await measure(() => moneyBlock(w));
    expect([team.m.transactions, team.m.statements]).toEqual([1, 4]);
    expect(team.result.fees.byPractitioner).toHaveLength(2);
    const own = await measure(() => moneyBlock(w, scopeOf(w, "PRACTITIONER", w.P2)));
    expect([own.m.transactions, own.m.statements]).toEqual([1, 4]);
    // Sin cargos, la columna es `[]` (no NULL): mismo presupuesto, desglose vacío.
    const empty = await world();
    const z = await measure(() => moneyBlock(empty));
    expect([z.m.transactions, z.m.statements]).toEqual([1, 4]);
    expect(z.result.fees.byPractitioner).toEqual([]);
    expect(z.result.fees.generated).toEqual(e(0, 0));
  });

  it("[CF6-RC-S5] filas del Excel: las mismas por profesional, Σ = total por concepto; el Profesional, solo la suya", async () => {
    const w = await seeded();
    const rows = moneyFeeXlsxRows((await moneyBlock(w)).fees);
    const total = rows.slice(0, REPORT_FEE_MONEY_KEYS.length);
    expect(total.every((r) => r.section === "Cargos por ausencia")).toBe(true);
    const sections = [...new Set(rows.map((r) => r.section))];
    expect(sections).toEqual(["Cargos por ausencia", "Cargos por ausencia · Ana", "Cargos por ausencia · Bruno"]);
    for (const t of total) {
      const per = rows.filter((r) => r.concept === t.concept && r.section !== "Cargos por ausencia");
      expect(per, String(t.concept)).toHaveLength(2);
      expect(per.reduce((s, r) => s + Number(r.count), 0), String(t.concept)).toBe(t.count);
      expect(per.reduce((s, r) => s + Number(r.amount), 0), String(t.concept)).toBe(t.amount);
    }
    expect(rows.find((r) => r.section === "Cargos por ausencia · Bruno" && r.concept === "Cargos cobrados · Por Mercado Pago")).toMatchObject({
      count: 1,
      amount: $(2_500),
    });

    const ownRows = moneyFeeXlsxRows((await moneyBlock(w, scopeOf(w, "PRACTITIONER", w.P2))).fees);
    expect([...new Set(ownRows.map((r) => r.section))]).toEqual(["Cargos por ausencia", "Cargos por ausencia · Bruno"]);
  });
});
