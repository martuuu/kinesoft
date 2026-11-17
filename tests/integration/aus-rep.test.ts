/**
 * [REP+1..6] · BC3, Reportes+ (enmienda C-REP2/C-REP7 de C-REP+), suite escrita en W1 por AUS-T para que la implemente
 * REP+S en W3 (`lib/reports/{money,bookings,receivables}-internal.ts`) con los fragmentos de REP+K
 * (`lib/reports/report-fees-sql.ts`) y los tipos de `lib/reports/report-types.ts` (W1):
 *   - (b) `lateCancels` = cancelaciones TARDÍAS (+0 sentencias, columnas del agregado): CANCELLED con `cancelledAt` y
 *     `cancelSource ∉ {BLOCK, PLAN, ARCHIVE, HOLD_LAPSED}`, tarde contra el plazo efectivo ACTUAL de cada profesional;
 *     `byPatient` (PATIENT_*) + `byClinic` (STAFF, UNKNOWN: D-AUS-21) = `total`; leyenda `sinceKey` = día AR del primer
 *     `cancelledAt` del consultorio (o hoy) con `coverage`;
 *   - cargos: (a) `fees` en plata (generados por `createdAt`, cobrados a mano / MP / con la seña por `paidAt`, perdonados
 *     por `waivedAt`), +0; (b) `fees` en conteos, +0; (d) `fees` pendientes por antigüedad, UNA sentencia nueva (3 → 4);
 *   - paridad C-REP2: Σ (a) = Caja con los cargos; [REP-B1]: (d) ≤ 4 sentencias.
 * CF6a · RC-S: `fees` de (a) trae además `byPractitioner` (C-RC1, total = Σ filas) y cada fila de la tabla
 * `feesCollectedCents` (B20); el resto de C-RC (varios profesionales, MP, alcance, presupuesto, Excel) en `cf6-rc.test.ts`.
 *
 * NACEN `it.fails` (hoy los bloques no tienen `lateCancels` ni `fees`, y la plata del cargo a mano no está en (a)).
 * El integrador de W3 los da vuelta; nunca se borran. Datos por SQL con el owner, un consultorio por caso, el mes en curso.
 * Corre en los 3 roles. El cliente de `@/lib/db` se cambia por el que cuenta sentencias (query-counter).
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
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import { reportPeriodFor } from "@/lib/reports/report-period";
import type { ReportBookingsBlock, ReportMoneyBlock, ReportReceivablesBlock } from "@/lib/reports/report-types";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const $ = (pesos: number) => pesos * 100;
const todayKey = () => new Date(Date.now() - 3 * HOUR).toISOString().slice(0, 10);

type World = { T: EphemeralTenant; B: { userId: string; practitionerId: string }; pat: string; ruleId: string; acc: string };

describe.skipIf(!RUN)("[REP+] Reportes+: cancelaciones tardías y cargos por ausencia en (a), (b) y (d)", () => {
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
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    const B = await addPractitioner(db, T);
    const pat = await addPatient(db, T);
    const ruleId = `ausrep-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', 500000, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, NULL, $3)`,
      ruleId,
      T.tenantId,
      T.userId
    );
    const acc = `ausrep-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false, ${randomBytes(16).toString("base64url")},
        false, 'ACTIVE'::"MpAccountStatus", ${T.userId}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    return { T, B, pat, ruleId, acc };
  }

  let slot = 0;
  /** Turno CONFIRMED a `inMs` de ahora (default: hace 2 h). */
  async function booking(w: World, o: { inMs?: number; practitionerId?: string } = {}) {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: w.T.tenantId,
        patientId: w.pat,
        practitionerId: o.practitionerId ?? w.T.practitionerId,
        serviceId: w.T.serviceId,
        scheduledFor: new Date(Date.now() + (o.inMs ?? -2 * HOUR) + slot * MIN),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    return b.id;
  }
  /** Cancela «ahora» con la fuente en el MISMO UPDATE (la hora la pone el trigger de M33). */
  const cancel = (id: string, source: string) =>
    db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'CANCELLED', "cancelSource" = $2 WHERE id = $1`, id, source);
  const noShow = (id: string) => db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, id);

  async function insertFee(w: World, bookingId: string, amount: number) {
    const id = `ausrep-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      id,
      w.T.tenantId,
      bookingId,
      w.pat,
      w.T.practitionerId,
      w.ruleId,
      amount,
      `fee:${randomUUID()}`,
      w.T.userId
    );
    return id;
  }
  const collect = (w: World, feeId: string) =>
    db.$executeRawUnsafe(
      `UPDATE "BookingFee" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = $2,
         "updatedAt" = ${NOW_SQL} WHERE id = $1`,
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
  /** Cargo PENDING sobre un turno NO_SHOW nuevo. */
  async function feeOnNoShow(w: World, amount: number) {
    const b = await booking(w);
    await noShow(b);
    return insertFee(w, b, amount);
  }

  const period = () => reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, todayKey());
  const roster = (w: World): CajaRosterEntry[] => [
    { practitionerId: w.T.practitionerId, practitionerName: "A" },
    { practitionerId: w.B.practitionerId, practitionerName: "B" },
  ];
  async function bookingsBlock(w: World): Promise<ReportBookingsBlock> {
    const r = await loadReportBookingsBlock({
      tenantId: w.T.tenantId,
      scope: { operations: { kind: "team", practitionerId: null }, patientLists: { kind: "all", practitionerId: null } },
      period: period(),
      now: new Date(),
      roster: roster(w),
    });
    if (!r.ok) throw new Error(`bloque (b): ${r.reason}`);
    return r.data;
  }
  async function moneyBlock(w: World): Promise<ReportMoneyBlock> {
    const r = await loadReportMoneyBlock({ tenantId: w.T.tenantId, scope: { money: { kind: "tenant" }, practitionerFilter: null }, period: period(), roster: roster(w) });
    if (r === null || !r.ok) throw new Error(`bloque (a): ${r === null ? "null" : r.reason}`);
    return r.data;
  }
  async function receivablesBlock(w: World, amounts = true): Promise<ReportReceivablesBlock> {
    const r = await loadReportReceivablesBlock({
      tenantId: w.T.tenantId,
      scope: { receivables: { kind: "tenant", practitionerId: null, amounts } },
      now: new Date(),
    });
    if (r === null || !r.ok) throw new Error(`bloque (d): ${r === null ? "null" : r.reason}`);
    return r.data;
  }

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[REP+1] tardías: cuentan STAFF, PATIENT_* y UNKNOWN; excluyen BLOCK, PLAN, ARCHIVE y HOLD_LAPSED; a tiempo no", async () => {
    const w = await world();
    for (const source of ["STAFF", "PATIENT_PORTAL", "UNKNOWN", "BLOCK", "PLAN", "ARCHIVE", "HOLD_LAPSED"]) {
      await cancel(await booking(w, { inMs: 2 * HOUR }), source); // dentro de las 24 h → tarde
    }
    await cancel(await booking(w, { inMs: 5 * DAY }), "STAFF"); // a tiempo
    const b = await bookingsBlock(w);
    expect(b.lateCancels?.current).toEqual({ total: 3, byPatient: 1, byClinic: 2 });
  });

  it("[REP+2] leyenda «Se registran desde»: el primer `cancelledAt` del consultorio (o hoy sin ninguno) y su cobertura", async () => {
    const empty = await world();
    const e = await bookingsBlock(empty);
    expect(e.lateCancels?.sinceKey).toBe(todayKey());
    const w = await world();
    await cancel(await booking(w, { inMs: 2 * HOUR }), "STAFF");
    const b = await bookingsBlock(w);
    const p = period();
    expect(b.lateCancels).toMatchObject({ sinceKey: todayKey(), coverage: p.fromKey >= todayKey() ? "full" : "partial" });
  });

  it("[REP+3] tarde contra el plazo efectivo ACTUAL de cada profesional (override de B: 1 h; consultorio: 24 h)", async () => {
    const w = await world();
    await db.practitionerBookingPolicy.create({ data: { practitionerId: w.B.practitionerId, tenantId: w.T.tenantId, cancelMinMinutes: 60 } });
    await cancel(await booking(w, { inMs: 2 * HOUR }), "STAFF"); // A: 2 h < 24 h → tarde
    await cancel(await booking(w, { inMs: 2 * HOUR, practitionerId: w.B.practitionerId }), "STAFF"); // B: 2 h ≥ 1 h → a tiempo
    const b = await bookingsBlock(w);
    expect(b.lateCancels?.current.total).toBe(1);
    const row = (pid: string) => b.byPractitioner.find((x) => x.practitionerId === pid);
    expect(row(w.T.practitionerId)?.lateCancels).toMatchObject({ total: 1 });
    expect(row(w.B.practitionerId)?.lateCancels).toMatchObject({ total: 0 });
  });

  it("[REP+4] cargos en (a) plata, (b) conteos y (d) pendientes por antigüedad", async () => {
    const w = await world();
    const paid = await feeOnNoShow(w, $(5_000));
    await collect(w, paid);
    await waive(w, await feeOnNoShow(w, $(3_000)));
    await feeOnNoShow(w, $(2_000)); // queda pendiente
    const a = await moneyBlock(w);
    const feeEntries = {
      generated: { count: 3, cents: $(10_000) },
      collectedManual: { count: 1, cents: $(5_000) },
      collectedOnline: { count: 0, cents: 0 },
      collectedDeposit: { count: 0, cents: 0 },
      waived: { count: 1, cents: $(3_000) },
    };
    // CF6a · C-RC1: el total es Σ de las filas por profesional (acá, una: todos los cargos son del principal), con el
    // nombre del roster (el mismo de la tabla de (a)).
    expect(a.fees).toEqual({
      ...feeEntries,
      byPractitioner: [{ practitionerId: w.T.practitionerId, practitionerName: "A", ...feeEntries }],
    });
    // Default B20: la columna «Cargos cobrados» de su fila de la tabla = a mano + MP.
    expect(a.byPractitioner.find((r) => r.practitionerId === w.T.practitionerId)?.feesCollectedCents).toBe($(5_000));
    expect(a.byPractitioner.find((r) => r.practitionerId === w.B.practitionerId)?.feesCollectedCents ?? 0).toBe(0);
    const b = await bookingsBlock(w);
    expect(b.fees).toEqual({ generated: 3, paid: 1, waived: 1 });
    const d = await receivablesBlock(w);
    expect(d.fees?.total).toEqual({ count: 1, cents: $(2_000) });
    expect(d.fees?.rows.reduce((s, r) => s + (r.cents ?? 0), 0)).toBe($(2_000));
  });

  it("[REP+5] paridad C-REP2: Σ (a) = Caja, con el cargo cobrado a mano adentro de «Cobrado en el consultorio»", async () => {
    const w = await world();
    await collect(w, await feeOnNoShow(w, $(5_000)));
    const a = await moneyBlock(w);
    const caja = await runWithRls(w.T.tenantId, (tx) =>
      collectedGroupsInTx(tx, w.T.tenantId, revenuePeriod("month", new Date()), { includeInsurer: true })
    );
    const cajaTotal = caja.reduce((s, g) => s + g.amountCents, 0);
    expect(a.lines.inClinic).toBe($(5_000));
    expect(a.total.current).toBe(cajaTotal);
  });

  it("[REP+6] [REP-B1] (d) con los cargos en ≤ 4 sentencias y 1 tx; sin montos (Secretaria) los centavos vienen null", async () => {
    const w = await world();
    await feeOnNoShow(w, $(2_000));
    const { result, m } = await measure(() => receivablesBlock(w));
    expect(result.fees?.total.count).toBe(1);
    expect(m.transactions).toBe(1);
    expect(m.statements).toBeLessThanOrEqual(4);
    const sec = await receivablesBlock(w, false);
    expect(sec.fees?.total).toEqual({ count: 1, cents: null });
    expect(sec.fees?.rows.every((r) => r.cents === null)).toBe(true);
  });
});
