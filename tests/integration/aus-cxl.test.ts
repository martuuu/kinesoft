/**
 * [AUS-CXL] BC3 W2 · AUS-CXL (M33 `bc_cargos_ausencia`, ADR-048; `wip-20/bc-design-aus.md` §0.3, §A E6, C-AUS3, §F;
 * INT-W1-H1): cada camino del SISTEMA que cancela un turno estampa su fuente en el rastro de cierre y ninguno genera cargo.
 *
 *   - [AUS-CXL1] `cancelBookingsInTx` exige `cancelSource` (solo del sistema: BLOCK / PLAN / ARCHIVE / HOLD_LAPSED; una
 *     fuente que puede llevar cargo, o `UNKNOWN`, tira antes de escribir) y la escribe en el MISMO UPDATE que el estado, con
 *     `cancelledByUserId` = el actor (o null); la hora la pone la base; los salteados (`not-active`, `has-payment`) no
 *     cambian su rastro. Huella estática: las 8 llamadas en 6 archivos pasan `closeSourceFor("<camino>")` con su camino
 *     y las 3 escrituras directas (P7-a, reserva vencida, webhook `cancel-lapsed`) también.
 *   - [AUS-CXL2] Bloqueos: `createTimeBlock` (reservas en pasarela, `payment-hold-block`), `applyDayLock` con «Cancelar»
 *     (`day-lock` + `payment-hold-block`) y `upsertException` CERRADO (`schedule-exception`) → BLOCK + el usuario.
 *   - [AUS-CXL3] Reintento del turnero con el horario ya bloqueado (`startPublicPayRetry`, `public-retry-blocked`) →
 *     BLOCK sin usuario (lo dispara el paciente sin sesión, lo decide el bloqueo).
 *   - [AUS-CXL4] Planes: re-planificar (`plan-replan`), pausar con «Cancelar» (`plan-future`) y archivar sesiones
 *     (`plan-session-archive`) → PLAN + el usuario.
 *   - [AUS-CXL5] Cancelar el plan con un turno cobrado (P7-a, `plan-future-money`): el lote y la escritura directa → PLAN
 *     + el usuario (antes la escritura directa quedaba `UNKNOWN`).
 *   - [AUS-CXL6] Reserva del turnero vencida (`releaseLapsedPublicHoldInTx`, `hold-lapsed`) y el webhook que la cancela
 *     por pago tardío (`applyOnlineChargeToBookingInTx` `cancel-lapsed`, `webhook-cancel-lapsed`) → HOLD_LAPSED sin usuario.
 *
 * En todos: hay una multa del consultorio PRENDIDA (ausente y tardía) y al final no hay ni un `BookingFee` en el
 * consultorio, y la fuente estampada no es de las que pueden llevar cargo (`feeCapableSource` = false).
 *
 * Símbolo real contra Postgres (las actions con `getActor` real y la sesión mockeada), en los tres roles
 * (`test:integration`, `:owner`, `:service`). Lo único falso: la red de Mercado Pago (`installFakeMp`) y el rate limit
 * del reintento (contador en memoria, como `[CF5-PUB]`).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { cancelBookingsInTx } from "@/lib/bookings-cancel-internal";
import { releaseLapsedPublicHoldInTx } from "@/lib/booking-lapsed-hold-internal";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { PUBLIC_HOLD_CAPACITY_MS } from "@/lib/booking-capacity";
import { feeCapableSource, type CancelSource } from "@/lib/booking-close-logic";
import { applyDayLock, createTimeBlock, previewDayLock } from "@/lib/time-blocks";
import { upsertException } from "@/lib/practitioner-schedule";
import { startPublicPayRetry } from "@/lib/public-booking-retry-internal";
import { createPlan as createRealPlan, previewPlan } from "@/lib/plans";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { previewReplanPlan, replanPlan } from "@/lib/plans-move";
import { archivePlanSessions } from "@/lib/plans-edit";
import { changePlanStatus } from "@/lib/plans-lifecycle";
import { connectFakeAccount, installFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { createPlan as createFixturePlan, addPlanBooking } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const DAY_MS = 86_400_000;
/** Hora de pared AR de un día lejano (sin depender del TZ del host). */
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00-03:00`;

// ─── Huella estática (sin base) ──────────────────────────────────────────────────────────────────────────────────

const ROOT = join(__dirname, "..", "..");
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Las 8 llamadas a `cancelBookingsInTx` en 6 archivos (§0.3 / E6), con el camino de `CLOSE_PATH_SOURCE` de cada una. */
const LOT_CALLERS: Record<string, string[]> = {
  "lib/time-blocks.ts": ["payment-hold-block", "day-lock"],
  "lib/practitioner-schedule.ts": ["schedule-exception"],
  "lib/public-booking-retry-internal.ts": ["public-retry-blocked"],
  "lib/plans-move-internal.ts": ["plan-replan"],
  "lib/plans-lifecycle-internal.ts": ["plan-future", "plan-future-money"],
  "lib/plans-edit-internal.ts": ["plan-session-archive"],
};
/** Escrituras directas de CANCELLED del sistema (fuera del lote): archivo → camino. */
const DIRECT_WRITERS: Record<string, string> = {
  "lib/plans-lifecycle-internal.ts": "plan-future-money",
  "lib/booking-lapsed-hold-internal.ts": "hold-lapsed",
  "lib/booking-copago-internal.ts": "webhook-cancel-lapsed",
};

function libFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...libFiles(rel));
    else if (/\.tsx?$/.test(name)) out.push(rel);
  }
  return out;
}

describe.skipIf(!RUN)("[AUS-CXL] los cierres del sistema estampan su fuente y no generan cargo", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  /** Tenant nuevo por test (los planes y los bloqueos chocan si comparten agenda) con la multa del consultorio prendida. */
  async function freshTenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', 500000, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $3)`,
      `auscxl-rule-${uniqueSuffix()}`,
      t.tenantId,
      t.userId
    );
    asUser(t.userId);
    return t;
  }

  type Trail = { status: string; cancelSource: string | null; cancelledByUserId: string | null; cancelledAt: Date | null };
  const trail = async (id: string): Promise<Trail> =>
    db.booking.findUniqueOrThrow({
      where: { id },
      select: { status: true, cancelSource: true, cancelledByUserId: true, cancelledAt: true },
    });

  /** CANCELLED con esa fuente y ese usuario, la hora puesta por la base (entre `since` y ahora) y sin cargo posible. */
  async function expectStamped(id: string, source: CancelSource, byUserId: string | null, since: Date) {
    const t = await trail(id);
    expect([id, t.status, t.cancelSource, t.cancelledByUserId]).toEqual([id, "CANCELLED", source, byUserId]);
    expect(t.cancelledAt).not.toBeNull();
    // Reloj del Docker vs. el del host: margen de 5 s.
    expect(t.cancelledAt!.getTime()).toBeGreaterThanOrEqual(since.getTime() - 5_000);
    expect(t.cancelledAt!.getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
    expect(feeCapableSource(t.cancelSource as CancelSource)).toBe(false);
  }

  const feeCount = () => db.bookingFee.count({ where: { tenantId: T.tenantId } });

  /** Reserva del turnero (`pub:` + PENDING, creada hace `agoMs`) o turno de la agenda (UUID + CONFIRMED). */
  async function booking(o: {
    when: string | Date;
    pub?: boolean;
    patientId: string;
    agoMs?: number;
    paymentStatus?: "UNPAID" | "PAID";
  }): Promise<string> {
    const pub = o.pub !== false;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId: o.patientId,
        scheduledFor: new Date(o.when),
        durationMin: 45,
        status: pub ? "PENDING" : "CONFIRMED",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        idempotencyKey: pub ? `pub:${T.tenantId}:${randomUUID()}` : randomUUID(),
        createdAt: new Date(Date.now() - (o.agoMs ?? 2 * MIN)),
      },
      select: { id: true },
    });
    return b.id;
  }

  // ─── [AUS-CXL1] ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("[AUS-CXL1] cancelBookingsInTx exige la fuente y la estampa", () => {
    beforeEach(async () => {
      T = await freshTenant();
    });
    afterEach(async () => {
      await T?.cleanup();
    });

    it("[AUS-CXL1] estampa la fuente y el actor en el mismo UPDATE; los salteados no cambian; una fuente con cargo tira", async () => {
      const p = await addPatient(db, T);
      const p2 = await addPatient(db, T);
      const a = await booking({ when: "2031-04-01T13:00:00.000Z", pub: false, patientId: p });
      const b = await booking({ when: "2031-04-01T14:00:00.000Z", pub: false, patientId: p2 });
      const paid = await booking({ when: "2031-04-01T15:00:00.000Z", pub: false, patientId: p, paymentStatus: "PAID" });
      const done = await booking({ when: "2031-04-01T16:00:00.000Z", pub: false, patientId: p2 });
      await db.booking.update({ where: { id: done }, data: { status: "CANCELLED", cancelSource: "STAFF", cancelledByUserId: T.userId } });
      const doneBefore = await trail(done);

      // Una fuente que puede llevar cargo NO entra por el lote: tira antes de escribir (la base no la ve).
      await expect(
        runWithRls(T.tenantId, (tx) =>
          cancelBookingsInTx(tx, {
            tenantId: T.tenantId,
            bookingIds: [a],
            reason: "x",
            actorId: T.userId,
            // AUS-CXL-H2: el tipo ya lo frena en `tsc`; el cast prueba el cinturón de runtime (un caller sin tipos).
            cancelSource: "STAFF" as unknown as "BLOCK",
          })
        )
      ).rejects.toThrow(/cancelBookingsInTx/);
      expect((await trail(a)).status).toBe("CONFIRMED");

      const since = new Date();
      const res = await runWithRls(T.tenantId, (tx) =>
        cancelBookingsInTx(tx, {
          tenantId: T.tenantId,
          bookingIds: [a, paid, done],
          reason: "Feriado",
          actorId: T.userId,
          cancelSource: "BLOCK",
        })
      );
      expect(res.cancelled.map((c) => c.id)).toEqual([a]);
      await expectStamped(a, "BLOCK", T.userId, since);
      // Salteados: el cobrado sigue activo sin rastro; el ya cancelado conserva su rastro (STAFF, su hora).
      expect(await trail(paid)).toMatchObject({ status: "CONFIRMED", cancelSource: null, cancelledAt: null });
      expect(await trail(done)).toEqual(doneBefore);

      // Sin actor (el sistema): fuente igual, usuario null.
      await runWithRls(T.tenantId, (tx) =>
        cancelBookingsInTx(tx, { tenantId: T.tenantId, bookingIds: [b], reason: "Plan", actorId: null, cancelSource: "PLAN" })
      );
      await expectStamped(b, "PLAN", null, since);
      expect(await feeCount()).toBe(0);
    });

    it("[AUS-CXL1] huella: las 8 llamadas y las 3 escrituras directas pasan closeSourceFor(<su camino>)", () => {
      // Ninguna llamada nueva sin camino: todo archivo de lib/ que llame a cancelBookingsInTx está en el mapa.
      const callers = libFiles("lib").filter(
        (f) => f !== "lib/bookings-cancel-internal.ts" && /cancelBookingsInTx\(tx,/.test(src(f))
      );
      expect(callers.sort()).toEqual(Object.keys(LOT_CALLERS).sort());
      let calls = 0;
      for (const [file, paths] of Object.entries(LOT_CALLERS)) {
        const blocks = [...src(file).matchAll(/cancelBookingsInTx\(tx, \{([\s\S]*?)\n\s*\}\)/g)].map((m) => m[1]);
        const got = blocks.map((b) => /cancelSource: closeSourceFor\("([a-z-]+)"\)/.exec(b)?.[1] ?? null);
        expect([file, got]).toEqual([file, paths]);
        calls += blocks.length;
      }
      expect(calls).toBe(8);
      for (const [file, path] of Object.entries(DIRECT_WRITERS)) {
        expect([file, src(file).includes(`closeSourceFor("${path}")`)]).toEqual([file, true]);
      }
    });
  });

  // ─── [AUS-CXL2] ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("[AUS-CXL2] bloqueos, candado del día y excepción de horario → BLOCK", () => {
    beforeEach(async () => {
      T = await freshTenant();
    });
    afterEach(async () => {
      await T?.cleanup();
    });

    it("[AUS-CXL2] createTimeBlock anula la reserva en pasarela con BLOCK y el usuario", async () => {
      const DAY = "2031-03-04";
      const hold = await booking({ when: at(DAY, "10:00"), patientId: await addPatient(db, T) });
      const since = new Date();
      const r = await createTimeBlock({
        practitionerId: T.practitionerId,
        startsAt: at(DAY, "09:00"),
        endsAt: at(DAY, "12:00"),
        cancelPaymentHolds: true,
      });
      expect(r.ok).toBe(true);
      await expectStamped(hold, "BLOCK", T.userId, since);
      expect(await feeCount()).toBe(0);
    });

    it("[AUS-CXL2] applyDayLock «Cancelar»: la reserva (payment-hold-block) y el turno de la agenda (day-lock) con BLOCK", async () => {
      const DAY = "2031-03-07";
      const hold = await booking({ when: at(DAY, "10:00"), patientId: await addPatient(db, T) });
      const staff = await booking({ when: at(DAY, "11:00"), pub: false, patientId: await addPatient(db, T) });
      const p = await previewDayLock({ dayKey: DAY, practitionerIds: null, allDay: true });
      if (!p.ok) throw new Error(p.error);
      const since = new Date();
      const r = await applyDayLock({
        dayKey: DAY,
        practitionerIds: null,
        allDay: true,
        bookingsDecision: "cancel",
        expectedAffectedIds: p.data.affected.map((a) => a.id),
      });
      expect(r.ok).toBe(true);
      await expectStamped(hold, "BLOCK", T.userId, since);
      await expectStamped(staff, "BLOCK", T.userId, since);
      expect(await feeCount()).toBe(0);
    });

    it("[AUS-CXL2] upsertException CERRADO anula la reserva en pasarela con BLOCK y el usuario", async () => {
      await db.location.create({ data: { tenantId: T.tenantId, name: "Principal", isPrimary: true } });
      const DAY = "2031-03-03";
      const hold = await booking({ when: "2031-03-03T13:00:00.000Z", patientId: await addPatient(db, T) });
      const since = new Date();
      const r = await upsertException({ practitionerId: T.practitionerId, date: DAY, kind: "CLOSED", cancelPaymentHolds: true });
      expect(r).toMatchObject({ ok: true, data: { paymentHolds: { cancelled: 1 } } });
      await expectStamped(hold, "BLOCK", T.userId, since);
      expect(await feeCount()).toBe(0);
    });
  });

  // ─── [AUS-CXL3] ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("[AUS-CXL3] reintento del turnero con el horario bloqueado → BLOCK sin usuario", () => {
    let fake: InstalledFakeMp | null = null;
    beforeEach(async () => {
      process.env.MP_CONNECT_MODE = "fake";
      T = await freshTenant();
      fake = installFakeMp();
    });
    afterEach(async () => {
      fake?.uninstall();
      fake = null;
      await T?.cleanup();
    });

    it("[AUS-CXL3] startPublicPayRetry anula la reserva bajo un bloqueo con BLOCK y cancelledByUserId null", async () => {
      const acc = await connectFakeAccount(db, T, {});
      const patientId = await addPatient(db, T);
      const when = new Date(Date.now() + 10 * DAY_MS);
      const hold = await booking({ when, patientId });
      await db.onlineCharge.create({
        data: {
          tenantId: T.tenantId,
          origin: "TURNERO",
          kind: "FULL",
          mpAccountId: acc.accountId,
          practitionerId: T.practitionerId,
          patientId,
          bookingId: hold,
          amountCents: 5_000_00,
          copagoBasisCents: 5_000_00,
          expiresAt: new Date(Date.now() + DAY_MS),
          idempotencyKey: `turnero:${hold}`,
        },
      });
      // Un bloqueo que NO anuló la reserva (creado por un camino que no mira reservas).
      await db.timeBlock.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: T.practitionerId,
          startsAt: new Date(when.getTime() - 30 * MIN),
          endsAt: new Date(when.getTime() + 2 * 60 * MIN),
          reason: "Capacitación",
          createdById: T.userId,
        },
      });
      const since = new Date();
      const r = await startPublicPayRetry(hold);
      expect(r).toMatchObject({ kind: "status", reason: "blocked" });
      await expectStamped(hold, "BLOCK", null, since);
      expect(await feeCount()).toBe(0);
    });
  });

  // ─── [AUS-CXL4] / [AUS-CXL5] ───────────────────────────────────────────────────────────────────────────────────

  const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
  const MAR_VIE_15 = {
    v: 1 as const,
    frequency: "weekly" as const,
    slots: [
      { dow: 2 as const, startMin: 900 },
      { dow: 5 as const, startMin: 900 },
    ],
  };
  function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
    return p.rows.map((r) => {
      switch (r.defaultResolution) {
        case "move":
          return { index: r.index, kind: "move", at: r.suggestion };
        case "adopt":
          return { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt };
        default:
          return { index: r.index, kind: r.defaultResolution };
      }
    });
  }
  /** Plan real por el motor (`previewPlan` + `createPlan`): 6 sesiones los lunes 10:00 AR desde 2030-01-07. */
  async function realPlan(totalSessions = 6) {
    const patientId = await addPatient(db, T);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId: T.practitionerId,
      serviceId: T.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey: "2030-01-07",
      totalSessions,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: 500_000 },
      rows: [],
      stateToken: "x",
    };
    const p = await previewPlan(input);
    if (!p.ok) throw new Error(`preview: ${p.error}`);
    const r = await createRealPlan({ ...input, stateToken: p.preview.stateToken, rows: acceptDefaults(p.preview) });
    if (!r.ok) throw new Error(`createPlan: ${JSON.stringify(r)}`);
    const sessions = await db.session.findMany({
      where: { programId: r.programId },
      orderBy: { index: "asc" },
      select: { id: true, index: true, bookings: { select: { id: true, status: true } } },
    });
    const program = await db.treatmentProgram.findUniqueOrThrow({ where: { id: r.programId }, select: { updatedAt: true } });
    return { programId: r.programId, sessions, updatedAt: program.updatedAt.toISOString() };
  }
  /** Plan vinculado de la factory: `bookings` turnos futuros (2031) en el instante de su sesión. */
  let futureSlot = 0;
  async function linkedPlan(o: { sessions: number; bookings: number }) {
    const p = await createFixturePlan(db, T, { sessions: o.sessions });
    const bookingIds: string[] = [];
    for (const sessionId of p.sessionIds.slice(0, o.bookings)) {
      const when = new Date(Date.UTC(2031, 0, 6, 13) + ++futureSlot * 3_600_000);
      await db.session.update({ where: { id: sessionId }, data: { scheduledFor: when } });
      bookingIds.push(await addPlanBooking(db, T, { programId: p.programId, sessionId, patientId: p.patientId, scheduledFor: when }));
    }
    const prog = await db.treatmentProgram.findUniqueOrThrow({ where: { id: p.programId } });
    return { ...p, bookingIds, updatedAt: prog.updatedAt.toISOString() };
  }

  describe("[AUS-CXL4] planes: re-planificar, pausar con «Cancelar» y archivar sesiones → PLAN", () => {
    beforeEach(async () => {
      T = await freshTenant();
    });
    afterEach(async () => {
      await T?.cleanup();
    });

    it("[AUS-CXL4] replanPlan cancela los futuros impagos con PLAN y el usuario", async () => {
      const { programId, sessions } = await realPlan();
      const req = { programId, fromSessionId: sessions[2].id, schedule: MAR_VIE_15, startDayKey: "2030-01-22" };
      const toCancel = sessions.slice(2).flatMap((s) => s.bookings.filter((b) => b.status === "CONFIRMED").map((b) => b.id));
      expect(toCancel.length).toBe(4);
      const p = await previewReplanPlan(req);
      if (!p.ok) throw new Error(JSON.stringify(p));
      const since = new Date();
      const r = await replanPlan({ ...req, rows: acceptDefaults(p.preview), stateToken: p.preview.stateToken });
      expect(r).toMatchObject({ ok: true, data: { cancelledBookings: 4 } });
      for (const id of toCancel) await expectStamped(id, "PLAN", T.userId, since);
      expect(await feeCount()).toBe(0);
    });

    it("[AUS-CXL4] changePlanStatus PAUSED con «Cancelar» (plan-future) → PLAN y el usuario", async () => {
      const p = await linkedPlan({ sessions: 3, bookings: 2 });
      const since = new Date();
      const r = await changePlanStatus({ programId: p.programId, expectedUpdatedAt: p.updatedAt, to: "PAUSED", futureBookings: "cancel" });
      expect(r).toMatchObject({ ok: true, data: { bookings: { cancelled: 2 } } });
      for (const id of p.bookingIds) await expectStamped(id, "PLAN", T.userId, since);
      expect(await feeCount()).toBe(0);
    });

    it("[AUS-CXL4] archivePlanSessions cancela el turno impago de la sesión archivada con PLAN y el usuario", async () => {
      const { programId, sessions, updatedAt } = await realPlan(4);
      const target = sessions[3].bookings.find((b) => b.status === "CONFIRMED")!.id;
      const since = new Date();
      const r = await archivePlanSessions({ programId, expectedUpdatedAt: updatedAt, sessionIds: [sessions[3].id] });
      expect(r).toMatchObject({ ok: true, data: { cancelledBookings: 1 } });
      await expectStamped(target, "PLAN", T.userId, since);
      expect(await feeCount()).toBe(0);
    });
  });

  describe("[AUS-CXL5] cancelar el plan con un turno cobrado (P7-a) → PLAN en el lote y en la escritura directa", () => {
    beforeEach(async () => {
      T = await freshTenant();
    });
    afterEach(async () => {
      await T?.cleanup();
    });

    it("[AUS-CXL5] el impago (lote) y el cobrado a mano (escritura directa P7-a) quedan PLAN + el usuario", async () => {
      const p = await linkedPlan({ sessions: 3, bookings: 2 });
      await db.booking.update({ where: { id: p.bookingIds[1] }, data: { paymentStatus: "PAID" } });
      const since = new Date();
      const r = await changePlanStatus({ programId: p.programId, expectedUpdatedAt: p.updatedAt, to: "CANCELLED" });
      expect(r).toMatchObject({ ok: true, data: { status: "CANCELLED", bookings: { cancelled: 2 } } });
      await expectStamped(p.bookingIds[0], "PLAN", T.userId, since);
      await expectStamped(p.bookingIds[1], "PLAN", T.userId, since);
      // La plata queda en el turno (P7-a): el rastro no la toca.
      expect((await db.booking.findUniqueOrThrow({ where: { id: p.bookingIds[1] } })).paymentStatus).toBe("PAID");
      expect(await feeCount()).toBe(0);
    });
  });

  // ─── [AUS-CXL6] ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("[AUS-CXL6] reserva vencida y webhook cancel-lapsed → HOLD_LAPSED sin usuario", () => {
    beforeEach(async () => {
      T = await freshTenant();
    });
    afterEach(async () => {
      await T?.cleanup();
    });

    it("[AUS-CXL6] releaseLapsedPublicHoldInTx libera la reserva vencida con HOLD_LAPSED y cancelledByUserId null", async () => {
      const patientId = await addPatient(db, T);
      const when = new Date("2031-05-05T13:00:00.000Z");
      const hold = await booking({ when, patientId, agoMs: PUBLIC_HOLD_CAPACITY_MS + 5 * MIN });
      const since = new Date();
      const released = await runWithRls(T.tenantId, (tx) =>
        releaseLapsedPublicHoldInTx(tx, {
          tenantId: T.tenantId,
          hold: { id: hold, practitionerId: T.practitionerId, scheduledFor: when, roomId: null },
          now: new Date(),
        })
      );
      expect(released?.id).toBe(hold);
      await expectStamped(hold, "HOLD_LAPSED", null, since);
      expect(await feeCount()).toBe(0);
    });

    it("[AUS-CXL6] el webhook cancel-lapsed cancela la reserva pagada fuera de término con HOLD_LAPSED y sin usuario", async () => {
      const patientId = await addPatient(db, T);
      const hold = await booking({ when: "2031-05-06T13:00:00.000Z", patientId, agoMs: PUBLIC_HOLD_CAPACITY_MS + 5 * MIN });
      const since = new Date();
      const out = await runWithRls(T.tenantId, (tx) =>
        applyOnlineChargeToBookingInTx(tx, { tenantId: T.tenantId, bookingId: hold, effect: "cancel-lapsed", copagoBasisCents: null })
      );
      expect(out).toEqual({ written: true });
      await expectStamped(hold, "HOLD_LAPSED", null, since);
      // Un turno ya CONFIRMED no lo toca (precondición del UPDATE) y su rastro sigue vacío.
      const confirmed = await booking({ when: "2031-05-06T15:00:00.000Z", pub: false, patientId });
      const none = await runWithRls(T.tenantId, (tx) =>
        applyOnlineChargeToBookingInTx(tx, { tenantId: T.tenantId, bookingId: confirmed, effect: "cancel-lapsed", copagoBasisCents: null })
      );
      expect(none).toEqual({ written: false });
      expect(await trail(confirmed)).toMatchObject({ status: "CONFIRMED", cancelSource: null, cancelledAt: null });
      expect(await feeCount()).toBe(0);
    });
  });
});
