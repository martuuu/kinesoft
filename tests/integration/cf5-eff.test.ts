/**
 * [CF5-EFF] El turno EFECTIVO de un cobro online en todas las lecturas de plata (CF5 · MON-W1, sesión EFF; diseño
 * `cf5-design-mon.md` §0 F9, §3.2, §6 y D-CF5-14). Corre en los 3 roles (`test:integration` = `kinesoft_app` con RLS,
 * `:owner` = BYPASSRLS como prod, `:service`) y con TZ=UTC.
 *
 * Desde M26 un cobro PAID sin turno vivo se imputa a otro turno impago del mismo paciente y profesional: vale para
 * `COALESCE("imputedBookingId","bookingId")` con el efecto `COALESCE("imputedKind","kind")`. Las lecturas que filtraban
 * por `c."bookingId"` lo seguían contando en el turno de ORIGEN (cancelado) y no en el destino.
 *
 *   [CF5-EFF1] Caja con una imputación parcial y después el cobro a mano del resto: manual = copago − imputado (antes:
 *              el copago entero, y el cobro imputado ya sumaba como online → la plata dos veces). Un FULL imputado como
 *              parcial resta igual. Una imputación HECHA DESPUÉS del cobro a mano no resta («visto al cobrar» =
 *              `COALESCE(imputedAt, settledAt) <= copagoPaidAt`). Caja total = Ingresos (extiende `[CF2-PS2-2]`).
 *   [CF5-EFF2] PEND-b con una seña imputada y reintegrada después del cobro a mano: el percibido es solo el resto.
 *   [CF5-EFF3] `loadBookingForLink` (vía `getPaymentLinkSuggestions` y `createPaymentLink`): un FULL imputado cuenta como
 *              «ya cobrado» en el destino; uno parcial deja «lo que falta» = copago − imputado.
 *   [CF5-EFF4] D-CF5-14: el saldo P7 cuenta la seña (también la imputada) de un turno impago del plan como cobrado.
 *
 * Símbolos REALES (`collectedGroupsInTx`, `getRevenue`, `getPatientBookingsAll` + `billingSummary`,
 * `getPaymentLinkSuggestions`, `createPaymentLink`, `getPlanDetail`). Los cobros se siembran por SQL con el owner (molde
 * de pend-b): nacen ACTIVE, se pagan por UPDATE (el trigger de M18/M26 mantiene `onlineDepositCents`), el turno de origen
 * se cancela y la imputación se escribe por SQL (`imputed*`): la valida el guard de M26 (destino vivo del mismo
 * profesional y paciente, origen muerto, una sola vez). La action de imputar es de IMP (MON-W2): acá solo se prueba que
 * las LECTURAS respetan lo que la base ya garantiza. Se mockean la sesión de Supabase, `next/cache` y la red de MP
 * (`installFakeMp`).
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getRevenue } from "@/lib/dashboard";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { runWithRls } from "@/lib/rls";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import type { CollectedGroup } from "@/lib/caja-types";
import { getPatientBookingsAll } from "@/lib/patients";
import { billingSummary } from "@/components/planes/plan-booking-groups";
import { createPaymentLink, getPaymentLinkSuggestions } from "@/lib/payment-links";
import { PAYMENT_LINK_COPY } from "@/lib/online-payments-copy";
import { PAYMENT_LINK_EXTRA_COPY as X } from "@/lib/payment-links-logic";
import { getPlanDetail } from "@/lib/plans-read";
import { addPlanBooking, createPlan } from "@/tests/helpers/plan-factory";
import { addPatient, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import { connectFakeAccount, installFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const $ = (pesos: number) => pesos * 100;
const NOW = ar("2026-10-20T18:00:00");

describe.skipIf(!RUN)("[CF5-EFF] turno efectivo de un cobro en las lecturas de plata", () => {
  let db: PrismaClient;
  let fake: InstalledFakeMp;
  const tenants: EphemeralTenant[] = [];
  const accountOf = new Map<string, string>();
  let seq = 0;

  async function tenant(opts: Parameters<typeof createEphemeralTenant>[1] = {}) {
    const t = await createEphemeralTenant(db, opts);
    tenants.push(t);
    accountOf.set(t.tenantId, (await connectFakeAccount(db, t, { linksDelegated: true })).accountId);
    return t;
  }

  async function booking(
    t: EphemeralTenant,
    patientId: string,
    o: { copagoCents: number; status?: "CONFIRMED" | "COMPLETED"; at?: Date }
  ) {
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: o.at ?? new Date(Date.UTC(2026, 9, 1, 12) + ++seq * 3_600_000),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: o.status ?? "COMPLETED",
        copagoCents: o.copagoCents,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro del turnero ACTIVE sobre `bookingId` (FULL o seña), sobre la cuenta conectada del consultorio. */
  async function charge(t: EphemeralTenant, o: { patientId: string; bookingId: string; kind: "FULL" | "DEPOSIT"; amountCents: number }) {
    const id = `cf5eff-oc-${randomUUID()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, "expiresAt", "idempotencyKey", "updatedAt")
      VALUES (${id}, ${t.tenantId}, 'TURNERO'::"OnlineChargeOrigin", ${o.kind}::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
        ${accountOf.get(t.tenantId)!}, ${t.practitionerId}, ${o.patientId}, ${o.bookingId}, ${o.amountCents}, 'ARS',
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`cf5eff:${randomUUID()}`}, now() AT TIME ZONE 'UTC')`;
    return id;
  }

  async function pay(id: string, at: Date) {
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpPaymentId" = ${String(80_000 + ++seq)},
        "mpStatus" = 'approved', "paidAmountCents" = "amountCents",
        "approvedAt" = (${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'),
        "settledAt" = (${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'),
        "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
  }

  async function refund(id: string, at: Date) {
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'REFUNDED'::"OnlineChargeStatus", "mpStatus" = 'refunded',
        "refundedAt" = (${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'), "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
  }

  async function cancelBooking(id: string) {
    await db.booking.update({ where: { id }, data: { status: "CANCELLED" } });
  }

  /** La imputación tal como la escribe IMP (una vez; el guard de M26 valida destino, origen y estado). */
  async function impute(id: string, target: string, kind: "FULL" | "DEPOSIT", at: Date, by: string) {
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET "imputedBookingId" = ${target}, "imputedKind" = ${kind}::"OnlineChargeKind",
        "imputedAt" = (${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'), "imputedByUserId" = ${by},
        "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
  }

  /** Cobro PAID sobre un turno de origen que después se cancela (pago fuera de término / turno cancelado). */
  async function orphanPaid(t: EphemeralTenant, patientId: string, kind: "FULL" | "DEPOSIT", amountCents: number, paidAt: Date) {
    const source = await booking(t, patientId, { copagoCents: amountCents, status: "CONFIRMED" });
    const id = await charge(t, { patientId, bookingId: source, kind, amountCents });
    await pay(id, paidAt);
    await cancelBooking(source);
    return { id, source };
  }

  /** Cobro a mano tal como lo deja `setBookingCopagoPaid` (M3a + M12): PAID, fecha, medio y quién cobró. */
  async function markManual(bookingId: string, at: Date, by: string) {
    await db.$executeRaw`
      UPDATE "Booking" SET "paymentStatus" = 'PAID'::"PaymentStatus", "copagoPaidAt" = (${at.toISOString()}::timestamptz AT TIME ZONE 'UTC'),
        "copagoPaymentMethod" = 'CASH'::"BookingPaymentMethod", "copagoCollectedById" = ${by}
      WHERE id = ${bookingId}`;
  }

  beforeAll(async () => {
    db = ownerClient();
    fake = installFakeMp();
  }, 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    usePassthroughUnstableCache();
    asAnonymous();
  });

  afterAll(async () => {
    fake?.uninstall();
    if (!db) return;
    for (const t of tenants) await t.cleanup();
    await db.$disconnect();
  });

  it("[CF5-EFF1] Caja: imputación parcial + cobro a mano = copago − imputado; imputada después no resta; Caja = Ingresos", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);

    // B: seña de $3.000 de un turno cancelado, imputada parcial (DEPOSIT) el 10/10 10:00; el resto a mano a las 18:00.
    const x = await orphanPaid(T, P, "DEPOSIT", $(3_000), ar("2026-10-05T09:00:00"));
    const B = await booking(T, P, { copagoCents: $(10_000) });
    await impute(x.id, B, "DEPOSIT", ar("2026-10-10T10:00:00"), T.userId);
    await markManual(B, ar("2026-10-10T18:00:00"), T.userId);

    // C: un pago TOTAL ($4.000) de un turno cancelado, imputado como PARCIAL a un turno de $9.000.
    const y = await orphanPaid(T, P, "FULL", $(4_000), ar("2026-10-06T09:00:00"));
    const C = await booking(T, P, { copagoCents: $(9_000) });
    await impute(y.id, C, "DEPOSIT", ar("2026-10-11T10:00:00"), T.userId);
    await markManual(C, ar("2026-10-11T18:00:00"), T.userId);

    // D (control de «visto al cobrar»): seña acreditada el 7/10, ANTES del cobro a mano (12/10), pero imputada DESPUÉS
    // (13/10): la recepción cobró el copago entero; esa seña no se resta (es un reintegro pendiente). Con solo
    // `settledAt` se restaría.
    const z = await orphanPaid(T, P, "DEPOSIT", $(1_000), ar("2026-10-07T09:00:00"));
    const D = await booking(T, P, { copagoCents: $(6_000) });
    await markManual(D, ar("2026-10-12T18:00:00"), T.userId);
    await impute(z.id, D, "DEPOSIT", ar("2026-10-13T10:00:00"), T.userId);

    // El trigger de M26 ya movió la seña efectiva (lo que cada lectura tiene que respetar).
    const dep = await db.booking.findMany({ where: { id: { in: [x.source, B, y.source, C, z.source, D] } }, select: { id: true, onlineDepositCents: true } });
    expect(Object.fromEntries(dep.map((r) => [r.id, r.onlineDepositCents]))).toEqual({
      [x.source]: 0, [B]: $(3_000), [y.source]: 0, [C]: $(4_000), [z.source]: 0, [D]: $(1_000),
    });

    const month = revenuePeriod("month", NOW);
    const groups = await runWithRls(T.tenantId, (tx) => collectedGroupsInTx(tx, T.tenantId, month, { includeInsurer: true }));
    const sumOf = (s: CollectedGroup["source"], day?: string) =>
      groups.filter((g) => g.source === s && (!day || g.dayKey === day)).reduce((a, g) => a + g.amountCents, 0);
    expect({
      b: sumOf("manual", "2026-10-10"),
      c: sumOf("manual", "2026-10-11"),
      d: sumOf("manual", "2026-10-12"),
    }).toEqual({ b: $(7_000), c: $(5_000), d: $(6_000) });
    // Lo online son los tres cobros por `approvedAt`, una sola vez (al profesional del cobro, inmutable).
    expect(sumOf("online")).toBe($(8_000));

    // Caja total = Ingresos ([CF2-PS2-2]): misma regla en las dos SQL.
    asUser(T.userId);
    const rev = await getRevenue("month");
    if (!rev.ok) throw new Error(rev.error);
    expect({ manual: sumOf("manual"), online: sumOf("online") }).toEqual({ manual: rev.data.manualCents, online: rev.data.mpCents });
    expect(rev.data.manualCents + rev.data.mpCents).toBe($(10_000 + 9_000 + 6_000 + 1_000));
  });

  it("[CF5-EFF2] PEND-b: seña imputada y reintegrada después del cobro a mano → percibido = solo el resto", async () => {
    vi.useRealTimers();
    const T = await tenant();
    const P = await addPatient(db, T);

    const x = await orphanPaid(T, P, "DEPOSIT", $(3_000), ar("2026-10-01T09:00:00"));
    const B = await booking(T, P, { copagoCents: $(10_000) });
    await impute(x.id, B, "DEPOSIT", ar("2026-10-02T10:00:00"), T.userId);
    await markManual(B, ar("2026-10-02T18:00:00"), T.userId);
    await refund(x.id, ar("2026-10-03T10:00:00"));

    // Control: imputada DESPUÉS del cobro a mano y reintegrada → la recepción cobró el copago entero ($5.000).
    const y = await orphanPaid(T, P, "DEPOSIT", $(2_000), ar("2026-10-01T09:30:00"));
    const C = await booking(T, P, { copagoCents: $(5_000) });
    await markManual(C, ar("2026-10-04T18:00:00"), T.userId);
    await impute(y.id, C, "DEPOSIT", ar("2026-10-05T10:00:00"), T.userId);
    await refund(y.id, ar("2026-10-06T10:00:00"));

    asUser(T.userId);
    const res = await getPatientBookingsAll(P);
    const byId = new Map(res.rows.map((r) => [r.id, r]));
    expect([byId.get(B)!.refundedDepositAfterCollectCents, byId.get(C)!.refundedDepositAfterCollectCents]).toEqual([$(3_000), 0]);
    const only = (id: string) => billingSummary([byId.get(id)!], { grouped: false }).copagoPaidCents;
    expect([only(B), only(C)]).toEqual([$(7_000), $(5_000)]);
    // Los turnos de origen (cancelados) ya no muestran la seña: se fue con la imputación.
    expect([byId.get(x.source)?.onlineDepositCents ?? 0, byId.get(y.source)?.onlineDepositCents ?? 0]).toEqual([0, 0]);
  });

  it("[CF5-EFF3] link de pago: un FULL imputado = ya cobrado; uno parcial deja lo que falta", async () => {
    vi.useRealTimers();
    const T = await tenant();
    const P = await addPatient(db, T);
    asUser(T.userId);

    // Exacto (FULL): el destino quedó cubierto por Mercado Pago aunque su `paymentStatus` todavía no lo diga (eso lo
    // marca IMP en la misma tx): ningún link nuevo encima.
    const x = await orphanPaid(T, P, "FULL", $(20_000), ar("2026-10-01T09:00:00"));
    const B = await booking(T, P, { copagoCents: $(20_000), status: "CONFIRMED", at: new Date(Date.now() + 86_400_000) });
    await impute(x.id, B, "FULL", ar("2026-10-02T10:00:00"), T.userId);
    expect(await getPaymentLinkSuggestions({ bookingId: B })).toMatchObject({ ok: true, data: { blocked: PAYMENT_LINK_COPY.alreadyPaid } });
    const r = await createPaymentLink({
      patientId: P,
      bookingId: B,
      practitionerId: T.practitionerId,
      purpose: "REST",
      concept: "Sesión imputada",
      idempotencyKey: randomUUID(),
    });
    expect(r).toEqual({ ok: false, error: PAYMENT_LINK_COPY.alreadyPaid });
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, origin: "LINK" } })).toBe(0);

    // Parcial: un pago total de $5.000 imputado como seña a un turno de $20.000 → falta $15.000, sin «Total».
    const y = await orphanPaid(T, P, "FULL", $(5_000), ar("2026-10-01T09:30:00"));
    const C = await booking(T, P, { copagoCents: $(20_000), status: "CONFIRMED", at: new Date(Date.now() + 2 * 86_400_000) });
    await impute(y.id, C, "DEPOSIT", ar("2026-10-02T11:00:00"), T.userId);
    expect(await getPaymentLinkSuggestions({ bookingId: C })).toEqual({
      ok: true,
      data: { remainingCents: $(15_000), totalCents: $(20_000), depositPaidCents: $(5_000), canTotal: false, accountKind: "PRACTITIONER", blocked: null, canDeposit: true },
    });
    // El turno de origen sigue cancelado: el cobro que se fue no lo «revive» ni lo cubre.
    expect(await getPaymentLinkSuggestions({ bookingId: y.source })).toMatchObject({ ok: true, data: { blocked: X.bookingInactive, depositPaidCents: 0 } });
  });

  it("[CF5-EFF4] D-CF5-14: el saldo P7 cuenta la seña (propia o imputada) de un turno impago del plan", async () => {
    vi.useRealTimers();
    const K = await tenant({ vertical: "KINESIOLOGY", plan: "FREE" });
    const P = await addPatient(db, K);
    // PER_SESSION $5.000 × 3 sesiones; las dos primeras realizadas (devengado $10.000).
    const plan = await createPlan(db, K, { patientId: P, sessions: 3 });
    await db.session.updateMany({ where: { id: { in: plan.sessionIds.slice(0, 2) } }, data: { completedAt: new Date() } });
    const pb = (sessionId: string, status: "CONFIRMED" | "COMPLETED") =>
      addPlanBooking(db, K, { patientId: P, programId: plan.programId, sessionId, status, copagoCents: $(5_000), pricedByPlan: true });
    const b1 = await pb(plan.sessionIds[0], "COMPLETED");
    const b2 = await pb(plan.sessionIds[1], "COMPLETED");
    await pb(plan.sessionIds[2], "CONFIRMED");

    // b1: seña propia de $2.000 (turnero). b2: un pago de $1.500 de un turno suelto cancelado, imputado como seña.
    await pay(await charge(K, { patientId: P, bookingId: b1, kind: "DEPOSIT", amountCents: $(2_000) }), ar("2026-10-01T09:00:00"));
    const x = await orphanPaid(K, P, "FULL", $(1_500), ar("2026-10-01T10:00:00"));
    await impute(x.id, b2, "DEPOSIT", ar("2026-10-02T10:00:00"), K.userId);

    asUser(K.userId);
    const d = await getPlanDetail({ programId: plan.programId });
    if (!d.ok) throw new Error(d.error);
    expect(d.data.balance).toMatchObject({
      accruedCents: $(10_000),
      collectedCents: $(3_500),
      inProcessCents: 0,
      pendingCents: $(6_500),
      creditCents: 0,
    });
  });
});
