/**
 * BC3 · AUS-POL (W1) · Resolver de la política de reserva efectiva contra Postgres (C-AUS1, decisión 33, ADR-048).
 * La regla pura (herencia, copy) está en `tests/unit/aus-pol-logic.test.ts`; acá el SQL REAL de
 * `lib/booking-policy-internal.ts`, por las dos puertas que lo van a usar: `runWithRls` (Actor; `kinesoft_app` con RLS en
 * `test:integration`, owner BYPASSRLS en `:owner`) y `prismaService` (turnero / webhook; `kinesoft_service` en `:service`).
 *
 *   [AUS-POL1-3] herencia con filas reales: plazos campo por campo, seña en bloque, sin override = el consultorio.
 *   [AUS-POL5]   multa de HOY en la base: propia > consultorio; propia apagada no hereda; propia cerrada (hueco) o futura
 *                → la del consultorio.
 *   [AUS-POL6]   `absenceRuleAtInTx`: versión por instante (semiabierta), profesional > consultorio con hueco, la de hoy
 *                con la misma resolución, la de otro profesional no cuenta, otro consultorio no trae nada; y alimenta
 *                `resolveAbsenceRule` de AUS-K.
 *   [AUS-POL7]   `effectiveCancelMinMinutesSql` (el fragmento para Reportes) = el resolver, profesional por profesional.
 *   [AUS-POL8]   1 sentencia para N profesionales (app y service); un id de otro consultorio no aparece; con RLS, el GUC
 *                de otro consultorio no ve la fila del consultorio.
 *   [AUS-POL10]  (AUS-TRN, W2) la seña por profesional llega al turnero y al «Pagar» del portal (`loadPublicChargeContext`),
 *                a la pasarela (`submitPublicBooking` → PENDING de 15 min) y al wizard (`getPublicClinic`: seña efectiva
 *                por profesional + el aviso de cada uno, C-AUS10; E15: +1 sentencia declarada con MP apagado).
 * Fixtures por el owner (las reglas no se borran nunca: cada escenario usa su consultorio y `cleanup()` las saca por la
 * réplica de `deleteTenantDeep`). Datos sintéticos, solo ids y centavos.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));
// AUS-TRN: el evento del mail de confirmación (plazos y aviso del profesional), sin depender del template.
const mailEvents = vi.hoisted(() => [] as { type: string; windows?: unknown; notice?: unknown }[]);
vi.mock("@/lib/booking-patient-notify-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-patient-notify-internal")>();
  return {
    ...actual,
    buildPatientBookingMail: (...args: Parameters<typeof actual.buildPatientBookingMail>) => {
      mailEvents.push(args[1] as (typeof mailEvents)[number]);
      return actual.buildPatientBookingMail(...args);
    },
  };
});

import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { runWithRls } from "@/lib/rls";
import {
  absenceRuleAtInTx,
  effectiveCancelMinMinutesSql,
  loadEffectiveBookingPoliciesInTx,
  loadEffectiveBookingPolicyInTx,
} from "@/lib/booking-policy-internal";
import { decideOnlineCharge } from "@/lib/online-charge-logic";
import { absenceRuleVersions } from "@/lib/booking-policy-logic";
import { resolveAbsenceRule } from "@/lib/absence-fee-logic";
import { loadPublicChargeContext } from "@/lib/public-booking-charge-internal";
import { submitPublicBooking, listPublicSlots } from "@/lib/public-booking";
import { getPublicClinic } from "@/lib/public-booking-read-internal";
import { bookingPolicyNotice } from "@/lib/booking-policy-logic";
import { absenceFeeAmountCents } from "@/lib/absence-fee-logic";
import { reservesWithoutOnlinePayment, wizardOnlinePaymentFor, wizardPolicyNoticeFor } from "@/lib/public-wizard-state";
import { PENDING_PUBLIC_HOLD_MS } from "@/lib/booking-capacity";
import type { SubmitPublicBookingInput } from "@/lib/public-booking-types";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { measure } from "@/tests/helpers/query-counter";
import { appRoleBypassesRls } from "@/tests/helpers/db-role";
import { connectFakeAccount, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import {
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const H24 = 24 * 60;
const H12 = 12 * 60;

describe.skipIf(!RUN)("[AUS-POL] política de reserva efectiva (SQL)", () => {
  let db: PrismaClient;
  let bypass: boolean;
  /** Herencia: consultorio 24 h / 12 h, REQUIRED 30 %, cuenta del consultorio y nota; multa FIXED $3.000 abierta. */
  let A: EphemeralTenant;
  let a1: string; // override: cancelar 48 h + seña OPTIONAL FIXED $2.000; su multa APAGADA (abierta, active=false)
  let a2: string; // override: seña OFF; su multa cerrada en el pasado (hueco → consultorio)
  let a3: string; // sin override; su multa empieza mañana (hoy → consultorio)
  /** Línea de tiempo de la multa (instantes en el pasado). */
  let R: EphemeralTenant;
  let rq: string; // otro profesional de R sin reglas propias
  /** Otro consultorio (ids ajenos). */
  let B: EphemeralTenant;
  const now = new Date();
  const T0 = new Date(now.getTime() - 40 * DAY);
  const T1 = new Date(now.getTime() - 30 * DAY);
  const T2 = new Date(now.getTime() - 20 * DAY);
  const T3 = new Date(now.getTime() - 10 * DAY);
  const ids: Record<string, string> = {};

  async function rule(
    tenantId: string,
    o: {
      practitionerId?: string | null;
      active?: boolean;
      amountKind?: "FIXED" | "PERCENT";
      fixedCents?: number | null;
      percentBps?: number | null;
      onNoShow?: boolean;
      onLateCancel?: boolean;
      from: Date;
      to?: Date | null;
    }
  ): Promise<string> {
    const kind = o.amountKind ?? "FIXED";
    const active = o.active ?? true;
    const r = await db.absenceFeeRule.create({
      data: {
        tenantId,
        practitionerId: o.practitionerId ?? null,
        active,
        amountKind: kind,
        fixedCents: kind === "FIXED" ? (o.fixedCents ?? 1_000_00) : null,
        percentBps: kind === "PERCENT" ? (o.percentBps ?? 2_500) : null,
        onNoShow: o.onNoShow ?? true,
        onLateCancel: o.onLateCancel ?? false,
        chargeViaMp: false,
        effectiveFrom: o.from,
        effectiveTo: o.to ?? null,
      },
      select: { id: true },
    });
    return r.id;
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    bypass = await appRoleBypassesRls();

    A = await createEphemeralTenant(db);
    a1 = (await addPractitioner(db, A)).practitionerId;
    a2 = (await addPractitioner(db, A)).practitionerId;
    a3 = (await addPractitioner(db, A)).practitionerId;
    await db.tenant.update({ where: { id: A.tenantId }, data: { portalCancelMinMinutes: H24, portalRescheduleMinMinutes: H12 } });
    await setPaymentPolicy(db, A.tenantId, {
      mode: "REQUIRED",
      chargeKind: "PERCENT",
      percentBps: 3_000,
      useClinicAccount: true,
      cancellationNote: "Nota del consultorio",
    });
    await db.practitionerBookingPolicy.create({
      data: {
        tenantId: A.tenantId,
        practitionerId: a1,
        cancelMinMinutes: 48 * 60,
        depositMode: "OPTIONAL",
        depositKind: "FIXED",
        depositFixedCents: 2_000_00,
      },
    });
    await db.practitionerBookingPolicy.create({
      data: { tenantId: A.tenantId, practitionerId: a2, depositMode: "OFF", depositKind: "COPAGO" },
    });
    ids.aClinic = await rule(A.tenantId, { fixedCents: 3_000_00, onLateCancel: true, from: T0 });
    ids.a1Off = await rule(A.tenantId, { practitionerId: a1, active: false, onNoShow: false, from: T1 });
    ids.a2Closed = await rule(A.tenantId, { practitionerId: a2, fixedCents: 9_000_00, from: T0, to: T2 });
    ids.a3Future = await rule(A.tenantId, { practitionerId: a3, fixedCents: 7_000_00, from: new Date(now.getTime() + DAY) });

    R = await createEphemeralTenant(db);
    rq = (await addPractitioner(db, R)).practitionerId;
    ids.v1 = await rule(R.tenantId, { fixedCents: 1_000_00, from: T0, to: T2 });
    ids.v2 = await rule(R.tenantId, { active: false, onNoShow: false, from: T2 });
    ids.pv = await rule(R.tenantId, { practitionerId: R.practitionerId, amountKind: "PERCENT", percentBps: 2_500, from: T1, to: T3 });

    B = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    await A?.cleanup();
    await R?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  const viaApp = (tenantId: string, practitionerIds: string[], at = now) =>
    runWithRls(tenantId, (tx) => loadEffectiveBookingPoliciesInTx(tx, tenantId, practitionerIds, { now: at }));

  it("[AUS-POL1-3] herencia con filas reales: plazos campo por campo, seña en bloque, sin override = el consultorio", async () => {
    for (const load of [
      () => viaApp(A.tenantId, [A.practitionerId, a1, a2, a3]),
      () => loadEffectiveBookingPoliciesInTx(prismaService, A.tenantId, [A.practitionerId, a1, a2, a3], { now }),
    ]) {
      const set = (await load())!;
      expect(set).not.toBeNull();
      const clinicDeposit = {
        mode: "REQUIRED",
        chargeKind: "PERCENT",
        fixedCents: null,
        percentBps: 3_000,
        useClinicAccount: true,
        cancellationNote: "Nota del consultorio",
      };
      expect(set.clinic).toMatchObject({ cancelMinMinutes: H24, rescheduleMinMinutes: H12, deposit: clinicDeposit });

      const p0 = set.byPractitioner.get(A.practitionerId)!;
      expect(p0).toMatchObject({
        cancelMinMinutes: H24,
        rescheduleMinMinutes: H12,
        deposit: clinicDeposit,
        inherits: { cancel: true, reschedule: true, deposit: true, absenceFee: true },
      });
      expect(p0.absenceFee).toEqual(set.clinic.absenceFee);

      const p1 = set.byPractitioner.get(a1)!;
      expect([p1.cancelMinMinutes, p1.rescheduleMinMinutes]).toEqual([48 * 60, H12]);
      expect(p1.deposit).toEqual({ ...clinicDeposit, mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 2_000_00, percentBps: null });

      const p2 = set.byPractitioner.get(a2)!;
      expect([p2.cancelMinMinutes, p2.rescheduleMinMinutes]).toEqual([H24, H12]);
      expect(p2.deposit).toEqual({ ...clinicDeposit, mode: "OFF", chargeKind: "COPAGO", percentBps: null });
      expect(p2.inherits).toEqual({ cancel: true, reschedule: true, deposit: false, absenceFee: true });
    }
  });

  it("[AUS-POL5] multa de hoy: propia > consultorio; propia apagada no hereda; cerrada (hueco) o futura → consultorio", async () => {
    const set = (await viaApp(A.tenantId, [A.practitionerId, a1, a2, a3]))!;
    expect(set.clinic.absenceFee).toMatchObject({ id: ids.aClinic, scope: "clinic", fixedCents: 3_000_00, onLateCancel: true });
    expect(set.byPractitioner.get(A.practitionerId)!.absenceFee?.id).toBe(ids.aClinic);
    expect(set.byPractitioner.get(a1)!.absenceFee).toBeNull(); // apagada: no cae a la del consultorio
    expect(set.byPractitioner.get(a1)!.inherits.absenceFee).toBe(false);
    expect(set.byPractitioner.get(a2)!.absenceFee?.id).toBe(ids.aClinic); // la propia cerró en T2: hueco
    expect(set.byPractitioner.get(a3)!.absenceFee?.id).toBe(ids.aClinic); // la propia empieza mañana

    // «Hoy» = el `now` que se pasa: en T1 + 1 día a2 tenía la suya.
    const back = (await viaApp(A.tenantId, [a2], new Date(T1.getTime() + DAY)))!;
    expect(back.byPractitioner.get(a2)!.absenceFee).toMatchObject({ id: ids.a2Closed, scope: "practitioner", fixedCents: 9_000_00 });

    // Uno solo: misma sentencia.
    const one = await runWithRls(A.tenantId, (tx) => loadEffectiveBookingPolicyInTx(tx, A.tenantId, a3, { now }));
    expect(one?.absenceFee?.id).toBe(ids.aClinic);
  });

  it("[AUS-POL6] absenceRuleAtInTx: versión por instante, profesional > consultorio con hueco, la de hoy igual", async () => {
    const p = R.practitionerId;
    const ask = (practitionerId: string, at: Date, n = now, tenantId = R.tenantId) =>
      runWithRls(tenantId, (tx) => absenceRuleAtInTx(tx, tenantId, { practitionerId, at, now: n }));
    const idsOf = (r: Awaited<ReturnType<typeof ask>>) => [r.atVersion?.id ?? null, r.nowVersion?.id ?? null];
    const ms = (d: Date, delta: number) => new Date(d.getTime() + delta);

    expect(idsOf(await ask(p, ms(T0, -1)))).toEqual([null, ids.v2]); // antes de toda versión; hoy: la del consultorio apagada
    expect(idsOf(await ask(p, ms(T0, DAY)))).toEqual([ids.v1, ids.v2]);
    expect(idsOf(await ask(p, ms(T1, -1)))).toEqual([ids.v1, ids.v2]);
    expect(idsOf(await ask(p, T1))).toEqual([ids.pv, ids.v2]); // semiabierta: el borde es de la nueva
    expect(idsOf(await ask(p, T2))).toEqual([ids.pv, ids.v2]);
    expect(idsOf(await ask(p, T3))).toEqual([ids.v2, ids.v2]); // la propia cerró: hueco → consultorio
    expect(idsOf(await ask(p, ms(T1, DAY), ms(T2, DAY)))).toEqual([ids.pv, ids.pv]); // la de hoy con la misma resolución

    // Otro profesional del mismo consultorio: la propia de `p` no cuenta.
    expect(idsOf(await ask(rq, ms(T1, DAY)))).toEqual([ids.v1, ids.v2]);
    // Forma completa de una versión.
    const full = await ask(p, ms(T1, DAY));
    expect(full.atVersion).toEqual({
      id: ids.pv,
      practitionerId: p,
      active: true,
      amountKind: "PERCENT",
      fixedCents: null,
      percentBps: 2_500,
      onNoShow: true,
      onLateCancel: false,
      chargeViaMp: false,
      effectiveFrom: T1,
      effectiveTo: T3,
    });
    expect(full.nowVersion).toMatchObject({ id: ids.v2, active: false, practitionerId: null });

    // Con `resolveAbsenceRule` (AUS-K, la regla de «rige o no»): creado en la versión propia y hoy apagada → sin cargo;
    // con «hoy» dentro de la propia → rige la propia.
    const args = { practitionerId: p, bookingCreatedAt: ms(T1, DAY), kind: "NO_SHOW" as const };
    expect(resolveAbsenceRule({ ...args, now, versions: absenceRuleVersions(full) })).toEqual({ kind: "none", reason: "inactive-today" });
    const inside = await ask(p, ms(T1, DAY), ms(T2, DAY));
    expect(resolveAbsenceRule({ ...args, now: ms(T2, DAY), versions: absenceRuleVersions(inside) })).toMatchObject({
      kind: "rule",
      rule: { id: ids.pv },
      today: { id: ids.pv },
    });

    // Otro consultorio: el `tenantId` a mano no trae nada (también por el canal service, sin RLS).
    expect(idsOf(await ask(p, ms(T1, DAY), now, B.tenantId))).toEqual([null, null]);
    const svc = await absenceRuleAtInTx(prismaService, B.tenantId, { practitionerId: p, at: ms(T1, DAY), now });
    expect(idsOf(svc)).toEqual([null, null]);
  });

  it("[AUS-POL7] effectiveCancelMinMinutesSql = el resolver, profesional por profesional", async () => {
    const practitioners = [A.practitionerId, a1, a2, a3];
    const set = (await viaApp(A.tenantId, practitioners))!;
    const rows = await runWithRls(A.tenantId, (tx) =>
      tx.$queryRaw<{ id: string; minutes: number | null }[]>`
        SELECT p."id", ${effectiveCancelMinMinutesSql({ tenantId: Prisma.raw('p."tenantId"'), practitionerId: Prisma.raw('p."id"') })} AS "minutes"
          FROM "Practitioner" p WHERE p."tenantId" = ${A.tenantId}`
    );
    expect(rows).toHaveLength(practitioners.length);
    for (const r of rows) expect(r.minutes).toBe(set.byPractitioner.get(r.id)!.cancelMinMinutes);
    // Sin plazo en ningún lado = NULL (sin tardías).
    const none = await runWithRls(B.tenantId, (tx) =>
      tx.$queryRaw<{ minutes: number | null }[]>`
        SELECT ${effectiveCancelMinMinutesSql({ tenantId: Prisma.raw('p."tenantId"'), practitionerId: Prisma.raw('p."id"') })} AS "minutes"
          FROM "Practitioner" p WHERE p."tenantId" = ${B.tenantId}`
    );
    expect(none).toEqual([{ minutes: null }]);
  });

  it("[AUS-POL8] 1 sentencia para N profesionales; ids ajenos no aparecen; con RLS el GUC ajeno no ve el consultorio", async () => {
    const many = [A.practitionerId, a1, a2, a3, B.practitionerId, A.practitionerId, ""];
    const app = await measure(() => viaApp(A.tenantId, many));
    expect(app.m.statements).toBe(1);
    expect(app.m.transactions).toBe(1);
    expect([...app.result!.byPractitioner.keys()].sort()).toEqual([A.practitionerId, a1, a2, a3].sort());

    const svc = await measure(() => loadEffectiveBookingPoliciesInTx(prismaService, A.tenantId, many, { now }));
    expect(svc.m.statements).toBe(1);
    expect(svc.m.byClient.service).toBe(1);
    expect(svc.result!.byPractitioner.has(B.practitionerId)).toBe(false);

    // Lista vacía: el consultorio solo, en la misma sentencia.
    const empty = await measure(() => viaApp(A.tenantId, []));
    expect(empty.m.statements).toBe(1);
    expect(empty.result!.byPractitioner.size).toBe(0);
    expect(empty.result!.clinic.cancelMinMinutes).toBe(H24);

    // Profesionales de A pedidos con el consultorio B: nada (`tenantId` a mano, los dos roles).
    const cross = (await viaApp(B.tenantId, [A.practitionerId, a1]))!;
    expect(cross.byPractitioner.size).toBe(0);
    expect(await runWithRls(B.tenantId, (tx) => loadEffectiveBookingPolicyInTx(tx, B.tenantId, a1))).toBeNull();

    // GUC de B pidiendo el consultorio A: con RLS (kinesoft_app) la fila de Tenant no se ve → null; el owner la ve.
    const leaked = await runWithRls(B.tenantId, (tx) => loadEffectiveBookingPoliciesInTx(tx, A.tenantId, [a1], { now }));
    if (bypass) expect(leaked?.byPractitioner.get(a1)?.cancelMinMinutes).toBe(48 * 60);
    else expect(leaked).toBeNull();

    // Un consultorio que no existe → null.
    expect(await loadEffectiveBookingPoliciesInTx(prismaService, `no-existe-${randomUUID()}`, [a1])).toBeNull();
  });
});

/**
 * [AUS-POL10] Consumidores de W2 (§G-6): antes leían la política del CONSULTORIO (`readActivePolicy`), así que con el
 * consultorio en OFF y el profesional en REQUIRED no cobraban. Los dio vuelta AUS-TRN (`lib/public-booking-charge-internal.ts`,
 * que también usa el «Pagar» del portal: `lib/portal-payments-internal.ts:169`) leyendo `loadEffectiveBookingPolicyInTx`.
 */
describe.skipIf(!RUN)("[AUS-POL10] la seña por profesional llega al turnero, la pasarela y el portal (W2)", () => {
  let db: PrismaClient;
  let P: EphemeralTenant;
  let fake: InstalledFakeMp;
  let pOff: string;
  let svc: string;
  const PRICE = 8_000_00;

  function weekdays(): string[] {
    const out: string[] = [];
    for (let d = 3; d <= 25; d++) {
      const key = toARDateKey(new Date(Date.now() + d * DAY));
      if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
    }
    return out;
  }
  async function freeSlot(practitionerId: string): Promise<string> {
    for (const date of weekdays()) {
      const slots = await listPublicSlots({ tenantSlug: P.slug, practitionerId, serviceId: svc, date });
      const s = slots.find((x) => x.available);
      if (s) return s.iso;
    }
    throw new Error("sin horarios libres en los días de prueba");
  }

  beforeAll(async () => {
    db = ownerClient();
    P = await createEphemeralTenant(db);
    pOff = (await addPractitioner(db, P)).practitionerId;
    svc = (
      await db.service.create({
        data: { tenantId: P.tenantId, practitionerId: null, name: "Consulta", durationMin: 60, priceCents: PRICE, maxConcurrent: 1 },
        select: { id: true },
      })
    ).id;
    // AUS-TRN: la factory crea «Particular» con copago $ 0 (default de la columna) y un particular nuevo paga eso
    // (`particularQuoteCents`): sin esto el server no cobra nada y el turno nace CONFIRMED. Particular = el precio.
    await db.insurer.updateMany({ where: { tenantId: P.tenantId, isParticular: true }, data: { copagoCents: PRICE } });
    fake = installFakeMp();
    await connectFakeAccount(db, P); // cuenta propia ACTIVE del profesional de la factory
    await connectFakeAccount(db, P, { kind: "CLINIC", seller: 2 });
    // Consultorio OFF; el de la factory REQUIRED FIXED $1.500; pOff en OFF con el consultorio en REQUIRED (abajo).
    await setPaymentPolicy(db, P.tenantId, { mode: "OFF", useClinicAccount: true });
    await db.practitionerBookingPolicy.create({
      data: { tenantId: P.tenantId, practitionerId: P.practitionerId, depositMode: "REQUIRED", depositKind: "FIXED", depositFixedCents: 1_500_00 },
    });
    await db.practitionerBookingPolicy.create({
      data: { tenantId: P.tenantId, practitionerId: pOff, depositMode: "OFF", depositKind: "COPAGO" },
    });
  });
  afterAll(async () => {
    fake?.uninstall();
    await P?.cleanup();
    await db?.$disconnect();
  });

  it("[AUS-POL10] turnero y «Pagar» del portal: loadPublicChargeContext usa la seña efectiva del profesional", async () => {
    process.env.MP_CONNECT_MODE = "fake";
    const ctx = await loadPublicChargeContext(P.tenantId, P.practitionerId);
    expect(ctx.policy).toMatchObject({ mode: "REQUIRED", chargeKind: "FIXED", fixedCents: 1_500_00, useClinicAccount: true });
    expect(decideOnlineCharge({ ...ctx, payNow: undefined, copagoCents: PRICE })).toEqual({
      kind: "charge",
      required: true,
      chargeKind: "DEPOSIT",
      amountCents: 1_500_00,
    });
    // Al revés: consultorio REQUIRED, profesional OFF → sin cobro (aunque la cuenta del consultorio esté).
    await setPaymentPolicy(db, P.tenantId, { mode: "REQUIRED", chargeKind: "COPAGO", useClinicAccount: true });
    try {
      expect((await loadPublicChargeContext(P.tenantId, pOff)).policy).toBeNull();
    } finally {
      await setPaymentPolicy(db, P.tenantId, { mode: "OFF", useClinicAccount: true });
    }
  });

  it("[AUS-POL10] TP-D8 (AUS-CFG-H4): profesional REQUIRED sin cuenta propia y sin la del consultorio → sin cobro", async () => {
    process.env.MP_CONNECT_MODE = "fake";
    // pOff pasa a REQUIRED (sin cuenta propia) y el consultorio deja de prestar la suya.
    await db.practitionerBookingPolicy.update({
      where: { practitionerId: pOff },
      data: { depositMode: "REQUIRED", depositKind: "FIXED", depositFixedCents: 1_000_00 },
    });
    await setPaymentPolicy(db, P.tenantId, { mode: "OFF", useClinicAccount: false });
    try {
      const ctx = await loadPublicChargeContext(P.tenantId, pOff);
      expect(ctx.policy).toMatchObject({ mode: "REQUIRED", fixedCents: 1_000_00, useClinicAccount: false });
      expect(ctx.account).toBeNull();
      expect(decideOnlineCharge({ ...ctx, payNow: undefined, copagoCents: PRICE })).toEqual({ kind: "none", reason: "no-account" });
      // El wizard tampoco le ofrece pagar (no está entre los que cobran); el de la factory, con cuenta propia, sí.
      const clinic = (await getPublicClinic(P.slug))!;
      expect(clinic.onlinePayment?.practitionerIds).toEqual([P.practitionerId]);
    } finally {
      await db.practitionerBookingPolicy.update({
        where: { practitionerId: pOff },
        data: { depositMode: "OFF", depositKind: "COPAGO", depositFixedCents: null },
      });
      await setPaymentPolicy(db, P.tenantId, { mode: "OFF", useClinicAccount: true });
    }
  });

  it("[AUS-POL10] pasarela: consultorio OFF + profesional REQUIRED → PENDING con la reserva de 15 min", async () => {
    process.env.MP_CONNECT_MODE = "fake";
    const n = Math.floor(Math.random() * 1e8);
    const input: SubmitPublicBookingInput = {
      tenantSlug: P.slug,
      idempotencyKey: randomUUID(),
      practitionerId: P.practitionerId,
      serviceId: svc,
      scheduledFor: await freeSlot(P.practitionerId),
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: `ana-${randomUUID().slice(0, 8)}@test.local`,
        phone: `11${n.toString().padStart(8, "0")}`,
        documentId: `${30_000_000 + (n % 9_000_000)}`,
        dateOfBirth: "1990-05-10",
        title: "Consulta",
      },
    };
    const r = await submitPublicBooking(input);
    expect(r.ok && r.data.next).toBe("checkout");
    if (!r.ok) return;
    const b = await db.booking.findUniqueOrThrow({ where: { id: r.data.bookingId } });
    expect(b.status).toBe("PENDING");
    const [c] = await db.onlineCharge.findMany({ where: { bookingId: b.id } });
    expect(c).toMatchObject({ kind: "DEPOSIT", amountCents: 1_500_00, status: "ACTIVE" });
    expect(c.expiresAt!.getTime()).toBe(b.createdAt.getTime() + PENDING_PUBLIC_HOLD_MS);
  });

  // Va ÚLTIMO: suma plazos y una multa al consultorio P (las reglas no se borran) que los dos de arriba no miran.
  it("[AUS-POL10] wizard: getPublicClinic trae la seña efectiva por profesional y el aviso de cada uno (E15)", async () => {
    await db.tenant.update({ where: { id: P.tenantId }, data: { portalCancelMinMinutes: H24 } });
    await db.absenceFeeRule.create({
      data: {
        tenantId: P.tenantId,
        practitionerId: P.practitionerId,
        active: true,
        amountKind: "PERCENT",
        percentBps: 5_000,
        onNoShow: true,
        onLateCancel: true,
        chargeViaMp: false,
        effectiveFrom: new Date(Date.now() - DAY),
      },
    });
    const eff = (await loadEffectiveBookingPolicyInTx(prismaService, P.tenantId, P.practitionerId))!;
    const effOff = (await loadEffectiveBookingPolicyInTx(prismaService, P.tenantId, pOff))!;

    // MP apagado: sin cobro online, pero el aviso (plazos + multa) igual sale, SIN la línea de la seña (no se cobra).
    process.env.MP_CONNECT_MODE = "off";
    const off = await measure(() => getPublicClinic(P.slug));
    const offClinic = off.result!;
    expect(offClinic.onlinePayment).toBeNull();
    const noDeposit = { ...eff, deposit: { ...eff.deposit, mode: "OFF" as const } };
    expect(offClinic.bookingPolicies?.[P.practitionerId]?.lines).toEqual(bookingPolicyNotice(noDeposit).lines);
    expect(offClinic.bookingPolicies?.[P.practitionerId]?.lines.join(" ")).not.toContain("seña");
    expect(offClinic.bookingPolicies?.[pOff]?.lines).toEqual(bookingPolicyNotice(effOff).lines);

    // MP prendido: el consultorio en OFF y P.practitionerId en REQUIRED FIXED $1.500 → cobra; pOff (OFF) no.
    process.env.MP_CONNECT_MODE = "fake";
    const on = await measure(() => getPublicClinic(P.slug));
    const clinic = on.result!;
    // E15: la política se lee SIEMPRE (1 sentencia para todos, también con MP apagado); con MP solo suma las cuentas.
    expect(on.m.statements).toBe(off.m.statements + 1);
    const op = clinic.onlinePayment!;
    expect(op.practitionerIds).toEqual([P.practitionerId]);
    expect(op.byPractitioner).toEqual({
      [P.practitionerId]: { mode: "REQUIRED", chargeKind: "FIXED", fixedCents: 1_500_00, percentBps: null },
    });
    expect(op).toMatchObject({ mode: "REQUIRED", chargeKind: "FIXED", fixedCents: 1_500_00 });
    expect(wizardOnlinePaymentFor(clinic, P.practitionerId, PRICE, undefined, svc)).toMatchObject({
      mode: "REQUIRED",
      quote: { chargeKind: "DEPOSIT", amountCents: 1_500_00 },
    });
    expect(wizardOnlinePaymentFor(clinic, pOff, PRICE, undefined, svc)).toBeNull();

    // C-AUS10 + §H-8: con el precio público, la multa en % sale en pesos para ESE servicio; sin servicio, «50 %».
    const quote = clinic.particularQuotes?.[P.practitionerId]?.[svc];
    expect(typeof quote).toBe("number");
    const feeCents = absenceFeeAmountCents(eff.absenceFee!, quote!);
    expect(wizardPolicyNoticeFor(clinic, P.practitionerId, svc)).toEqual(bookingPolicyNotice(eff, { feeQuoteCents: feeCents }).lines);
    expect(wizardPolicyNoticeFor(clinic, P.practitionerId, null)).toEqual(bookingPolicyNotice(eff).lines);
    expect(wizardPolicyNoticeFor(clinic, P.practitionerId, null).join(" ")).toContain("perdés la seña");
    // Sin PHI: ni servicio ni profesional en el aviso.
    expect(JSON.stringify(clinic.bookingPolicies)).not.toContain("Consulta");
  });

  // Después del de arriba (el consultorio ya tiene plazo de 24 h): pOff cancela con 48 h propias.
  it("[AUS-POL10] mail de confirmación: plazos y aviso del profesional del turno, no los del consultorio", async () => {
    process.env.MP_CONNECT_MODE = "fake";
    await db.practitionerBookingPolicy.update({ where: { practitionerId: pOff }, data: { cancelMinMinutes: 48 * 60 } });
    const effOff = (await loadEffectiveBookingPolicyInTx(prismaService, P.tenantId, pOff))!;
    expect(effOff.cancelMinMinutes).toBe(48 * 60);
    const n = Math.floor(Math.random() * 1e8);
    mailEvents.length = 0;
    const r = await submitPublicBooking({
      tenantSlug: P.slug,
      idempotencyKey: randomUUID(),
      practitionerId: pOff,
      serviceId: svc,
      scheduledFor: await freeSlot(pOff),
      patient: {
        firstName: "Bea",
        lastName: "Gómez",
        email: `bea-${randomUUID().slice(0, 8)}@test.local`,
        phone: `11${n.toString().padStart(8, "0")}`,
        documentId: `${30_000_000 + (n % 9_000_000)}`,
        dateOfBirth: "1991-06-11",
        title: "Consulta",
      },
    });
    expect(r.ok && r.data.next).toBe("reserved");
    const ev = mailEvents.find((e) => e.type === "confirmed");
    expect(ev?.windows).toMatchObject({ cancelMinMinutes: 48 * 60, rescheduleMinMinutes: null });
    // Sin seña pagada: el aviso no la nombra (copy único de `bookingPolicyNotice`).
    expect(ev?.notice).toEqual(bookingPolicyNotice({ ...effOff, deposit: { ...effOff.deposit, mode: "OFF" } }));
    expect(JSON.stringify(ev?.notice)).not.toContain("Consulta");
  });

  // ZB-3: un servicio que a un particular no se le cobra online (cotización $ 0) no promete «perdés la seña».
  it("[AUS-POL10] ZB-3: sin cobro online para ESE servicio, el aviso del servicio no nombra la seña (paridad con el wizard)", async () => {
    process.env.MP_CONNECT_MODE = "fake";
    await db.insurer.updateMany({ where: { tenantId: P.tenantId, isParticular: true }, data: { copagoCents: 0 } });
    try {
      const clinic = (await getPublicClinic(P.slug))!;
      expect(clinic.particularQuotes?.[P.practitionerId]?.[svc]).toBe(0);
      // El wizard dice «se reserva sin pago online» para ese servicio…
      expect(wizardOnlinePaymentFor(clinic, P.practitionerId, PRICE, undefined, svc)).toBeNull();
      expect(reservesWithoutOnlinePayment(clinic, P.practitionerId, undefined, svc)).toBe(true);
      // …y el aviso de ese servicio no promete perder una seña; sin servicio (el profesional cobra) la sigue nombrando.
      expect(wizardPolicyNoticeFor(clinic, P.practitionerId, svc).join(" ")).not.toContain("seña");
      expect(wizardPolicyNoticeFor(clinic, P.practitionerId, null).join(" ")).toContain("perdés la seña");
    } finally {
      await db.insurer.updateMany({ where: { tenantId: P.tenantId, isParticular: true }, data: { copagoCents: PRICE } });
    }
  });
});
