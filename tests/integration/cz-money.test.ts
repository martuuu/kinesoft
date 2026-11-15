/**
 * [CZ-$] CZ W1 · plata y portal (server), brief CZ 35.4 nota (e), contra Postgres en los 3 roles. Símbolos reales:
 *  - `getBookingFees` (→ `bookingFeesInTx` → `loadFeeFactsInTx` / `feeViewRowsInTx`): la sección del cargo del drawer.
 *  - `loadClinicHomeExtras` / `portalFeeDueCents`: el Inicio del portal.
 *  - `getPortalBookingDetail` (→ `detailFor` → `loadMoney`) y `portalBookingFeeOf`: el detalle del turno del portal.
 * Se mockea solo la sesión (`asUser`). Lo que se afirma es lo observable: el DTO que sale.
 *
 *  - [CZ-$5] ZB-4/22: `portalBookingFeeOf` por allow-list (sin perdonados ni valores fuera de vocabulario).
 *  - [CZ-$6] ZA-5: `copagoCollected` en la sección del cargo (cobrado a mano sí; pagado total online o sin pagar, no).
 *  - [CZ-$8] ZA-3 (BC3): `depositRefundedAt` / `depositRefundedCents` de la sección cuando la seña que consumió el cargo
 *    vivo se reintegró DESPUÉS desde MP (topeado en lo consumido).
 *  - [CZ-$9] ZB-13: `feeDueCents` = Σ lo que se debe de los cargos PENDING propios = Σ `owedCents` de Pagos, y NO entra
 *    en `dueCents` (sin doble conteo).
 *  - [CZ-$10] ZB-4/22: `PortalBookingDetailDTO.fee` del turno cerrado (cancelado / ausente) con cargo vivo; null en uno
 *    activo, perdonado o sin cargo; allow-list del DTO intacta.
 * ([CZ-$7] es el ajuste de `[AUS-MAIL6]` en `tests/unit/aus-mail.test.ts`.)
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getBookingFees } from "@/lib/booking-fees";
import { loadClinicHomeExtras, portalFeeDueCents } from "@/components/portal/clinic/home-data";
import { getPortalAccount } from "@/lib/portal-account";
import { loadPortalPayments } from "@/lib/portal-payments-internal";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { getPortalBookingDetail, portalBookingFeeOf, PORTAL_BOOKING_DETAIL_KEYS } from "@/lib/portal-bookings-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { connectFakeAccount } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const FEE = 5_000_00;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;

describe("[CZ-$5] portalBookingFeeOf (allow-list)", () => {
  it("pendiente con seña: multa entera y lo que se cobra aparte; solo las cuatro claves", () => {
    const f = portalBookingFeeOf({ kind: "LATE_CANCEL", status: "PENDING", amountCents: FEE, depositAppliedCents: 1_000_00 });
    expect(f).toEqual({ kind: "LATE_CANCEL", amountCents: FEE, status: "PENDING", owedCents: 4_000_00 });
    expect(Object.keys(f!).sort()).toEqual(["amountCents", "kind", "owedCents", "status"]);
    expect(portalBookingFeeOf({ kind: "NO_SHOW", status: "PAID", amountCents: FEE, depositAppliedCents: 0 })).toEqual({
      kind: "NO_SHOW",
      amountCents: FEE,
      status: "PAID",
      owedCents: 0,
    });
  });

  it("perdonado, fuera de vocabulario o sin fila → null", () => {
    expect(portalBookingFeeOf({ kind: "NO_SHOW", status: "WAIVED", amountCents: FEE, depositAppliedCents: 0 })).toBeNull();
    expect(portalBookingFeeOf({ kind: "OTRO", status: "PENDING", amountCents: FEE, depositAppliedCents: 0 })).toBeNull();
    expect(portalBookingFeeOf({ kind: "NO_SHOW", status: "RARO", amountCents: FEE, depositAppliedCents: 0 })).toBeNull();
    expect(portalBookingFeeOf(null)).toBeNull();
  });
});

describe.skipIf(!RUN)("[CZ-$] plata y portal contra Postgres", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let accountId = "";
  let ruleId = "";
  let slug = "";
  let me = "";
  let mePatient = "";
  let otherPatient = "";
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    slug = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true } })).slug;
    me = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    mePatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId, email: `${me}@test.local` });
    await db.patient.update({ where: { id: mePatient }, data: { userId: me } });
    otherPatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    accountId = (await connectFakeAccount(db, T, { practitionerId: T.practitionerId })).accountId;
    ruleId = (
      await db.absenceFeeRule.create({
        data: {
          tenantId: T.tenantId,
          practitionerId: null,
          active: true,
          amountKind: "FIXED",
          fixedCents: FEE,
          onNoShow: true,
          onLateCancel: true,
          chargeViaMp: false,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          createdByUserId: T.userId,
        },
        select: { id: true },
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    if (db) {
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: me } }).catch(() => {});
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  type Copago = { paymentStatus: "UNPAID" | "PAID"; copagoPaymentMethod?: "CASH" | "MERCADO_PAGO" | null; copagoCollectedById?: string | null };

  /** Turno pasado; con `close`, ausente (el trigger estampa el rastro). */
  async function seedBooking(o: { patientId?: string; close?: "NO_SHOW" | null; copago?: Copago } = {}) {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: o.patientId ?? mePatient,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 3 * DAY + slot * 3_600_000),
        durationMin: 45,
        status: "CONFIRMED",
        copagoCents: 20_000_00,
        paymentStatus: o.copago?.paymentStatus ?? "UNPAID",
        copagoPaymentMethod: o.copago?.copagoPaymentMethod ?? null,
        copagoCollectedById: o.copago?.copagoCollectedById ?? null,
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    if (o.close !== null) await db.booking.update({ where: { id: b.id }, data: { status: o.close ?? "NO_SHOW" } });
    return b;
  }

  /** Cargo del turno como lo deja AUS-FEE (PENDING, o PAID si la seña lo cubre). */
  async function seedFee(b: { id: string }, o: { patientId?: string; deposit?: number; waived?: boolean } = {}) {
    const deposit = Math.min(o.deposit ?? 0, FEE);
    const covered = deposit >= FEE;
    const fee = await db.bookingFee.create({
      data: {
        tenantId: T.tenantId,
        bookingId: b.id,
        patientId: o.patientId ?? mePatient,
        practitionerId: T.practitionerId,
        kind: "NO_SHOW",
        ruleId,
        amountCents: FEE,
        depositAppliedCents: deposit,
        status: covered ? "PAID" : "PENDING",
        paidVia: covered ? "DEPOSIT" : null,
        paidAt: covered ? new Date() : null,
        origin: "STAFF",
        idempotencyKey: `fee:${randomUUID()}`,
        createdByUserId: T.userId,
      },
      select: { id: true },
    });
    if (o.waived) {
      await db.bookingFee.update({
        where: { id: fee.id },
        data: { status: "WAIVED", waivedAt: new Date(), waivedByUserId: T.userId, waiveReason: "manual" },
      });
    }
    return fee.id;
  }

  /** Seña del turno ya PAID (LINK ACTIVE → PAID por SQL, como `aus-fee`). */
  async function paidDeposit(bookingId: string, amount: number) {
    const id = `czm-oc-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, 'LINK', 'DEPOSIT', 'ACTIVE', $3, $4, $5, $6, $7, 'ARS', 'Seña', $8, $9,
               ${NOW_SQL} + interval '1 day', $10, ${NOW_SQL} - interval '1 hour', ${NOW_SQL})`,
      id,
      T.tenantId,
      accountId,
      T.practitionerId,
      mePatient,
      bookingId,
      amount,
      randomBytes(16).toString("base64url"),
      T.userId,
      `link:${randomUUID()}`
    );
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW_SQL},
         "settledAt" = ${NOW_SQL}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "rawPayload" = '{}'::jsonb, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id,
      String(Math.floor(Math.random() * 1e9))
    );
    return id;
  }

  /**
   * El dueño de la cuenta devuelve la seña desde el panel de MP (el webhook la deja REFUNDED; el cargo no cambia).
   * W1-REV: el default va 1 s DESPUÉS de `now()`. `BookingFee.createdAt` lo pone el motor de Prisma con el reloj del
   * host y `now()` es el reloj del contenedor: con el reintegro pegado al alta del cargo (el caso «big»), unos ms de
   * desfase dejaban `refundedAt < createdAt` y [CZ-$8] fallaba 1 de cada pocas corridas (visto en el revisor de W1).
   */
  async function refundFromPanel(chargeId: string, at = `${NOW_SQL} + interval '1 second'`) {
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'REFUNDED', "refundedAt" = ${at}, "mpStatus" = 'refunded', "updatedAt" = ${NOW_SQL}
        WHERE id = $1`,
      chargeId
    );
  }

  async function feesOf(bookingId: string) {
    asUser(T.userId);
    const r = await getBookingFees(bookingId);
    if (!r.ok) throw new Error(`getBookingFees: ${JSON.stringify(r)}`);
    return r.data;
  }

  it("[CZ-$6] ZA-5: `copagoCollected` = cobrado a mano (no el pagado total online ni sin pagar)", async () => {
    const cash = await seedBooking({ copago: { paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCollectedById: T.userId } });
    const online = await seedBooking({ copago: { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null } });
    const unpaid = await seedBooking({});
    expect((await feesOf(cash.id)).copagoCollected).toBe(true);
    expect((await feesOf(online.id)).copagoCollected).toBe(false);
    expect((await feesOf(unpaid.id)).copagoCollected).toBe(false);
  });

  it("[CZ-$8] ZA-3 (BC3): la seña que consumió el cargo se reintegró desde MP → `depositRefundedAt`; el cargo no cambia", async () => {
    const b = await seedBooking({});
    const dep = await paidDeposit(b.id, 1_000_00);
    const feeId = await seedFee(b, { deposit: 1_000_00 });
    expect(await feesOf(b.id)).toMatchObject({ depositRefundedAt: null, depositRefundedCents: 0 });
    await refundFromPanel(dep);
    const after = await feesOf(b.id);
    expect(after.depositRefundedAt).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(after.depositRefundedAt!))).toBe(false);
    expect(after.depositRefundedCents).toBe(1_000_00);
    expect(after.fees.find((f) => f.id === feeId)).toMatchObject({ status: "PENDING", amountCents: FEE, depositAppliedCents: 1_000_00 });
    const row = await db.bookingFee.findUniqueOrThrow({ where: { id: feeId } });
    expect(row).toMatchObject({ status: "PENDING", depositAppliedCents: 1_000_00 });

    // El $X se topea en lo que el cargo consumió: un cobro de 8.000 reintegrado del que el cargo tomó 5.000 dice 5.000.
    const big = await seedBooking({});
    const bigDep = await paidDeposit(big.id, 8_000_00);
    await seedFee(big, { deposit: 8_000_00 }); // la multa es 5.000: consume 5.000 y queda PAID por la seña
    await refundFromPanel(bigDep);
    expect(await feesOf(big.id)).toMatchObject({ depositRefundedAt: expect.any(String), depositRefundedCents: FEE });

    // Un cargo que no consumió seña no dice nada aunque el turno tenga una reintegrada.
    const b2 = await seedBooking({});
    await refundFromPanel(await paidDeposit(b2.id, 1_000_00));
    await seedFee(b2, { deposit: 0 });
    expect(await feesOf(b2.id)).toMatchObject({ depositRefundedAt: null, depositRefundedCents: 0 });

    // Reintegrada ANTES de crear el cargo: no pudo contar como pagado, no es este caso.
    const b3 = await seedBooking({});
    const dep3 = await paidDeposit(b3.id, 1_000_00);
    await seedFee(b3, { deposit: 1_000_00 });
    await refundFromPanel(dep3, `${NOW_SQL} - interval '1 day'`);
    expect(await feesOf(b3.id)).toMatchObject({ depositRefundedAt: null, depositRefundedCents: 0 });

    // Perdonado: la línea no aplica.
    const b4 = await seedBooking({});
    const dep4 = await paidDeposit(b4.id, 1_000_00);
    await seedFee(b4, { deposit: 1_000_00, waived: true });
    await refundFromPanel(dep4);
    expect(await feesOf(b4.id)).toMatchObject({ depositRefundedAt: null, depositRefundedCents: 0 });
  });

  it("[CZ-$9] ZB-13: `feeDueCents` = Σ owedCents de los cargos PENDING propios (= Pagos) y no entra en `dueCents`", async () => {
    asUser(me);
    const before = await portalFeeDueCents(slug);
    const pending = await seedBooking({});
    await seedFee(pending, { deposit: 1_000_00 }); // debe 4.000
    const pending2 = await seedBooking({});
    await seedFee(pending2); // debe 5.000
    const covered = await seedBooking({});
    await seedFee(covered, { deposit: FEE }); // PAID por la seña: nada
    const waived = await seedBooking({});
    await seedFee(waived, { waived: true }); // perdonado: nada
    const foreign = await seedBooking({ patientId: otherPatient });
    await seedFee(foreign, { patientId: otherPatient }); // ajeno: nada

    asUser(me);
    const extras = await loadClinicHomeExtras(slug, { plan: false });
    expect(extras.feeDueCents - before).toBe(9_000_00);
    expect(extras.feeDueCents).toBe(await portalFeeDueCents(slug));

    // La misma regla que Pagos: Σ owedCents de los cargos PENDING del estado de cuenta.
    const ref = await requirePortalPatient(slug);
    const pagos = await loadPortalPayments(ref!);
    expect(extras.feeDueCents).toBe(pagos.feesOwedCents);
    expect(pagos.fees.filter((f) => f.status === "PENDING").reduce((s, f) => s + f.owedCents, 0)).toBe(extras.feeDueCents);

    // Sin doble conteo: «Te falta pagar» es el de Pagos, que no suma cargos (C-AUS5).
    const account = await getPortalAccount(slug);
    expect(extras.dueCents).toBe(Math.max(0, account?.totals.pendingCents ?? 0));

    // Otro usuario sin ficha en el consultorio: 0 sin consultar.
    const stranger = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: stranger, email: `${stranger}@test.local` } });
    try {
      asUser(stranger);
      expect(await portalFeeDueCents(slug)).toBe(0);
    } finally {
      await db.userProfile.deleteMany({ where: { id: stranger } });
    }
  });

  it("[CZ-$10] ZB-4/22: el detalle del turno cerrado trae el cargo vivo; null en activo, perdonado o sin cargo", async () => {
    const noShow = await seedBooking({});
    await seedFee(noShow, { deposit: 1_000_00 });
    asUser(me);
    const d = (await getPortalBookingDetail(slug, noShow.id))!;
    expect(d).not.toBeNull();
    expect(Object.keys(d.booking).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    expect(d.booking.fee).toEqual({ kind: "NO_SHOW", amountCents: FEE, status: "PENDING", owedCents: 4_000_00 });

    const paid = await seedBooking({});
    await seedFee(paid, { deposit: FEE });
    asUser(me);
    expect((await getPortalBookingDetail(slug, paid.id))!.booking.fee).toEqual({
      kind: "NO_SHOW",
      amountCents: FEE,
      status: "PAID",
      owedCents: 0,
    });

    const waived = await seedBooking({});
    await seedFee(waived, { waived: true });
    asUser(me);
    expect((await getPortalBookingDetail(slug, waived.id))!.booking.fee).toBeNull();

    const bare = await seedBooking({});
    asUser(me);
    expect((await getPortalBookingDetail(slug, bare.id))!.booking.fee).toBeNull();

    // Activo (no cerrado): ni se consulta; aunque una fila rara existiera, no sale.
    const active = await seedBooking({ close: null });
    asUser(me);
    expect((await getPortalBookingDetail(slug, active.id))!.booking.fee).toBeNull();

    // El cargo de otro paciente no se ve (el turno ajeno ni siquiera abre).
    const foreign = await seedBooking({ patientId: otherPatient });
    await seedFee(foreign, { patientId: otherPatient });
    asUser(me);
    expect(await getPortalBookingDetail(slug, foreign.id)).toBeNull();
  });
});
