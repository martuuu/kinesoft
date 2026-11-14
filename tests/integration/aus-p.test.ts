/**
 * [AUS-P] BC3 W2 · AUS-P: cargos por ausencia en el portal (estado de cuenta + «Pagar» del cargo, C-AUS8) y en el perfil
 * del paciente (Facturación con el cargo de cada turno y lo que pagó la OS, C-AUS5 / C-4B), contra Postgres en los 3 roles.
 *
 * Símbolos reales: `loadPortalPayments`, `startPortalFeePayment` (y su núcleo `createPortalFeePaymentInTx`) y
 * `getPatientBookingsAll` (→ `patientBookingsAllInTx`). Se mockea la sesión (`asUser`) y la red de Mercado Pago
 * (`installFakeMp`: la preferencia se crea y se vence de verdad en el fake).
 *
 * Lo que se afirma es lo observable: la fila de `OnlineCharge` (forma de C-AUS8: LINK FREE con `feeId`, sin turno ni plan,
 * clave `portal:fee:<feeId>:<uuid>`, creador = el paciente, concepto sin PHI), la preferencia del fake, la ausencia de
 * filas en los rechazos, el orden de locks (C-AUS6) y el DTO por allow-list (sin servicio ni profesional).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { loadPortalPayments, startPortalFeePayment } from "@/lib/portal-payments-internal";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { getPatientBookingsAll } from "@/lib/patients";
import type { PatientBookingWithFee } from "@/lib/patients-profile-internal";
import { bookingFeeConcept } from "@/lib/booking-fee-message-logic";
import { PORTAL_FEE_COPY } from "@/lib/portal-payments-logic";
import { __rateLimitInternals } from "@/lib/rate-limit";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, fakeMpGetPreference, installFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const FEE = 5_000_00;
const TEST_TIMEOUT = 60_000;

/** Claves que puede traer un cargo del estado de cuenta (allow-list: nada de servicio, profesional ni regla). */
const FEE_KEYS = new Set(["feeId", "title", "kind", "status", "paidWith", "amountCents", "depositAppliedCents", "owedCents", "createdAt", "pay"]);

describe.skipIf(!RUN)("[AUS-P] cargos por ausencia en el portal y en el perfil", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp;
  let accountId = "";
  let me = "";
  let mePatient = "";
  let otherPatient = "";
  let kine2: { userId: string; practitionerId: string };
  let clinicRuleId = "";
  let kine2RuleId = "";
  let slug = "";
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    slug = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true } })).slug;
    kine2 = await addPractitioner(db, T, "PRACTITIONER");
    me = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    mePatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId, email: `${me}@test.local` });
    await db.patient.update({ where: { id: mePatient }, data: { userId: me } });
    otherPatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    fake = installFakeMp();
    accountId = (await connectFakeAccount(db, T, { practitionerId: T.practitionerId })).accountId;
    const rule = (practitionerId: string | null, chargeViaMp: boolean) =>
      db.absenceFeeRule.create({
        data: {
          tenantId: T.tenantId,
          practitionerId,
          active: true,
          amountKind: "FIXED",
          fixedCents: FEE,
          onNoShow: true,
          onLateCancel: true,
          chargeViaMp,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          createdByUserId: T.userId,
        },
        select: { id: true },
      });
    clinicRuleId = (await rule(null, true)).id;
    // El profesional 2 cobra sus cargos en el consultorio (sin «cobrar por Mercado Pago»).
    kine2RuleId = (await rule(kine2.practitionerId, false)).id;
  }, 120_000);

  afterAll(async () => {
    fake?.uninstall();
    if (db) {
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: me } }).catch(() => {});
      await db.$disconnect();
    }
  });

  beforeEach(async () => {
    __rateLimitInternals.reset();
    process.env.MP_CONNECT_MODE = "fake";
    await db.mpAccount.update({ where: { id: accountId }, data: { status: "ACTIVE", reauthRequiredAt: null } });
    asUser(me);
  });

  /** Turno ausente (el trigger estampa el rastro) + su cargo, como lo dejaría AUS-FEE. */
  async function seedFee(
    o: {
      patientId?: string;
      practitionerId?: string;
      ruleId?: string;
      status?: "PENDING" | "PAID" | "WAIVED";
      deposit?: number;
      amount?: number;
    } = {}
  ) {
    slot += 1;
    const practitionerId = o.practitionerId ?? T.practitionerId;
    const patientId = o.patientId ?? mePatient;
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 2 * DAY + slot * 3_600_000),
        durationMin: 45,
        status: "CONFIRMED",
        paymentStatus: "UNPAID",
        copagoCents: 20_000_00,
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    await db.booking.update({ where: { id: b.id }, data: { status: "NO_SHOW" } });
    const amount = o.amount ?? FEE;
    const deposit = o.deposit ?? 0;
    const coveredByDeposit = deposit >= amount;
    const fee = await db.bookingFee.create({
      data: {
        tenantId: T.tenantId,
        bookingId: b.id,
        patientId,
        practitionerId,
        kind: "NO_SHOW",
        ruleId: o.ruleId ?? (practitionerId === kine2.practitionerId ? kine2RuleId : clinicRuleId),
        amountCents: amount,
        depositAppliedCents: Math.min(deposit, amount),
        status: coveredByDeposit ? "PAID" : "PENDING",
        paidVia: coveredByDeposit ? "DEPOSIT" : null,
        paidAt: coveredByDeposit ? new Date() : null,
        origin: "STAFF",
        idempotencyKey: `fee:${randomUUID()}`,
        createdByUserId: T.userId,
      },
      select: { id: true, updatedAt: true },
    });
    if (o.status === "WAIVED") {
      await db.bookingFee.update({
        where: { id: fee.id },
        data: { status: "WAIVED", waivedAt: new Date(), waivedByUserId: T.userId, waiveReason: "manual" },
      });
    }
    return { feeId: fee.id, bookingId: b.id, scheduledFor: b.scheduledFor };
  }

  /** Link del cargo como lo crea AUS-FEE al marcar (`fee:<id>:auto`, 7 días, creador = el staff). */
  async function autoLink(f: { feeId: string; scheduledFor: Date }, o: { amountCents?: number; expiresAt?: Date } = {}) {
    return db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "LINK",
        kind: "FREE",
        mpAccountId: accountId,
        practitionerId: T.practitionerId,
        patientId: mePatient,
        feeId: f.feeId,
        amountCents: o.amountCents ?? FEE,
        concept: bookingFeeConcept(f.scheduledFor),
        publicToken: randomBytes(16).toString("base64url"),
        expiresAt: o.expiresAt ?? new Date(Date.now() + 7 * DAY),
        // `OnlineCharge_expires_check` (vence después de nacer): uno ya vencido nació antes.
        ...(o.expiresAt && o.expiresAt.getTime() <= Date.now() ? { createdAt: new Date(o.expiresAt.getTime() - 7 * DAY) } : {}),
        idempotencyKey: `fee:${f.feeId}:auto`,
        createdByUserId: T.userId,
      },
      select: { id: true },
    });
  }

  const pay = (feeId: string, sheetUuid = randomUUID()) => startPortalFeePayment(slug, { feeId, sheetUuid });
  const feeLinks = (feeId: string) => db.onlineCharge.findMany({ where: { tenantId: T.tenantId, feeId }, orderBy: { createdAt: "asc" } });

  it("[AUS-P5] estado de cuenta: mis cargos pendientes y cubiertos (sin perdonados ni ajenos), concepto sin PHI, «Pagar» del server", async () => {
    const pending = await seedFee({ deposit: 1_000_00 });
    const covered = await seedFee({ deposit: FEE });
    const waived = await seedFee({ status: "WAIVED" });
    const foreign = await seedFee({ patientId: otherPatient });
    const ref = await requirePortalPatient(slug);
    expect(ref).not.toBeNull();
    const dto = await loadPortalPayments(ref!);
    const ids = dto.fees.map((f) => f.feeId);
    expect(ids).toContain(pending.feeId);
    expect(ids).toContain(covered.feeId);
    expect(ids).not.toContain(waived.feeId);
    expect(ids).not.toContain(foreign.feeId);

    const p = dto.fees.find((f) => f.feeId === pending.feeId)!;
    expect(p).toMatchObject({
      title: bookingFeeConcept(pending.scheduledFor),
      kind: "NO_SHOW",
      status: "PENDING",
      paidWith: null,
      amountCents: FEE,
      depositAppliedCents: 1_000_00,
      owedCents: FEE - 1_000_00,
      pay: { kind: "payable", amountCents: FEE - 1_000_00, label: PORTAL_FEE_COPY.pay },
    });
    const c = dto.fees.find((f) => f.feeId === covered.feeId)!;
    expect(c).toMatchObject({ status: "PAID", paidWith: "prepaid", owedCents: 0, pay: { kind: "unavailable", reason: "not-pending" } });
    // Lo que se debe de cargos: solo los PENDING de esta ficha.
    expect(dto.feesOwedCents).toBe(
      dto.fees.filter((f) => f.status === "PENDING").reduce((a, f) => a + f.owedCents, 0)
    );
    expect(dto.feesOwedCents).toBeGreaterThanOrEqual(FEE - 1_000_00);

    // Allow-list (C-AUS8): ni servicio, ni profesional, ni regla, ni ids de cobro.
    for (const f of dto.fees) expect(Object.keys(f).filter((k) => !FEE_KEYS.has(k))).toEqual([]);
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    const json = JSON.stringify(dto.fees);
    expect(json).not.toContain(svc.name);
    expect(json).not.toContain(T.practitionerId);
    expect(json).not.toContain(clinicRuleId);
  }, TEST_TIMEOUT);

  it("[AUS-P6] «Pagar» el cargo: LINK FREE con `feeId`, sin turno ni plan, clave `portal:fee:`, creador = paciente, 24 h, concepto sin PHI, preferencia", async () => {
    const f = await seedFee({ deposit: 1_500_00 });
    const uuid = randomUUID();
    const r = await pay(f.feeId, uuid);
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    const [row] = await feeLinks(f.feeId);
    expect(row).toMatchObject({
      id: r.chargeId,
      origin: "LINK",
      kind: "FREE",
      status: "ACTIVE",
      feeId: f.feeId,
      bookingId: null,
      programId: null,
      imputedBookingId: null,
      amountCents: FEE - 1_500_00,
      practitionerId: T.practitionerId,
      patientId: mePatient,
      mpAccountId: accountId,
      createdByUserId: me,
      idempotencyKey: `portal:fee:${f.feeId}:${uuid}`,
      concept: bookingFeeConcept(f.scheduledFor),
    });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(DAY + 5_000);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(DAY - 60_000);
    const pref = fakeMpGetPreference(row.preferenceId!);
    expect(pref?.amountCents).toBe(FEE - 1_500_00);
    expect(r.checkoutUrl).toBe(row.checkoutUrl);
    expect(new URL(r.payUrl).pathname).toBe(`/pagar/${row.publicToken}`);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, action: "paymentLink.create", entityId: row.id } });
    expect(audit.payload).toMatchObject({ via: "portal", purpose: "fee", kind: "FREE", feeId: f.feeId, amountCents: FEE - 1_500_00 });
    expect(JSON.stringify(audit.payload)).not.toContain(row.publicToken!);
    expect(JSON.stringify(audit.payload)).not.toContain(row.concept);
  }, TEST_TIMEOUT);

  it("[AUS-P7] replay de la misma hoja = el mismo cobro; el link vivo del staff se reusa; uno vencido por reloj se anula (`manual`) y se crea", async () => {
    const a = await seedFee();
    const uuid = randomUUID();
    const first = await pay(a.feeId, uuid);
    const again = await pay(a.feeId, uuid);
    expect(first.ok && again.ok).toBe(true);
    if (!first.ok || !again.ok) return;
    expect(again.chargeId).toBe(first.chargeId);
    expect(await feeLinks(a.feeId)).toHaveLength(1);

    const b = await seedFee();
    const staff = await autoLink(b);
    const reused = await pay(b.feeId);
    expect(reused).toMatchObject({ ok: true, chargeId: staff.id });
    const rowsB = await feeLinks(b.feeId);
    expect(rowsB).toHaveLength(1);
    expect(rowsB[0].preferenceId).not.toBeNull();

    const c = await seedFee();
    const stale = await autoLink(c, { expiresAt: new Date(Date.now() - 60_000) });
    const fresh = await pay(c.feeId);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(fresh.chargeId).not.toBe(stale.id);
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({
      status: "CANCELLED",
      cancelReason: "manual",
      cancelledByUserId: me,
    });
    const live = await db.onlineCharge.findMany({ where: { feeId: c.feeId, status: { in: ["ACTIVE", "AUTHORIZED"] } } });
    expect(live.map((x) => x.id)).toEqual([fresh.chargeId]);
  }, TEST_TIMEOUT);

  it("[AUS-P8] rechazos sin escribir: cargo ajeno, cubierto, sin «cobrar por MP», MP apagado, sin cuenta, pago en proceso", async () => {
    const foreign = await seedFee({ patientId: otherPatient });
    expect(await pay(foreign.feeId)).toMatchObject({ ok: false, reason: "not-found", message: PORTAL_FEE_COPY.unavailable["not-yours"] });
    expect(await feeLinks(foreign.feeId)).toHaveLength(0);

    const covered = await seedFee({ deposit: FEE });
    expect(await pay(covered.feeId)).toMatchObject({ ok: false, reason: "not-pending" });

    const inClinic = await seedFee({ practitionerId: kine2.practitionerId });
    expect(await pay(inClinic.feeId)).toMatchObject({ ok: false, reason: "no-online", message: PORTAL_FEE_COPY.unavailable["no-online"] });

    const off = await seedFee();
    process.env.MP_CONNECT_MODE = "off";
    try {
      expect(await pay(off.feeId)).toMatchObject({ ok: false, reason: "off" });
    } finally {
      process.env.MP_CONNECT_MODE = "fake";
    }

    await db.mpAccount.update({ where: { id: accountId }, data: { status: "REAUTH_REQUIRED", reauthRequiredAt: new Date() } });
    try {
      expect(await pay(off.feeId)).toMatchObject({ ok: false, reason: "no-account" });
    } finally {
      await db.mpAccount.update({ where: { id: accountId }, data: { status: "ACTIVE", reauthRequiredAt: null } });
    }
    expect(await feeLinks(off.feeId)).toHaveLength(0);

    const flying = await seedFee();
    const l = await autoLink(flying);
    await db.onlineCharge.update({ where: { id: l.id }, data: { status: "AUTHORIZED" } });
    expect(await pay(flying.feeId)).toMatchObject({ ok: false, reason: "in-flight" });
    expect(await feeLinks(flying.feeId)).toHaveLength(1);

    expect(await pay("no:es:un:id")).toMatchObject({ ok: false, reason: "invalid" });
  }, TEST_TIMEOUT);

  it("[AUS-P9] orden de locks (C-AUS6): «Pagar» espera detrás del turno del cargo tomado (`Booking FOR UPDATE` primero)", async () => {
    const f = await seedFee();
    let release!: () => void;
    const free = new Promise<void>((r) => (release = r));
    let gatePid = 0;
    const ready = new Promise<void>((resolve) => {
      void db.$transaction(
        async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${f.bookingId} FOR UPDATE`;
          gatePid = (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid;
          resolve();
          await free;
        },
        { timeout: 60_000, maxWait: 10_000 }
      );
    });
    await ready;
    let done = false;
    const pending = pay(f.feeId).finally(() => (done = true));
    let waiters: number[] = [];
    for (let i = 0; i < 200 && !done && waiters.length === 0; i++) {
      const rows = await db.$queryRaw<{ pid: number }[]>`
        SELECT a.pid FROM pg_stat_activity a WHERE ${gatePid}::int = ANY (pg_blocking_pids(a.pid))`;
      waiters = rows.map((x) => x.pid);
      if (waiters.length === 0) await new Promise((r) => setTimeout(r, 25));
    }
    const blocked = waiters.length > 0;
    // Mientras el turno está tomado, quien espera («Pagar») todavía NO tomó el cargo (el turno va primero).
    const [{ feeLocked }] = await db.$queryRaw<{ feeLocked: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
                      WHERE c.relname = 'BookingFee' AND l.mode = 'RowShareLock'
                        AND l.pid = ANY(${waiters}::int[])) AS "feeLocked"`;
    release();
    const r = await pending;
    expect(blocked).toBe(true);
    expect(feeLocked).toBe(false);
    expect(r.ok).toBe(true);
  }, TEST_TIMEOUT);

  it("[AUS-P10] perfil (Facturación): cada turno trae su cargo (el vivo antes que uno perdonado) y lo que pagó la OS (4B)", async () => {
    const live = await seedFee({ deposit: 2_000_00 });
    // Un perdonado viejo y un vivo nuevo en el mismo turno: Facturación muestra el vivo.
    const old = await db.bookingFee.findFirstOrThrow({ where: { id: live.feeId } });
    await db.bookingFee.update({
      where: { id: old.id },
      data: { status: "WAIVED", waivedAt: new Date(), waivedByUserId: T.userId, waiveReason: "manual" },
    });
    const again = await db.bookingFee.create({
      data: {
        tenantId: T.tenantId,
        bookingId: live.bookingId,
        patientId: mePatient,
        practitionerId: T.practitionerId,
        kind: "NO_SHOW",
        ruleId: clinicRuleId,
        amountCents: FEE,
        depositAppliedCents: 0,
        status: "PENDING",
        origin: "STAFF_LATER",
        idempotencyKey: `fee:${randomUUID()}`,
        createdByUserId: T.userId,
      },
      select: { id: true, updatedAt: true },
    });
    const none = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: mePatient,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 10 * DAY),
        durationMin: 45,
        status: "COMPLETED",
        paymentStatus: "UNPAID",
        copagoCents: 0,
        insurerPaidAt: new Date(),
        insurerPaidCents: 9_000_00,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });

    asUser(T.userId);
    const page = await getPatientBookingsAll(mePatient, 200);
    // `getPatientBookingsAll` (lib/patients.ts, sin dueño) tipa la rama sin acceso como `PatientBookingFull[]`: handoff.
    const rows = page.rows as PatientBookingWithFee[];
    const row = rows.find((r) => r.id === live.bookingId)!;
    expect(row.fee).toMatchObject({
      id: again.id,
      kind: "NO_SHOW",
      status: "PENDING",
      origin: "STAFF_LATER",
      amountCents: FEE,
      depositAppliedCents: 0,
      owedCents: FEE,
      paidVia: null,
      practitionerId: T.practitionerId,
      updatedAt: again.updatedAt.toISOString(),
    });
    const plain = rows.find((r) => r.id === none.id)!;
    expect(plain.fee).toBeNull();
    expect(plain.insurerPaidCents).toBe(9_000_00);
    expect(plain).toHaveProperty("copagoInsurerCents", null);
  }, TEST_TIMEOUT);
});
