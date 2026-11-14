/**
 * [AUS-ZA1..5] · BC3 Z, revisor de PLATA y SEGURIDAD (ZA). Ataques contra lo que ya está en el árbol (HEAD 1df2f1d + W4),
 * escritos por ZA (solo lectura sobre el código). Hallazgos en `wip-20/bc3-hallazgos.md` «## ZA».
 *
 *  - Eran `it.fails` (el ataque funcionaba); ZF1 los dio vuelta a `it` con el fix exacto de cada hallazgo:
 *      [AUS-ZA1] (ZA-1) reactivar perdona el cargo sin el permiso de C-AUS7 (la Secretaria «perdona» por la puerta de atrás);
 *      [AUS-ZA2] (ZA-2) 4B: desconfirmar la OS deja `copagoCents = D` y reconfirmar por el total cobra la diferencia dos veces;
 *      [AUS-ZA5] (ZA-4) C-AUS8: la página pública del link del cargo muestra el nombre del profesional («A nombre de»).
 *  - `it`: el ataque NO funciona hoy (regresión que tiene que seguir verde):
 *      [AUS-ZA3] (ZA-3, D-AUS-18 / AUS-MP-H6) la seña que retenía un cargo se reintegra por fuera: perdonar + «Generar cargo»
 *               vuelve a cotizar sin la seña (la salida manual que el aviso tiene que nombrar);
 *      [AUS-ZA4] aislamiento: acciones y lecturas del cargo con ids de OTRO consultorio (en `:owner` la conexión es BYPASSRLS
 *               como prod: lo único que frena es el `tenantId` a mano).
 *
 * Actions reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockea solo el rate limit
 * (red); la sesión y `next/*` los mockea `integration-setup`. Reglas, cobros y cargos se siembran por SQL con el owner
 * (molde `aus-fee` / `aus-bk` / `aus-4b`).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { markReceptionAction, setBookingInsurerPaid, setBookingStatus } from "@/lib/bookings";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import type { ForceFlags } from "@/lib/booking-force-flags";
import * as insurerDefer from "@/lib/booking-insurer-defer";
import {
  collectBookingFee,
  generateBookingFee,
  getBookingFees,
  getPatientFeeDues,
  getPatientFeesToCollect,
  resendBookingFeeLink,
  uncollectBookingFee,
  waiveBookingFee,
} from "@/lib/booking-fees";
import { getPublicPaymentLink } from "@/lib/public-payment-link";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addInsurer,
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const FEE = 5_000_00;
const DEPOSIT = 3_000_00;
const OS_FEE = 12_000_00;
const OS_COPAGO = 6_000_00;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const T_OUT = 120_000;
const v = (d: Date | string) => new Date(d).toISOString();

type FeeDecision = { decision: "charge" | "skip"; quoteCents: number };
const withFee = (fee: FeeDecision) => ({ fee }) as unknown as ForceFlags;

describe.skipIf(!RUN)("[AUS-ZA] ataques de plata y seguridad sobre los cargos por ausencia y 4B (BC3 ZA)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let T2: EphemeralTenant;
  let secretaria: { userId: string; practitionerId: string };
  let facturacion: { userId: string };
  let pat: string;
  let osPat: string;
  let ruleId: string;
  let acc: string;
  let slot = 0;

  async function insertRule(t: EphemeralTenant, id: string) {
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      id,
      t.tenantId,
      FEE,
      t.userId
    );
  }
  async function insertAccount(t: EphemeralTenant): Promise<string> {
    const id = `ausza-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${id}, ${t.tenantId}, ${t.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${t.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    return id;
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    T2 = await createEphemeralTenant(db);
    secretaria = await addPractitioner(db, T, "ASSISTANT");
    facturacion = await addStaff(db, T, "BILLING");
    pat = await addPatient(db, T, { firstName: "Ana", lastName: "Pérez" });
    ruleId = `ausza-rule-${uniqueSuffix()}`;
    await insertRule(T, ruleId);
    acc = await insertAccount(T);
    // 4B: paciente con OS del catálogo (arancel + copago), como `aus-4b`.
    const insurerId = await addInsurer(db, T, { name: `OSDE ${uniqueSuffix()}`, copagoCents: OS_COPAGO, fixedFeeCents: OS_FEE });
    osPat = await addPatient(db, T);
    await db.coverage.create({ data: { patientId: osPat, insurer: "OSDE", insurerId } });
  }, T_OUT);
  afterAll(async () => {
    asAnonymous();
    await T?.cleanup();
    await T2?.cleanup();
    await db?.$disconnect();
  }, T_OUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  async function seed(t: EphemeralTenant, patientId: string, o: { status?: "CONFIRMED" | "COMPLETED" } = {}) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() - 2 * HOUR - slot * 60_000),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        paymentStatus: "UNPAID",
        idempotencyKey: randomUUID(),
      },
    });
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const liveFees = (bookingId: string) =>
    db.bookingFee.findMany({ where: { bookingId, status: { in: ["PENDING", "PAID"] } }, orderBy: { createdAt: "asc" } });

  /** El Titular (o `by`) marca Ausente y contesta «Cobrar» (el camino real: `feePrompt` → reenvío con la decisión). */
  async function markNoShowCharged(bookingId: string, by: string = T.userId) {
    asUser(by);
    const b = await row(bookingId);
    const ask = await setBookingStatus(bookingId, "NO_SHOW", v(b.updatedAt));
    expect(ask).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW" } });
    const quoteCents = (ask as { feePrompt: { quoteCents: number } }).feePrompt.quoteCents;
    const r = await setBookingStatus(bookingId, "NO_SHOW", v(b.updatedAt), withFee({ decision: "charge", quoteCents }));
    expect(r).toMatchObject({ ok: true });
    const [fee] = await liveFees(bookingId);
    expect(fee).toBeDefined();
    return fee;
  }

  /** Seña PAID del turno (LINK DEPOSIT ACTIVE → PAID por SQL, molde `aus-fee`). */
  async function paidDeposit(bookingId: string, patientId: string, amount: number): Promise<string> {
    const id = `ausza-oc-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, 'LINK', 'DEPOSIT'::"OnlineChargeKind", 'ACTIVE', $3, $4, $5, $6, $7, 'ARS', 'Seña', $8, $9,
               ${NOW_SQL} + interval '1 day', $10, ${NOW_SQL}, ${NOW_SQL})`,
      id,
      T.tenantId,
      acc,
      T.practitionerId,
      patientId,
      bookingId,
      amount,
      randomBytes(16).toString("base64url"),
      T.userId,
      `link:${randomUUID()}`
    );
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW_SQL},
         "settledAt" = ${NOW_SQL}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id,
      String(Math.floor(Math.random() * 1e9))
    );
    return id;
  }

  // ── ZA-1 · C-AUS7: reactivar perdona sin el permiso de perdonar ─────────────────────────────────────────────────────

  it(
    "[AUS-ZA1] la Secretaria NO perdona el cargo que generó el Titular reactivando el turno (C-AUS7 / D-AUS-1)",
    async () => {
      const b = await seed(T, pat);
      const fee = await markNoShowCharged(b.id);
      expect(fee).toMatchObject({ status: "PENDING", createdByUserId: T.userId });
      // La Secretaria no puede «Perdonar» (waiveBookingFee → forbidden)…
      asUser(secretaria.userId);
      const waive = await waiveBookingFee({ feeId: fee.id, expectedUpdatedAt: v(fee.updatedAt) });
      expect(waive).toMatchObject({ ok: false, code: "forbidden" });
      // …y tampoco por la puerta de atrás: «Cambiar estado» (drawer) ni «Deshacer Ausente» (Recepción) reactivan (ZA-1).
      const closed = await row(b.id);
      expect(await setBookingStatus(b.id, "COMPLETED", v(closed.updatedAt))).toEqual({
        ok: false,
        error: BOOKING_FEE_COPY.reactivateForbidden,
      });
      expect(await markReceptionAction(b.id, "deshacer", v(closed.updatedAt))).toMatchObject({
        ok: false,
        error: BOOKING_FEE_COPY.reactivateForbidden,
      });
      const after = await db.bookingFee.findUniqueOrThrow({ where: { id: fee.id } });
      expect(after.status).toBe("PENDING");
      expect(await row(b.id)).toMatchObject({ status: "NO_SHOW", updatedAt: closed.updatedAt });
      // El Titular (puede perdonar) sí reactiva: el cargo queda WAIVED `reactivated` (D-AUS-1, sin cambio).
      asUser(T.userId);
      expect(await setBookingStatus(b.id, "COMPLETED", v(closed.updatedAt))).toMatchObject({ ok: true });
      expect(await db.bookingFee.findUniqueOrThrow({ where: { id: fee.id } })).toMatchObject({
        status: "WAIVED",
        waiveReason: "reactivated",
      });
    },
    T_OUT
  );

  it(
    "[AUS-ZA1b] la Secretaria que marcó «Ausente + Cobrar» por error deshace su propia marca desde Recepción (ZA-1, excepción del creador)",
    async () => {
      const b = await seed(T, pat);
      const fee = await markNoShowCharged(b.id, secretaria.userId);
      expect(fee).toMatchObject({ status: "PENDING", createdByUserId: secretaria.userId });
      asUser(secretaria.userId);
      const closed = await row(b.id);
      expect(await markReceptionAction(b.id, "deshacer", v(closed.updatedAt))).toMatchObject({ ok: true });
      expect(await db.bookingFee.findUniqueOrThrow({ where: { id: fee.id } })).toMatchObject({
        status: "WAIVED",
        waiveReason: "reactivated",
      });
      expect((await row(b.id)).status).not.toBe("NO_SHOW");
    },
    T_OUT
  );

  // ── ZA-2 · 4B: desconfirmar deja la diferencia y reconfirmar por el total la cobra dos veces ───────────────────────

  it(
    "[AUS-ZA2] 4B: confirmar con diferencia → desconfirmar → reconfirmar por el total: OS + lo que debe el paciente = lo esperado",
    async () => {
      const b = await seed(T, osPat, { status: "COMPLETED" });
      asUser(secretaria.userId);
      const toOs = await insurerDefer.setBookingCopagoPayer(b.id, { to: "insurer" }, v((await row(b.id)).updatedAt), randomUUID());
      expect(toOs).toMatchObject({ ok: true });
      asUser(facturacion.userId);
      // La OS pagó solo el arancel: la diferencia (el copago que había tomado) vuelve al paciente, tildada (P3 b).
      const c1 = await insurerDefer.setBookingInsurerPaidAmount(
        b.id,
        { paidCents: OS_FEE, collectDifferenceCents: OS_COPAGO },
        v((await row(b.id)).updatedAt),
        randomUUID()
      );
      expect(c1).toMatchObject({ ok: true });
      expect(await row(b.id)).toMatchObject({ insurerPaidCents: OS_FEE, copagoCents: OS_COPAGO, paymentStatus: "UNPAID" });
      // Facturación se equivocó de monto: desconfirma (D-4B-6) y confirma lo que de verdad pagó la OS (todo, P4).
      const un = await setBookingInsurerPaid(b.id, false, v((await row(b.id)).updatedAt));
      expect(un).toMatchObject({ ok: true });
      const c2 = await insurerDefer.setBookingInsurerPaidAmount(
        b.id,
        { paidCents: OS_FEE + OS_COPAGO, collectDifferenceCents: null },
        v((await row(b.id)).updatedAt),
        randomUUID()
      );
      expect(c2).toMatchObject({ ok: true });
      const after = await row(b.id);
      // Lo esperado (P4) = arancel + copago que tomó la OS. Hoy el paciente sigue debiendo la diferencia vieja:
      // Caja terminaría en OS_FEE + 2 × OS_COPAGO.
      const owedByPatient = after.paymentStatus === "PAID" ? 0 : (after.copagoCents ?? 0);
      expect((after.insurerPaidCents ?? 0) + owedByPatient).toBe(OS_FEE + OS_COPAGO);
      // ZA-2: la diferencia vieja se recortó a 0 en el MISMO UPDATE (y lo dice la respuesta y el audit).
      expect(after).toMatchObject({ insurerPaidCents: OS_FEE + OS_COPAGO, copagoCents: 0 });
      expect(c2).toMatchObject({ ok: true, data: { copagoCents: 0 } });
      const audit = await db.auditEvent.findFirst({
        where: { tenantId: T.tenantId, entity: "Booking", entityId: b.id, action: "booking.insurer_paid" },
        orderBy: { createdAt: "desc" },
        select: { payload: true },
      });
      expect(audit?.payload).toMatchObject({ copagoFromCents: OS_COPAGO, copagoToCents: 0 });
    },
    T_OUT
  );

  it(
    "[AUS-ZA2b] 4B D-4B-9 (volver al paciente DESPUÉS del pago): reconfirmar solo recorta lo que excede lo esperado, nunca suma deuda",
    async () => {
      const b = await seed(T, osPat, { status: "COMPLETED" });
      asUser(secretaria.userId);
      expect(await insurerDefer.setBookingCopagoPayer(b.id, { to: "insurer" }, v((await row(b.id)).updatedAt), randomUUID())).toMatchObject({
        ok: true,
      });
      asUser(facturacion.userId);
      expect(
        await insurerDefer.setBookingInsurerPaidAmount(
          b.id,
          { paidCents: OS_FEE, collectDifferenceCents: null },
          v((await row(b.id)).updatedAt),
          randomUUID()
        )
      ).toMatchObject({ ok: true });
      // D-4B-9: vuelve al paciente con la OS ya pagada (la marca queda) por $2.000.
      asUser(secretaria.userId);
      const back = await insurerDefer.setBookingCopagoPayer(
        b.id,
        { to: "patient", amountCents: 2_000_00 },
        v((await row(b.id)).updatedAt),
        randomUUID()
      );
      expect(back).toMatchObject({ ok: true });
      expect(await row(b.id)).toMatchObject({ copagoCents: 2_000_00, copagoInsurerCents: OS_COPAGO });

      const reconfirm = async (paidCents: number) => {
        asUser(facturacion.userId);
        expect(await setBookingInsurerPaid(b.id, false, v((await row(b.id)).updatedAt))).toMatchObject({ ok: true });
        const r = await insurerDefer.setBookingInsurerPaidAmount(
          b.id,
          { paidCents, collectDifferenceCents: null },
          v((await row(b.id)).updatedAt),
          randomUUID()
        );
        expect(r).toMatchObject({ ok: true });
        return row(b.id);
      };
      // Esperado 18.000 − 12.000 = 6.000 ≥ 2.000: no se toca (no se agrega deuda sin el tilde).
      expect(await reconfirm(OS_FEE)).toMatchObject({ insurerPaidCents: OS_FEE, copagoCents: 2_000_00 });
      // Esperado 18.000 − 17.000 = 1.000 < 2.000: se recorta a 1.000 (OS + paciente = lo esperado).
      expect(await reconfirm(17_000_00)).toMatchObject({ insurerPaidCents: 17_000_00, copagoCents: 1_000_00 });
    },
    T_OUT
  );

  // ── ZA-3 · D-AUS-18 / AUS-MP-H6: la seña reintegrada por fuera tiene salida manual ──────────────────────────────────

  it(
    "[AUS-ZA3] seña reintegrada por fuera con un cargo que la consumía → perdonar + «Generar cargo» cotiza sin la seña",
    async () => {
      const b = await seed(T, pat);
      const depositId = await paidDeposit(b.id, pat, DEPOSIT);
      const fee = await markNoShowCharged(b.id);
      expect(fee).toMatchObject({ status: "PENDING", amountCents: FEE, depositAppliedCents: DEPOSIT });
      // El dueño de la cuenta devuelve la seña desde el panel de MP (el webhook la deja REFUNDED; el cargo no cambia).
      await db.$executeRawUnsafe(
        `UPDATE "OnlineCharge" SET status = 'REFUNDED', "refundedAt" = ${NOW_SQL}, "mpStatus" = 'refunded', "updatedAt" = ${NOW_SQL}
          WHERE id = $1`,
        depositId
      );
      expect((await db.bookingFee.findUniqueOrThrow({ where: { id: fee.id } })).status).toBe("PENDING");
      asUser(T.userId);
      const w = await waiveBookingFee({ feeId: fee.id, expectedUpdatedAt: v(fee.updatedAt) });
      expect(w).toMatchObject({ ok: true });
      const g = await generateBookingFee({ bookingId: b.id, quoteCents: FEE, idempotencyKey: randomUUID() });
      expect(g).toMatchObject({ ok: true, data: { status: "PENDING", owedCents: FEE } });
      const [fresh] = await liveFees(b.id);
      expect(fresh).toMatchObject({ origin: "STAFF_LATER", amountCents: FEE, depositAppliedCents: 0, status: "PENDING" });
    },
    T_OUT
  );

  // ── control · aislamiento: ids de otro consultorio ─────────────────────────────────────────────────────────

  it(
    "[AUS-ZA4] las acciones y lecturas del cargo con ids de OTRO consultorio no ven ni tocan nada (tenantId a mano)",
    async () => {
      const otherRule = `ausza-rule2-${uniqueSuffix()}`;
      await insertRule(T2, otherRule);
      const otherPat = await addPatient(db, T2);
      const ob = await seed(T2, otherPat);
      await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, ob.id);
      const otherFeeId = `ausza-fee2-${uniqueSuffix()}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
           "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
        otherFeeId,
        T2.tenantId,
        ob.id,
        otherPat,
        T2.practitionerId,
        otherRule,
        FEE,
        `fee:${randomUUID()}`,
        T2.userId
      );
      const before = await db.bookingFee.findUniqueOrThrow({ where: { id: otherFeeId } });
      const expectedUpdatedAt = v(before.updatedAt);

      asUser(T.userId); // Titular de OTRO consultorio (account.manage + billing.collect en el suyo)
      expect(await collectBookingFee({ feeId: otherFeeId, method: "CASH", expectedUpdatedAt })).toMatchObject({ ok: false, code: "notFound" });
      expect(await uncollectBookingFee({ feeId: otherFeeId, expectedUpdatedAt })).toMatchObject({ ok: false, code: "notFound" });
      expect(await waiveBookingFee({ feeId: otherFeeId, expectedUpdatedAt })).toMatchObject({ ok: false, code: "notFound" });
      expect(await resendBookingFeeLink({ feeId: otherFeeId, idempotencyKey: randomUUID() })).toMatchObject({ ok: false, code: "notFound" });
      expect(await generateBookingFee({ bookingId: ob.id, quoteCents: FEE, idempotencyKey: randomUUID() })).toMatchObject({
        ok: false,
        code: "notFound",
      });
      expect(await getBookingFees(ob.id)).toMatchObject({ ok: false, code: "notFound" });
      expect(await getPatientFeeDues([otherPat])).toEqual({ ok: true, data: [] });
      expect(await getPatientFeesToCollect(otherPat)).toEqual({ ok: true, data: { fees: [] } });

      const after = await db.bookingFee.findUniqueOrThrow({ where: { id: otherFeeId } });
      expect(after).toEqual(before);
      expect(await db.bookingFee.count({ where: { bookingId: ob.id } })).toBe(1);
      expect(await db.onlineCharge.count({ where: { feeId: otherFeeId } })).toBe(0);
    },
    T_OUT
  );

  // ── ZA-4 · C-AUS8: el link del cargo no nombra al profesional ───────────────────────────────────────────────────────

  it(
    "[AUS-ZA5] la página pública del link de un cargo cobrado con la cuenta del profesional no lo nombra (C-AUS8)",
    async () => {
      const b = await seed(T, pat);
      const fee = await markNoShowCharged(b.id);
      const token = randomBytes(16).toString("base64url");
      await db.onlineCharge.create({
        data: {
          tenantId: T.tenantId,
          origin: "LINK",
          kind: "FREE",
          mpAccountId: acc,
          practitionerId: T.practitionerId,
          patientId: pat,
          feeId: fee.id,
          amountCents: FEE,
          concept: "Cargo por ausencia del turno",
          publicToken: token,
          expiresAt: new Date(Date.now() + 7 * 24 * HOUR),
          idempotencyKey: `fee:${fee.id}:auto`,
          createdByUserId: T.userId,
        },
      });
      asAnonymous();
      const link = await getPublicPaymentLink(token);
      expect(link).not.toBeNull();
      expect(link!.practitionerName).toBeNull();
    },
    T_OUT
  );
});
