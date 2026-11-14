/**
 * [CF5-BK] Turnos con cobros imputados (CF5 · MON-W2, sesión BK; diseño `cf5-design-mon.md` §0 F9, D-CF5-2/3, §6 BK y
 * riesgo 9; handoffs CF5-EFF 1 y 2). Corre en los 3 roles (`test:integration` = `kinesoft_app` con RLS, `:owner` =
 * BYPASSRLS como prod, `:service`) y con TZ=UTC.
 *
 * Desde M26 un cobro PAID sin turno vivo se imputa a otro turno impago del mismo paciente y profesional: vale para el
 * turno EFECTIVO `COALESCE("imputedBookingId","bookingId")` con el efecto `COALESCE("imputedKind","kind")`. `bookings.ts`
 * y `bookings-core.ts` seguían filtrando el cobro por `c."bookingId"`:
 *   [CF5-BK1] `toggleBilling` (C-TP10): un destino con un FULL imputado no quedaba bloqueado (desmarcarlo lo dejaba
 *             «por cobrar» con la plata de Mercado Pago acreditada → la recepción cobraba dos veces); con uno parcial,
 *             «Pagado» no veía la seña imputada (el audit del cobro a mano no la llevaba: copago entero). Y el turno de
 *             ORIGEN seguía viendo como suya la seña que se fue.
 *   [CF5-BK2] Cambiar el paciente o borrar un turno con un cobro imputado: las DOS FK (la de M18 por `bookingId` y la
 *             compuesta de M26 por `imputedBookingId`) son RESTRICT. El EXISTS de «¿tiene cobro?» mira las dos columnas:
 *             el destino da el mensaje de siempre ANTES de intentar el UPDATE/DELETE (mismas sentencias que un turno con
 *             su propio cobro), y el borrado de un destino PAID por imputación da «tiene cobro online», no «tiene cobro».
 *   [CF5-BK3] El export del consultorio lleva las 4 columnas `imputed*` de `OnlineCharge`.
 *
 * Símbolos REALES (`setBookingCopagoPaid`, `updateBooking`, `deleteBooking`, `tenantExportChunks`). Los cobros se siembran
 * por SQL con el owner (molde de cf5-eff/as1c): nacen ACTIVE, se pagan por UPDATE (el trigger de M18/M26 mantiene
 * `onlineDepositCents`), el turno de origen se cancela y la imputación se escribe por SQL (`imputed*`, la valida el guard
 * de M26). La action de imputar es de IMP (MON-W2). Se mockean la sesión de Supabase y `next/cache` (integration-setup);
 * `@/lib/db` pasa por el contador de sentencias (no reemplaza código bajo test).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { archiveBooking, setBookingCopagoPaid, updateBooking } from "@/lib/bookings";
import type { CopagoMarkInput } from "@/lib/booking-collect";
import { BOOKING_ONLINE_CHARGE_PATIENT_ERROR } from "@/lib/bookings-types";
import { ONLINE_COLLECT_COPY } from "@/lib/online-payments-copy";
import { tenantExportChunks } from "@/lib/tenant-export-internal";
import { EXPORT_ENTITIES, type ExportEntity } from "@/lib/tenant-export-logic";
import { measure } from "@/tests/helpers/query-counter";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const CASH: CopagoMarkInput = { paid: true, method: "CASH" };
const TRANSFER: CopagoMarkInput = { paid: true, method: "TRANSFER" };
const UNMARK: CopagoMarkInput = { paid: false };
const $ = (pesos: number) => pesos * 100;

describe.skipIf(!RUN)("[CF5-BK] turnos con cobros imputados", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pat: string;
  let other: string;
  let acc: string;
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    pat = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    other = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    acc = `cf5bk-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, ${T.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  }, 60_000);

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  /** Turno del Titular: `future` = CONFIRMED pasado mañana (se edita y se borra); si no, COMPLETED de ayer (se cobra). */
  async function booking(o: { copagoCents: number; future?: boolean; status?: "CONFIRMED" | "COMPLETED" }) {
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: pat,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        // Escalonados por hora: el índice único parcial (paciente + horario) no deja dos turnos vivos en el mismo slot.
        scheduledFor: new Date(Date.now() + (o.future ? 2 : -1) * 86_400_000 + ++seq * 3_600_000),
        durationMin: 45,
        status: o.status ?? (o.future ? "CONFIRMED" : "COMPLETED"),
        paymentStatus: "UNPAID",
        copagoCents: o.copagoCents,
        idempotencyKey: randomUUID(),
      },
    });
    return b.id;
  }

  /** Cobro del turnero ACTIVE sobre `bookingId` y llevado a PAID (el trigger de M18/M26 mueve la seña). */
  async function paidCharge(bookingId: string, kind: "FULL" | "DEPOSIT", amountCents: number) {
    const id = `cf5bk-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${id}, ${T.tenantId}, 'TURNERO'::"OnlineChargeOrigin", ${kind}::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
        ${acc}, ${T.practitionerId}, ${pat}, ${bookingId}, ${amountCents}, 'ARS',
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`cf5bk:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpStatus" = 'approved', "mpPaymentId" = ${String(70_000 + ++seq)},
        "paidAmountCents" = "amountCents", "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC',
        "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
    return id;
  }

  /** Cobro PAID de un turno que después se cancela (pago fuera de término / turno cancelado): el que se imputa. */
  async function orphanPaid(kind: "FULL" | "DEPOSIT", amountCents: number) {
    const source = await booking({ copagoCents: amountCents, future: true });
    const id = await paidCharge(source, kind, amountCents);
    await db.booking.update({ where: { id: source }, data: { status: "CANCELLED" } });
    return { id, source };
  }

  /** La imputación tal como la escribe IMP (una vez; el guard de M26 valida destino, origen y estado). */
  async function impute(chargeId: string, target: string, kind: "FULL" | "DEPOSIT") {
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET "imputedBookingId" = ${target}, "imputedKind" = ${kind}::"OnlineChargeKind",
        "imputedAt" = now() AT TIME ZONE 'UTC', "imputedByUserId" = ${T.userId}, "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${chargeId}`;
  }

  const fresh = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const v = (d: Date | string) => new Date(d).toISOString();
  const audits = (id: string) =>
    db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: id }, orderBy: { createdAt: "asc" }, select: { action: true, payload: true } });

  it("[CF5-BK1] destino con FULL imputado → mercadoPagoLocked; con parcial, «Pagado» cobra solo lo que falta; el origen ya no ve lo que se fue", async () => {
    asUser(T.userId);

    // (a) FULL exacto imputado: lo que deja IMP en el destino (PAID por Mercado Pago, sin quién cobró), sembrado a mano.
    const full = await orphanPaid("FULL", $(6_000));
    const A = await booking({ copagoCents: $(6_000) });
    await impute(full.id, A, "FULL");
    await db.booking.update({ where: { id: A }, data: { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoPaidAt: new Date() } });
    const aNow = await fresh(A);
    for (const input of [UNMARK, TRANSFER, CASH]) {
      expect(await setBookingCopagoPaid(A, input, v(aNow.updatedAt)), JSON.stringify(input)).toEqual({
        ok: false,
        error: ONLINE_COLLECT_COPY.mercadoPagoLocked,
      });
    }
    expect(await fresh(A)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCollectedById: null });
    expect(await audits(A)).toHaveLength(0);

    // Aunque el destino haya quedado UNPAID (el FULL imputado manda, como un FULL PAID propio en [TP-2e]).
    const full2 = await orphanPaid("FULL", $(6_000));
    const A2 = await booking({ copagoCents: $(6_000) });
    await impute(full2.id, A2, "FULL");
    expect(await setBookingCopagoPaid(A2, CASH, v((await fresh(A2)).updatedAt))).toEqual({ ok: false, error: ONLINE_COLLECT_COPY.mercadoPagoLocked });
    expect(await fresh(A2)).toMatchObject({ paymentStatus: "UNPAID", copagoPaymentMethod: null });

    // (b) Parcial: un FULL de $4.000 imputado como seña (DEPOSIT) + una seña de $1.000 a un turno de $10.000. «Pagado»
    // cobra lo que falta: el copago congelado sigue siendo el TOTAL y el audit lleva las señas que vio la recepción.
    const y = await orphanPaid("FULL", $(4_000));
    const z = await orphanPaid("DEPOSIT", $(1_000));
    const B = await booking({ copagoCents: $(10_000) });
    await impute(y.id, B, "DEPOSIT");
    await impute(z.id, B, "DEPOSIT");
    const bNow = await fresh(B);
    expect(bNow.onlineDepositCents).toBe($(5_000)); // el trigger de M26 ya lo movió
    expect(await setBookingCopagoPaid(B, CASH, v(bNow.updatedAt))).toMatchObject({ ok: true, data: { method: "CASH" } });
    expect(await fresh(B)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "CASH", copagoCents: $(10_000) });
    expect((await audits(B)).at(-1)).toMatchObject({
      action: "booking.copago_paid",
      payload: { method: "CASH", copagoCents: $(10_000), depositCents: $(5_000) },
    });

    // (c) El ORIGEN de la seña que se fue no la sigue contando: su cobro a mano no la resta (payload sin seña).
    expect((await fresh(z.source)).onlineDepositCents).toBe(0);
    expect(await setBookingCopagoPaid(z.source, CASH, v((await fresh(z.source)).updatedAt))).toMatchObject({ ok: true });
    const srcAudit = (await audits(z.source)).at(-1);
    expect(srcAudit).toMatchObject({ action: "booking.copago_paid", payload: { method: "CASH", copagoCents: $(1_000) } });
    expect(Object.keys(srcAudit!.payload as object).sort()).toEqual(["copagoCents", "method"]);
  });

  it("[CF5-BK2] cambiar el paciente o borrar un turno con cobro imputado → mensaje (no 500), sin intentar la escritura", async () => {
    asUser(T.userId);

    // Control: un turno con su PROPIO cobro (`bookingId`) ya lo frenaba el EXISTS de T5.
    const ctl = await booking({ copagoCents: $(6_000), future: true });
    await paidCharge(ctl, "DEPOSIT", $(1_000));
    const mCtl = await measure(async () => updateBooking({ id: ctl, patientId: other, expectedUpdatedAt: v((await fresh(ctl)).updatedAt) }));
    expect(mCtl.result).toEqual({ ok: false, error: BOOKING_ONLINE_CHARGE_PATIENT_ERROR });

    // Destino de una imputación parcial: la FK compuesta de M26 (imputedBookingId, tenantId, patientId) es RESTRICT.
    const dep = await orphanPaid("DEPOSIT", $(1_000));
    const tgt = await booking({ copagoCents: $(6_000), future: true });
    await impute(dep.id, tgt, "DEPOSIT");
    const mTgt = await measure(async () => updateBooking({ id: tgt, patientId: other, expectedUpdatedAt: v((await fresh(tgt)).updatedAt) }));
    expect(mTgt.result).toEqual({ ok: false, error: BOOKING_ONLINE_CHARGE_PATIENT_ERROR });
    expect((await fresh(tgt)).patientId).toBe(pat);
    // Lo frena el EXISTS (mismas sentencias que el control), no la FK en el UPDATE atrapada después.
    expect(mTgt.m.statements).toBe(mCtl.m.statements);

    // El ORIGEN de un cobro imputado a otro turno sigue colgando de él (FK de M18 por `bookingId`): también mensaje.
    expect(await updateBooking({ id: dep.source, patientId: other, expectedUpdatedAt: v((await fresh(dep.source)).updatedAt) })).toEqual({
      ok: false,
      error: BOOKING_ONLINE_CHARGE_PATIENT_ERROR,
    });
    expect((await fresh(dep.source)).patientId).toBe(pat);

    // Borrar el destino de un FULL imputado (PAID por Mercado Pago): «tiene cobro online» antes que «tiene cobro»; el
    // turno sigue.
    const full = await orphanPaid("FULL", $(6_000));
    const del = await booking({ copagoCents: $(6_000), future: true });
    await impute(full.id, del, "FULL");
    await db.booking.update({ where: { id: del }, data: { paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoPaidAt: new Date() } });
    expect(await archiveBooking(del, v((await fresh(del)).updatedAt))).toEqual({ ok: false, error: ONLINE_COLLECT_COPY.deleteWithOnlineCharge });
    expect(await db.booking.count({ where: { id: del } })).toBe(1);
  });

  it("[CF5-BK3] el export del consultorio lleva las 4 columnas imputed* de OnlineCharge", async () => {
    const x = await orphanPaid("DEPOSIT", $(1_500));
    const tgt = await booking({ copagoCents: $(6_000) });
    await impute(x.id, tgt, "DEPOSIT");
    const plainId = await paidCharge(await booking({ copagoCents: $(6_000), future: true }), "DEPOSIT", $(500));
    const counts = Object.fromEntries(EXPORT_ENTITIES.map((e) => [e, 0])) as Record<ExportEntity, number>;
    let json = "";
    for await (const chunk of tenantExportChunks({ tenant: { id: T.tenantId, slug: T.slug, name: "x" }, now: new Date(), counts })) {
      json += chunk;
    }
    const rows = JSON.parse(json).data.onlineCharges as Record<string, unknown>[];
    const row = rows.find((r) => r.id === x.id)!;
    expect(row).toMatchObject({ bookingId: x.source, imputedBookingId: tgt, imputedKind: "DEPOSIT", imputedByUserId: T.userId });
    expect(typeof row.imputedAt).toBe("string");
    // Un cobro sin imputar las lleva en null (la columna está siempre, como el resto de la allow-list).
    const plain = rows.find((r) => r.id === plainId)!;
    expect(plain).toMatchObject({ imputedBookingId: null, imputedKind: null, imputedAt: null, imputedByUserId: null });
  });
});
