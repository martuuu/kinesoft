/**
 * [CF5-IMP] Imputar un cobro online PAID a otro turno impago del mismo paciente y profesional (CF5 · MON-W2, sesión IMP;
 * diseño `cf5-design-mon.md` §3.2, §4 y §6; decisiones de Martin del 10-nov: exacta y parcial, siempre al mismo
 * profesional, sin excedente). Corre en los 3 roles (`test:integration` = `kinesoft_app` con RLS, `:owner` = BYPASSRLS
 * como prod, `:service`) y con TZ=UTC.
 *
 *   [CF5-IMP1]  FULL exacto: destino PAID por Mercado Pago con el copago congelado, origen UNPAID sin medio, audit, el link
 *               vivo del destino anulado (`collected`) y su checkout vencido (lo que hace ACT después del commit).
 *   [CF5-IMP2]  Seña parcial: el origen la pierde, el destino la suma; el origen cancelado sale de Facturación.
 *   [CF5-IMP3]  Un FULL de $10.000 contra $12.000 que se deben → `imputedKind` DEPOSIT (queda $2.000).
 *   [CF5-IMP4]  Excedente: nada se escribe (ni imputación, ni links, ni el origen, ni audit).
 *   [CF5-IMP5]  Otro profesional: lo frena la app y el guard; otro paciente: la app y el guard (P0001, ANTES que la FK).
 *   [CF5-IMP6]  Destino cambiado (`stale`).
 *   [CF5-IMP7]  Repetir al mismo destino → `replay`; a otro destino → `already-imputed`.
 *   [CF5-IMP8]  Un link FREE (sin `bookingId`).
 *   [CF5-IMP9]  `source-collected` (la seña de un turno que después se cobró a mano).
 *   [CF5-IMP10] Lista de destinos: ≤ 5 sentencias con 30 candidatos, exacto primero, sin PENDING/PAID/AUTHORIZED/legado/
 *               en proceso/otro profesional/cancelados; el copago resuelto = `resolveLinkCopagoInTx`.
 *   [CF5-IMP11] Ids de otro consultorio → `not-found` (cobro y destino, en los dos roles).
 *
 * Símbolos REALES (`imputeChargeInTx`, `imputationTargetsInTx` dentro de `runWithRls`, como los llamará la action de ACT;
 * `createPaymentLink`, `expirePreferencesBestEffort`, `getPatientBookingsAll` + `isBillingVisible`). Los cobros del origen
 * se siembran por SQL con el owner (molde de cf5-eff): nacen ACTIVE, se pagan por UPDATE (el trigger de M26 mantiene
 * `onlineDepositCents`) y el `mark-paid` del origen lo escribe el escritor único real (`applyOnlineChargeToBookingInTx`),
 * como el webhook. Se mockean la sesión, `next/cache` (setup) y la red de Mercado Pago (`installFakeMp`); `@/lib/db` solo
 * se instrumenta para contar sentencias (`installQueryCounter`, mismos clientes).
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import {
  ImputationGuardError,
  imputationGuardReasonOf,
  imputationTargetsInTx,
  imputeChargeInTx,
} from "@/lib/online-charge-imputation-internal";
import { applyOnlineChargeToBookingInTx } from "@/lib/booking-copago-internal";
import { resolveLinkCopagoInTx } from "@/lib/payment-links-internal";
import { createPaymentLink } from "@/lib/payment-links";
import { expirePreferencesBestEffort } from "@/lib/mp-connect/account-client";
import { getPatientBookingsAll } from "@/lib/patients";
import { isBillingVisible } from "@/components/planes/plan-booking-groups";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { addPatient, addPractitioner, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, fakeMpGetPreference, installFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { measure } from "@/tests/helpers/query-counter";

const RUN = process.env.INTEGRATION === "1";
const $ = (pesos: number) => pesos * 100;
type BStatus = "PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "NO_SHOW";
type PStatus = "UNPAID" | "AUTHORIZED" | "PAID" | "REFUNDED" | "FAILED";

/** Texto del guard de M26 (contrato de MIG; IMP lo mapea a motivos). */
const GUARD_TARGET = /no es un turno vivo del mismo profesional y paciente/;

describe.skipIf(!RUN)("[CF5-IMP] imputar un cobro online a otro turno", () => {
  let db: PrismaClient;
  let fake: InstalledFakeMp;
  const tenants: EphemeralTenant[] = [];
  const accountOf = new Map<string, string>();
  let seq = 0;

  async function tenant() {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    accountOf.set(t.tenantId, (await connectFakeAccount(db, t, { linksDelegated: true })).accountId);
    return t;
  }

  /** El «Particular» del consultorio (lo que resuelve un turno sin copago propio de un paciente sin cobertura). */
  async function setParticular(t: EphemeralTenant, cents: number) {
    await db.insurer.updateMany({ where: { tenantId: t.tenantId, isParticular: true }, data: { copagoCents: cents } });
  }

  async function booking(
    t: EphemeralTenant,
    patientId: string,
    o: { copagoCents?: number | null; status?: BStatus; paymentStatus?: PStatus; practitionerId?: string; inMinutes?: number } = {}
  ) {
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: o.practitionerId ?? t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() + (o.inMinutes ?? 24 * 60 + ++seq * 60) * 60_000),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: o.status ?? "CONFIRMED",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        copagoCents: o.copagoCents === undefined ? null : o.copagoCents,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro ACTIVE como lo crea la app (turnero sobre un turno; link FREE sin turno). */
  async function charge(
    t: EphemeralTenant,
    o: { patientId: string; bookingId: string | null; kind: "FULL" | "DEPOSIT" | "FREE"; amountCents: number; origin?: "TURNERO" | "LINK" }
  ) {
    const id = `cf5imp-oc-${randomUUID()}`;
    const origin = o.origin ?? (o.bookingId ? "TURNERO" : "LINK");
    const link = origin === "LINK";
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "updatedAt")
      VALUES (${id}, ${t.tenantId}, ${origin}::"OnlineChargeOrigin", ${o.kind}::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
        ${accountOf.get(t.tenantId)!}, ${t.practitionerId}, ${o.patientId}, ${o.bookingId}, ${o.amountCents}, 'ARS',
        ${link ? "Sesión" : null}, ${link ? randomBytes(16).toString("base64url") : null}, ${link ? t.userId : null},
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`${origin.toLowerCase()}:${randomUUID()}`}, now() AT TIME ZONE 'UTC')`;
    return id;
  }

  async function pay(id: string) {
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpPaymentId" = ${String(90_000 + ++seq)},
        "mpStatus" = 'approved', "paidAmountCents" = "amountCents", "approvedAt" = now() AT TIME ZONE 'UTC',
        "settledAt" = now() AT TIME ZONE 'UTC', "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
  }

  /** El `mark-paid` que deja el webhook en el turno al acreditarse un FULL (escritor único real). */
  async function markPaidByMp(t: EphemeralTenant, bookingId: string, basis: number) {
    await db.$transaction((tx) =>
      applyOnlineChargeToBookingInTx(tx, { tenantId: t.tenantId, bookingId, effect: "mark-paid", copagoBasisCents: basis })
    );
  }

  async function cancel(id: string, status: "CANCELLED" | "NO_SHOW" = "CANCELLED") {
    await db.booking.update({ where: { id }, data: { status } });
  }

  /** Pago acreditado de un turno que después se cancela (fuera de término / turno muerto). FULL → origen PAID por MP. */
  async function orphanPaid(t: EphemeralTenant, patientId: string, kind: "FULL" | "DEPOSIT", amountCents: number, copagoCents = amountCents) {
    const source = await booking(t, patientId, { copagoCents });
    const id = await charge(t, { patientId, bookingId: source, kind, amountCents });
    await pay(id);
    if (kind === "FULL") await markPaidByMp(t, source, copagoCents);
    await cancel(source);
    return { id, source };
  }

  const money = (id: string) =>
    db.booking.findUniqueOrThrow({
      where: { id },
      select: { status: true, paymentStatus: true, copagoPaymentMethod: true, copagoCollectedById: true, copagoCents: true, onlineDepositCents: true, updatedAt: true },
    });
  const chargeRow = (id: string) =>
    db.onlineCharge.findUniqueOrThrow({
      where: { id },
      select: { status: true, cancelReason: true, imputedBookingId: true, imputedKind: true, imputedAt: true, imputedByUserId: true, preferenceId: true },
    });
  const audits = (t: EphemeralTenant, chargeId: string) =>
    db.auditEvent.findMany({ where: { tenantId: t.tenantId, action: ONLINE_PAYMENTS_AUDIT.onlineChargeImputed, entityId: chargeId } });

  /** Lo que hará la action de ACT: `runWithRls` + el interno, con el `updatedAt` que vio la lista. */
  async function impute(t: EphemeralTenant, chargeId: string, targetBookingId: string, o: { expected?: Date } = {}) {
    const expected = o.expected ?? (await db.booking.findUnique({ where: { id: targetBookingId }, select: { updatedAt: true } }))?.updatedAt ?? new Date();
    return runWithRls(t.tenantId, (tx) =>
      imputeChargeInTx(tx, {
        tenantId: t.tenantId,
        chargeId,
        targetBookingId,
        expectedTargetUpdatedAt: expected,
        actorUserId: t.userId,
        now: new Date(),
      })
    );
  }

  const targetsOf = (t: EphemeralTenant, chargeId: string) =>
    runWithRls(t.tenantId, (tx) => imputationTargetsInTx(tx, { tenantId: t.tenantId, chargeId, now: new Date() }));

  beforeAll(async () => {
    db = ownerClient();
    fake = installFakeMp();
  }, 60_000);

  afterEach(() => asAnonymous());

  afterAll(async () => {
    fake?.uninstall();
    if (!db) return;
    for (const t of tenants) await t.cleanup();
    await db.$disconnect();
  });

  it("[CF5-IMP1] FULL exacto: destino PAID por Mercado Pago (copago congelado), origen UNPAID, audit, link del destino anulado y vencido", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    await setParticular(T, $(10_000));
    const x = await orphanPaid(T, P, "FULL", $(10_000));
    expect(await money(x.source)).toMatchObject({ status: "CANCELLED", paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO" });

    // Destino sin copago propio (resuelve $10.000 por el «Particular») con un link de pago vivo por «lo que falta».
    const B = await booking(T, P);
    asUser(T.userId);
    const link = await createPaymentLink({
      patientId: P,
      bookingId: B,
      practitionerId: T.practitionerId,
      purpose: "REST",
      concept: "Sesión",
      idempotencyKey: randomUUID(),
    });
    if (!link.ok) throw new Error(link.error);
    const prefId = (await chargeRow(link.data.chargeId)).preferenceId!;
    expect(fakeMpGetPreference(prefId)?.expired).toBe(false);

    const r = await impute(T, x.id, B);
    expect(r).toMatchObject({ kind: "ok", imputedKind: "FULL", remainingCents: 0, replay: false, cancelledChargeIds: [link.data.chargeId] });
    if (r.kind !== "ok") throw new Error("no imputó");
    expect(r.refs.map((x) => x.bookingId).sort()).toEqual([B, x.source].sort());

    expect(await money(B)).toMatchObject({
      paymentStatus: "PAID",
      copagoPaymentMethod: "MERCADO_PAGO",
      copagoCollectedById: null,
      copagoCents: $(10_000), // congelado con el copago resuelto
      onlineDepositCents: 0,
    });
    expect(await money(x.source)).toMatchObject({ status: "CANCELLED", paymentStatus: "UNPAID", copagoPaymentMethod: null });
    const c = await chargeRow(x.id);
    expect(c).toMatchObject({ status: "PAID", imputedBookingId: B, imputedKind: "FULL", imputedByUserId: T.userId });
    expect(c.imputedAt).toBeInstanceOf(Date);
    expect(await chargeRow(link.data.chargeId)).toMatchObject({ status: "CANCELLED", cancelReason: "collected" });
    const a = await audits(T, x.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actorId: T.userId, entity: "OnlineCharge" });
    expect(a[0].payload).toMatchObject({ sourceBookingId: x.source, targetBookingId: B, imputedKind: "FULL", amountCents: $(10_000), remainingCents: 0, sourceUnmarked: true });

    // Post-commit de ACT: vencer el checkout del link anulado.
    expect(await expirePreferencesBestEffort(T.tenantId, r.cancelledChargeIds)).toEqual({ expired: 1, failed: 0 });
    expect(fakeMpGetPreference(prefId)?.expired).toBe(true);

    // Facturación: el origen cancelado ya no muestra plata; el destino sí.
    const rows = await getPatientBookingsAll(P);
    const vis = new Map(rows.rows.map((b) => [b.id, isBillingVisible(b)]));
    expect(vis.get(x.source)).toBe(false);
  });

  it("[CF5-IMP2] seña parcial: sale del origen, llega al destino; el origen cancelado sale de Facturación", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const x = await orphanPaid(T, P, "DEPOSIT", $(3_000), $(10_000));
    expect((await money(x.source)).onlineDepositCents).toBe($(3_000));
    asUser(T.userId);
    const before = await getPatientBookingsAll(P);
    expect(isBillingVisible(before.rows.find((b) => b.id === x.source)!)).toBe(true);

    const B = await booking(T, P, { copagoCents: $(8_000) });
    const r = await impute(T, x.id, B);
    expect(r).toMatchObject({ kind: "ok", imputedKind: "DEPOSIT", remainingCents: $(5_000), replay: false, cancelledChargeIds: [] });
    if (r.kind !== "ok") throw new Error("no imputó");
    expect(r.refs.map((x) => x.bookingId).sort()).toEqual([B, x.source].sort());
    expect(await money(x.source)).toMatchObject({ onlineDepositCents: 0, paymentStatus: "UNPAID" });
    expect(await money(B)).toMatchObject({ onlineDepositCents: $(3_000), paymentStatus: "UNPAID", copagoCents: $(8_000) });
    expect(await chargeRow(x.id)).toMatchObject({ imputedBookingId: B, imputedKind: "DEPOSIT" });

    const after = await getPatientBookingsAll(P);
    expect(isBillingVisible(after.rows.find((b) => b.id === x.source)!)).toBe(false);
  });

  it("[CF5-IMP3] un FULL de $10.000 contra $12.000 que se deben → DEPOSIT, quedan $2.000 (y el origen deja de figurar pagado)", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const x = await orphanPaid(T, P, "FULL", $(10_000));
    const B = await booking(T, P, { copagoCents: $(12_000) });
    const r = await impute(T, x.id, B);
    expect(r).toMatchObject({ kind: "ok", imputedKind: "DEPOSIT", remainingCents: $(2_000) });
    expect(await money(B)).toMatchObject({ paymentStatus: "UNPAID", onlineDepositCents: $(10_000) });
    expect(await money(x.source)).toMatchObject({ paymentStatus: "UNPAID", copagoPaymentMethod: null, onlineDepositCents: 0 });
  });

  it("[CF5-IMP4] excedente: no se escribe nada (D-CF5-2)", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const x = await orphanPaid(T, P, "FULL", $(15_000));
    const B = await booking(T, P, { copagoCents: $(12_000) });
    const liveLink = await charge(T, { patientId: P, bookingId: B, kind: "DEPOSIT", amountCents: $(1_000), origin: "LINK" });
    const b0 = await money(B);
    const s0 = await money(x.source);

    expect(await impute(T, x.id, B)).toEqual({ kind: "blocked", reason: "excess" });
    expect(await money(B)).toEqual(b0);
    expect(await money(x.source)).toEqual(s0);
    expect(await chargeRow(x.id)).toMatchObject({ imputedBookingId: null, imputedKind: null, imputedAt: null });
    expect(await chargeRow(liveLink)).toMatchObject({ status: "ACTIVE", cancelReason: null });
    expect(await audits(T, x.id)).toHaveLength(0);
  });

  it("[CF5-IMP5] otro profesional u otro paciente: lo frena la app y, si alguien escribe directo, el guard (P0001 antes que la FK)", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const Q = await addPatient(db, T);
    const other = await addPractitioner(db, T);
    const x = await orphanPaid(T, P, "DEPOSIT", $(2_000), $(5_000));
    const ofOther = await booking(T, P, { copagoCents: $(5_000), practitionerId: other.practitionerId });
    const ofQ = await booking(T, Q, { copagoCents: $(5_000) });

    expect(await impute(T, x.id, ofOther)).toEqual({ kind: "blocked", reason: "other-practitioner" });
    expect(await impute(T, x.id, ofQ)).toEqual({ kind: "blocked", reason: "other-patient" });

    const direct = (target: string) =>
      db.$executeRaw`UPDATE "OnlineCharge" SET "imputedBookingId" = ${target}, "imputedKind" = 'DEPOSIT'::"OnlineChargeKind",
        "imputedAt" = now() AT TIME ZONE 'UTC', "imputedByUserId" = ${T.userId} WHERE id = ${x.id}`;
    for (const target of [ofOther, ofQ]) {
      const err = await direct(target).then(
        () => null,
        (e: unknown) => e
      );
      expect(String((err as Error)?.message)).toMatch(GUARD_TARGET);
      // El mapeo que usa IMP si el guard llegara a saltar en la tx (y la action lo muestra con su copy).
      expect(imputationGuardReasonOf(err)).toBe("not-live");
    }
    expect(new ImputationGuardError("not-live").reason).toBe("not-live");
    expect(await chargeRow(x.id)).toMatchObject({ imputedBookingId: null });
    expect((await money(x.source)).onlineDepositCents).toBe($(2_000));
  });

  it("[CF5-IMP6] destino que cambió desde la lista → stale, sin escribir", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const x = await orphanPaid(T, P, "DEPOSIT", $(2_000), $(5_000));
    const B = await booking(T, P, { copagoCents: $(6_000) });
    const seen = (await money(B)).updatedAt;
    await db.booking.update({ where: { id: B }, data: { notes: "cambió" } });

    expect(await impute(T, x.id, B, { expected: seen })).toEqual({ kind: "blocked", reason: "stale" });
    expect(await chargeRow(x.id)).toMatchObject({ imputedBookingId: null });
    expect((await money(B)).onlineDepositCents).toBe(0);
  });

  it("[CF5-IMP7] repetir al mismo destino → replay sin escribir; a otro destino → already-imputed", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const x = await orphanPaid(T, P, "DEPOSIT", $(2_000), $(5_000));
    const B = await booking(T, P, { copagoCents: $(6_000) });
    const C = await booking(T, P, { copagoCents: $(6_000) });
    const seen = (await money(B)).updatedAt;

    expect(await impute(T, x.id, B, { expected: seen })).toMatchObject({ kind: "ok", imputedKind: "DEPOSIT", remainingCents: $(4_000), replay: false });
    const after = await money(B);
    // El reintento del mismo request (con el `updatedAt` viejo) devuelve el resultado sin tocar nada.
    expect(await impute(T, x.id, B, { expected: seen })).toEqual({
      kind: "ok",
      imputedKind: "DEPOSIT",
      remainingCents: $(4_000),
      refs: [],
      cancelledChargeIds: [],
      replay: true,
    });
    expect(await money(B)).toEqual(after);
    expect(await audits(T, x.id)).toHaveLength(1);
    expect(await impute(T, x.id, C)).toEqual({ kind: "blocked", reason: "already-imputed" });
    expect(await targetsOf(T, x.id)).toEqual({ ok: false, reason: "already-imputed" });
  });

  it("[CF5-IMP8] link FREE (sin turno): exacto → destino PAID por Mercado Pago; solo el destino en los refs", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const free = await charge(T, { patientId: P, bookingId: null, kind: "FREE", amountCents: $(5_000) });
    await pay(free);
    const B = await booking(T, P, { copagoCents: $(5_000) });

    const list = await targetsOf(T, free);
    if (!list.ok) throw new Error(list.reason);
    expect(list.view.charge).toMatchObject({ id: free, amountCents: $(5_000), kind: "FREE", sourceLabel: "Link de pago sin turno" });
    expect(list.view.targets.map((t) => [t.bookingId, t.fit])).toEqual([[B, "exact"]]);

    const r = await impute(T, free, B);
    expect(r).toMatchObject({ kind: "ok", imputedKind: "FULL", remainingCents: 0 });
    if (r.kind !== "ok") throw new Error("no imputó");
    expect(r.refs.map((x) => x.bookingId)).toEqual([B]);
    expect(await money(B)).toMatchObject({ paymentStatus: "PAID", copagoPaymentMethod: "MERCADO_PAGO", copagoCents: $(5_000) });
  });

  it("[CF5-IMP9] source-collected: la seña de un turno que después se cobró a mano no se imputa (se reintegra)", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const S = await booking(T, P, { copagoCents: $(10_000) });
    const dep = await charge(T, { patientId: P, bookingId: S, kind: "DEPOSIT", amountCents: $(3_000) });
    await pay(dep);
    await db.$executeRaw`
      UPDATE "Booking" SET "paymentStatus" = 'PAID'::"PaymentStatus", "copagoPaidAt" = now() AT TIME ZONE 'UTC',
        "copagoPaymentMethod" = 'CASH'::"BookingPaymentMethod", "copagoCollectedById" = ${T.userId}
      WHERE id = ${S}`;
    await cancel(S, "NO_SHOW");
    const B = await booking(T, P, { copagoCents: $(6_000) });

    expect(await targetsOf(T, dep)).toEqual({ ok: false, reason: "source-collected" });
    expect(await impute(T, dep, B)).toEqual({ kind: "blocked", reason: "source-collected" });
    expect(await chargeRow(dep)).toMatchObject({ imputedBookingId: null });
  });

  it("[CF5-IMP10] lista de destinos: ≤ 5 sentencias con 30 candidatos, exacto primero, sin PENDING/PAID/AUTHORIZED ni en proceso", async () => {
    const T = await tenant();
    const P = await addPatient(db, T);
    const Q = await addPatient(db, T);
    const other = await addPractitioner(db, T);
    await setParticular(T, $(4_000));
    const x = await orphanPaid(T, P, "FULL", $(4_000));

    // Válidos: exacto (copago propio y resuelto por el «Particular»), parcial, excedido, COMPLETED impago y FAILED.
    const exactOwn = await booking(T, P, { copagoCents: $(4_000), inMinutes: 60 });
    const exactResolved = await booking(T, P, { inMinutes: 2 * 60 });
    const partial = await booking(T, P, { copagoCents: $(7_000), inMinutes: 30 });
    const excess = await booking(T, P, { copagoCents: $(3_000), inMinutes: 10 });
    const completed = await booking(T, P, { copagoCents: $(9_000), status: "COMPLETED", inMinutes: -24 * 60 });
    const failed = await booking(T, P, { copagoCents: $(4_000), paymentStatus: "FAILED", inMinutes: 3 * 60 });
    // Con seña previa: falta $4.000 − $1.000 = $3.000 → el pago excede.
    const withDeposit = await booking(T, P, { copagoCents: $(4_000), inMinutes: 4 * 60 });
    await pay(await charge(T, { patientId: P, bookingId: withDeposit, kind: "DEPOSIT", amountCents: $(1_000) }));

    // Excluidos.
    const pending = await booking(T, P, { copagoCents: $(4_000), status: "PENDING", inMinutes: 5 });
    const paid = await booking(T, P, { copagoCents: $(4_000), paymentStatus: "PAID", inMinutes: 6 });
    const authorized = await booking(T, P, { copagoCents: $(4_000), paymentStatus: "AUTHORIZED", inMinutes: 7 });
    const cancelled = await booking(T, P, { copagoCents: $(4_000), status: "CANCELLED", inMinutes: 8 });
    const legacy = await booking(T, P, { copagoCents: $(4_000), inMinutes: 9 });
    await db.payment.create({ data: { bookingId: legacy, status: "PAID", amountCents: $(4_000) } });
    const inFlight = await booking(T, P, { copagoCents: $(4_000), inMinutes: 11 });
    const ifc = await charge(T, { patientId: P, bookingId: inFlight, kind: "FULL", amountCents: $(4_000) });
    await db.$executeRaw`UPDATE "OnlineCharge" SET status = 'AUTHORIZED'::"OnlineChargeStatus", "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${ifc}`;
    const ofOther = await booking(T, P, { copagoCents: $(4_000), practitionerId: other.practitionerId, inMinutes: 12 });
    const ofQ = await booking(T, Q, { copagoCents: $(4_000), inMinutes: 13 });

    const r = await targetsOf(T, x.id);
    if (!r.ok) throw new Error(r.reason);
    expect(r.view.truncated).toBe(false);
    const ids = r.view.targets.map((t) => t.bookingId);
    for (const out of [x.source, pending, paid, authorized, cancelled, legacy, inFlight, ofOther, ofQ]) expect(ids).not.toContain(out);
    // Exacto primero, después parcial, después excedido; por fecha dentro de cada grupo.
    expect(r.view.targets.map((t) => [t.bookingId, t.fit])).toEqual([
      [exactOwn, "exact"],
      [exactResolved, "exact"],
      [failed, "exact"],
      [completed, "partial"],
      [partial, "partial"],
      [excess, "excess"],
      [withDeposit, "excess"],
    ]);
    const byId = new Map(r.view.targets.map((t) => [t.bookingId, t]));
    expect(byId.get(partial)).toMatchObject({ copagoCents: $(7_000), depositCents: 0, remainingCents: $(7_000), afterCents: $(3_000), status: "CONFIRMED", inPlan: false });
    expect(byId.get(withDeposit)).toMatchObject({ copagoCents: $(4_000), depositCents: $(1_000), remainingCents: $(3_000), afterCents: $(3_000) });
    expect(byId.get(completed)).toMatchObject({ status: "COMPLETED", afterCents: $(5_000) });
    expect(r.view.charge).toMatchObject({ id: x.id, amountCents: $(4_000), kind: "FULL" });
    expect(r.view.charge.sourceLabel).toMatch(/^Turno del /);
    expect(r.view.charge.approvedAtLabel).toMatch(/ a las \d\d:\d\d$/);
    // Paridad con la escalera del link de pago / cobro a mano (AUDIT §5.5).
    const ladder = await runWithRls(T.tenantId, async (tx) => {
      const b = await tx.booking.findUniqueOrThrow({ where: { id: exactResolved }, select: { copagoCents: true, patientId: true, serviceId: true, practitionerId: true } });
      return resolveLinkCopagoInTx(tx, T.tenantId, b);
    });
    expect(byId.get(exactResolved)!.copagoCents).toBe(ladder);

    // 30+ candidatos: el techo de sentencias no depende de cuántos haya.
    await db.booking.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        tenantId: T.tenantId,
        patientId: P,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + (5 + i) * 86_400_000),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED" as const,
        copagoCents: i % 2 === 0 ? null : $(5_000),
      })),
    });
    const { result, m } = await measure(() => targetsOf(T, x.id));
    if (!result.ok) throw new Error(result.reason);
    expect(result.view.targets).toHaveLength(30);
    expect(result.view.truncated).toBe(true);
    // Anti-false-green: el contador ve las sentencias (cobro + candidatos + escalera = 3).
    expect(m.statements).toBeGreaterThanOrEqual(3);
    expect(m.statements).toBeLessThanOrEqual(5);
    expect(m.transactions).toBe(1);
  });

  it("[CF5-IMP11] ids de otro consultorio → not-found (cobro, destino y lista)", async () => {
    const T = await tenant();
    const U = await tenant();
    const P = await addPatient(db, T);
    const PU = await addPatient(db, U);
    const x = await orphanPaid(T, P, "DEPOSIT", $(2_000), $(5_000));
    const B = await booking(T, P, { copagoCents: $(5_000) });
    const xu = await orphanPaid(U, PU, "DEPOSIT", $(2_000), $(5_000));
    const BU = await booking(U, PU, { copagoCents: $(5_000) });

    // Desde T, con su tenant: el cobro ajeno y el turno ajeno no existen.
    expect(await impute(T, xu.id, B)).toEqual({ kind: "blocked", reason: "not-found" });
    expect(await impute(T, x.id, BU)).toEqual({ kind: "blocked", reason: "not-found" });
    expect(await targetsOf(T, xu.id)).toEqual({ ok: false, reason: "not-found" });
    // Y los turnos de U nunca aparecen como destino de un cobro de T.
    const list = await targetsOf(T, x.id);
    if (!list.ok) throw new Error(list.reason);
    expect(list.view.targets.map((t) => t.bookingId)).toEqual([B]);
    expect(await chargeRow(xu.id)).toMatchObject({ imputedBookingId: null });
    expect(await chargeRow(x.id)).toMatchObject({ imputedBookingId: null });
  });
});
