/**
 * F2-S · [F2-4..8] «Lo paga la obra social» y su reverso «Cobrar al paciente $X» contra Postgres
 * (`lib/booking-insurer-defer.ts`; investigación `wip-20/f2-obra-social-investigacion.md` §3A).
 *
 *   [F2-4] Escribe SOLO `copagoCents` (0) con su audit; `updatedAt` se mueve; versión vieja → stale sin escribir;
 *          misma `idempotencyKey` (en serie y en paralelo) → un solo write y un solo audit.
 *   [F2-5] Permisos (P1 = el gate de cobrar): Secretaría y Facturación sí; el profesional solo en sus turnos; otro
 *          consultorio → no encontrado sin escribir. Sugerencia del monto con el mismo gate.
 *   [F2-6] Cada bloqueo rechaza con su código y la fila (y el audit) quedan intactos.
 *   [F2-7] Plata: ni Caja, ni Ingresos del Inicio, ni el percibido de Facturación, ni la cuenta del portal cuentan plata
 *          nueva; Facturación muestra la parte de la OS pendiente y, al confirmarla, Caja e Ingresos la cuentan.
 *   [F2-8] La OS paga menos: OS confirmada → reverso con $X → cobro normal con medio → PAID por X (sin re-congelar).
 *
 * Símbolos reales (las actions y los lectores de plata); se mockean solo la sesión de Supabase y `next/cache`
 * (integration-setup). Corre en los 3 roles: `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod)
 * y `:service`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getCopagoPayerSuggestion, setBookingCopagoPayer, setBookingInsurerPaidAmount } from "@/lib/booking-insurer-defer";
import { COPAGO_PAYER_AUDIT, COPAGO_PAYER_COPY } from "@/lib/booking-insurer-defer-logic";
import { setBookingCopagoPaid, setBookingInsurerPaid } from "@/lib/bookings";
import { COLLECT_COPY } from "@/lib/booking-collect";
import { STALE_ERROR } from "@/lib/bookings-constants";
import { copagoOwedCents } from "@/lib/copago-owed";
import { getPatientBookingsAll } from "@/lib/patients";
import { billingSummary } from "@/components/planes/plan-booking-groups";
import { loadPortalAccount } from "@/lib/portal-account-internal";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import { getRevenue } from "@/lib/dashboard";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { runWithRls } from "@/lib/rls";
import type { CollectedGroup } from "@/lib/caja-types";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { asUser } from "@/tests/helpers/actor";
import { revalidatePathSpy } from "@/tests/helpers/integration-setup";
import { createPlan } from "@/tests/helpers/plan-factory";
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
const COPAGO = 6_000_00;
const FEE = 12_000_00;
const INSURER = { to: "insurer" } as const;
const v = (d: Date | string) => new Date(d).toISOString();
const key = () => randomUUID();

/** Un consultorio con una OS del catálogo con copago y arancel, y un paciente con esa cobertura. */
async function world(db: PrismaClient) {
  const T = await createEphemeralTenant(db);
  const insurerId = await addInsurer(db, T, { name: `OSDE ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: FEE });
  const pat = await addPatient(db, T);
  await db.coverage.create({ data: { patientId: pat, insurer: "OSDE", insurerId } });
  const secretaria = await addStaff(db, T, "ASSISTANT");
  return { T, insurerId, pat, secretaria };
}

describe.skipIf(!RUN)("[F2] «Lo paga la obra social» (server)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let pat: string;
  let secretaria: { userId: string };
  let facturacion: { userId: string };
  let kine: { userId: string; practitionerId: string };
  const patients: Record<"particular" | "freeText" | "noFee" | "none", string> = { particular: "", freeText: "", noFee: "", none: "" };
  let acc: string;

  beforeAll(async () => {
    db = ownerClient();
    const w = await world(db);
    ({ T, pat, secretaria } = w);
    O = await createEphemeralTenant(db);
    facturacion = await addStaff(db, T, "BILLING");
    kine = await addPractitioner(db, T, "PRACTITIONER");
    patients.particular = await addPatient(db, T);
    await db.coverage.create({ data: { patientId: patients.particular, insurer: "Particular", insurerId: T.particularInsurerId } });
    patients.freeText = await addPatient(db, T);
    await db.coverage.create({ data: { patientId: patients.freeText, insurer: "Galeno (texto libre)", copagoCents: COPAGO } });
    patients.noFee = await addPatient(db, T);
    const noFeeId = await addInsurer(db, T, { name: `Sin arancel ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: 0 });
    await db.coverage.create({ data: { patientId: patients.noFee, insurer: "Sin arancel", insurerId: noFeeId } });
    patients.none = await addPatient(db, T);
    acc = `f2-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, ${T.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  type SeedOpts = {
    tenant?: EphemeralTenant;
    patientId?: string | null;
    practitionerId?: string;
    status?: "COMPLETED" | "CONFIRMED" | "CANCELLED" | "NO_SHOW";
    paymentStatus?: "UNPAID" | "PAID" | "AUTHORIZED" | "REFUNDED" | "FAILED";
    copagoCents?: number | null;
    insurerPaidAt?: Date | null;
  };
  /** Turno suelto atendido hace 2 h (sembrado con el owner client, sin gates). */
  async function seed(o: SeedOpts = {}) {
    const t = o.tenant ?? T;
    return db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId === undefined ? pat : o.patientId,
        guestName: o.patientId === null ? "Invitada" : undefined,
        practitionerId: o.practitionerId ?? t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() - 2 * 3_600_000),
        durationMin: 45,
        status: o.status ?? "COMPLETED",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        copagoCents: o.copagoCents === undefined ? null : o.copagoCents,
        insurerPaidAt: o.insurerPaidAt ?? null,
        idempotencyKey: randomUUID(),
      },
    });
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const audits = (id: string) =>
    db.auditEvent.findMany({
      where: { entityId: id, action: { startsWith: "booking." } },
      orderBy: { createdAt: "asc" },
      select: { action: true, actorId: true, payload: true, tenantId: true },
    });
  /** Lo que tiene que quedar igual cuando la action rechaza. */
  const snapshot = async (id: string) => {
    const r = await row(id);
    return { copagoCents: r.copagoCents, updatedAt: +r.updatedAt, paymentStatus: r.paymentStatus, insurerPaidAt: r.insurerPaidAt, audits: (await audits(id)).length };
  };

  /** Cobro online sembrado como lo deja la app (ACTIVE) y, si se pide, llevado a PAID (molde de as1c-cobros). */
  async function charge(bookingId: string, o: { kind: "FULL" | "DEPOSIT"; origin: "TURNERO" | "LINK"; amountCents: number; paid?: boolean }) {
    const id = `f2-oc-${uniqueSuffix()}`;
    const link = o.origin === "LINK";
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${id}, ${T.tenantId}, ${o.origin}::"OnlineChargeOrigin", ${o.kind}::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${acc}, ${T.practitionerId}, ${pat}, ${bookingId}, ${o.amountCents}, 'ARS',
        ${link ? "Sesión" : null}, ${link ? randomBytes(16).toString("base64url") : null}, ${link ? T.userId : null},
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`f2:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    if (o.paid) {
      await db.$executeRawUnsafe(
        `UPDATE "OnlineCharge" SET status = 'PAID', "mpStatus" = 'approved', "mpPaymentId" = '90001', "paidAmountCents" = "amountCents",
           "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC', "paymentMethodId" = 'account_money',
           "paymentTypeId" = 'account_money', installments = 1, "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
        id
      );
    }
    return id;
  }

  // ── [F2-4] ────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[F2-4] la Secretaría pasa el cobro a la OS: copago 0, sigue UNPAID sin medio, audit sin PHI, updatedAt nuevo", async () => {
    const b = await seed();
    asUser(secretaria.userId);
    revalidatePathSpy.mockClear();
    const k = key();
    const r = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), k);
    expect(r).toMatchObject({ ok: true, data: { copagoCents: 0, replayed: false } });
    if (!r.ok) return;
    const after = await row(b.id);
    expect(after).toMatchObject({
      copagoCents: 0,
      paymentStatus: "UNPAID",
      copagoPaymentMethod: null,
      copagoCollectedById: null,
      copagoPaidAt: null,
      insurerPaidAt: null,
    });
    expect(+after.updatedAt).toBeGreaterThan(+b.updatedAt);
    expect(r.data.updatedAt).toBe(after.updatedAt.toISOString());
    const a = await audits(b.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: COPAGO_PAYER_AUDIT.insurer, actorId: secretaria.userId, tenantId: T.tenantId });
    expect(a[0].action).toBe("booking.copago.insurer_defer");
    // Solo ids y montos: la clave, el override de antes (null = seguía la escalera), lo que regía, la escalera y lo escrito.
    expect(a[0].payload).toEqual({ idempotencyKey: k, overrideCents: null, fromCents: COPAGO, resolvedCents: COPAGO, toCents: 0 });
    expect(revalidatePathSpy).toHaveBeenCalledWith(`/pacientes/${pat}`);
  });

  it("[F2-4] con la versión vieja (otra pestaña cambió el turno) → stale y la fila queda intacta", async () => {
    const b = await seed();
    const moved = await db.booking.update({ where: { id: b.id }, data: { notes: "otra pestaña" } });
    const before = await snapshot(b.id);
    asUser(secretaria.userId);
    expect(await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key())).toEqual({ ok: false, error: STALE_ERROR, code: "stale" });
    expect(await snapshot(b.id)).toEqual(before);
    expect(+moved.updatedAt).toBe(before.updatedAt);
  });

  it("[F2-4] misma idempotencyKey: el reintento (con la versión vieja) es un replay, no escribe ni audita de nuevo", async () => {
    const b = await seed();
    asUser(secretaria.userId);
    const k = key();
    const first = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), k);
    expect(first).toMatchObject({ ok: true, data: { replayed: false } });
    const mid = await snapshot(b.id);
    const again = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), k);
    expect(again).toMatchObject({ ok: true, data: { replayed: true, copagoCents: 0 } });
    if (first.ok && again.ok) expect(again.data.updatedAt).toBe(first.data.updatedAt);
    expect(await snapshot(b.id)).toEqual(mid);
    expect(mid.audits).toBe(1);
    // Otra clave con la versión vieja NO es un replay: es otra acción sobre una fila que cambió.
    expect(await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key())).toMatchObject({ ok: false, code: "stale" });
  });

  it("[F2-4] doble envío en paralelo con la misma clave: un write, un audit, el otro replay (el lock los serializa)", async () => {
    const b = await seed();
    asUser(secretaria.userId);
    const k = key();
    const [x, y] = await Promise.all([
      setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), k),
      setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), k),
    ]);
    expect([x.ok, y.ok]).toEqual([true, true]);
    if (!x.ok || !y.ok) return;
    expect([x.data.replayed, y.data.replayed].sort()).toEqual([false, true]);
    expect(x.data.updatedAt).toBe(y.data.updatedAt);
    expect((await audits(b.id)).filter((e) => e.action === COPAGO_PAYER_AUDIT.insurer)).toHaveLength(1);
  });

  // ── [F2-5] ────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[F2-5] el profesional no lo hace en un turno ajeno (copy de cobrar) y sí en el propio", async () => {
    asUser(kine.userId);
    const foreign = await seed({ practitionerId: T.practitionerId });
    const before = await snapshot(foreign.id);
    expect(await setBookingCopagoPayer(foreign.id, INSURER, v(foreign.updatedAt), key())).toEqual({
      ok: false,
      error: COLLECT_COPY.ownOnly,
      code: "forbiddenOwn",
    });
    expect(await snapshot(foreign.id)).toEqual(before);
    expect(await getCopagoPayerSuggestion(foreign.id)).toEqual({ ok: false, error: COLLECT_COPY.ownOnly });

    const own = await seed({ practitionerId: kine.practitionerId });
    expect(await setBookingCopagoPayer(own.id, INSURER, v(own.updatedAt), key())).toMatchObject({ ok: true });
    expect((await row(own.id)).copagoCents).toBe(0);
  });

  it("[F2-5] Facturación también (cobra); la Secretaría sigue sin confirmar la OS", async () => {
    const b = await seed();
    asUser(facturacion.userId);
    expect(await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key())).toMatchObject({ ok: true });
    asUser(secretaria.userId);
    const fresh = await row(b.id);
    expect(await setBookingInsurerPaid(b.id, true, v(fresh.updatedAt))).toEqual({ ok: false, error: COLLECT_COPY.insurerOnly });
  });

  it("[F2-5] un turno de otro consultorio → no encontrado, sin bloquear ni escribir nada", async () => {
    const foreign = await seed({ tenant: O, patientId: await addPatient(db, O) });
    const before = await snapshot(foreign.id);
    asUser(secretaria.userId);
    expect(await setBookingCopagoPayer(foreign.id, INSURER, v(foreign.updatedAt), key())).toEqual({
      ok: false,
      error: "Turno no encontrado.",
      code: "notFound",
    });
    expect(await getCopagoPayerSuggestion(foreign.id)).toEqual({ ok: false, error: "Turno no encontrado." });
    expect(await snapshot(foreign.id)).toEqual(before);
  });

  it("[F2-5] sugerencia del reverso: lo que regía al pasarlo a la OS (aunque fuera un override propio)", async () => {
    const b = await seed({ copagoCents: 4_321_00 });
    asUser(secretaria.userId);
    expect(await getCopagoPayerSuggestion(b.id)).toEqual({ ok: true, data: { suggestedCents: COPAGO } });
    expect(await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key())).toMatchObject({ ok: true });
    expect(await getCopagoPayerSuggestion(b.id)).toEqual({ ok: true, data: { suggestedCents: 4_321_00 } });
    const a = (await audits(b.id))[0];
    expect(a.payload).toMatchObject({ overrideCents: 4_321_00, fromCents: 4_321_00, resolvedCents: COPAGO, toCents: 0 });
  });

  // ── [F2-6] ────────────────────────────────────────────────────────────────────────────────────────────────────────

  async function expectBlocked(id: string, input: Parameters<typeof setBookingCopagoPayer>[1], code: keyof typeof COPAGO_PAYER_COPY.blocks) {
    const before = await snapshot(id);
    const fresh = await row(id);
    asUser(secretaria.userId);
    const r = await setBookingCopagoPayer(id, input, v(fresh.updatedAt), key());
    expect([code, r]).toEqual([code, { ok: false, error: COPAGO_PAYER_COPY.blocks[code], code }]);
    expect([code, await snapshot(id)]).toEqual([code, before]);
  }

  it("[F2-6] turno de plan (cuota de la sesión) → plan", async () => {
    const plan = await createPlan(db, T, { patientId: pat, sessions: 1, bookings: 1, bookingStatus: "COMPLETED" });
    await expectBlocked(plan.bookingIds[0], INSURER, "plan");
    await expectBlocked(plan.bookingIds[0], { to: "patient", amountCents: 100 }, "plan");
  });

  it("[F2-6] PAID / AUTHORIZED / REFUNDED → paid", async () => {
    for (const ps of ["PAID", "AUTHORIZED", "REFUNDED"] as const) {
      await expectBlocked((await seed({ paymentStatus: ps })).id, INSURER, "paid");
    }
  });

  it("[F2-6] cancelado / ausente → cancelled", async () => {
    await expectBlocked((await seed({ status: "CANCELLED" })).id, INSURER, "cancelled");
    await expectBlocked((await seed({ status: "NO_SHOW" })).id, INSURER, "cancelled");
  });

  it("[F2-6] link de pago vivo, seña cobrada y pago online entero → online", async () => {
    const link = await seed();
    await charge(link.id, { kind: "FULL", origin: "LINK", amountCents: COPAGO });
    await expectBlocked(link.id, INSURER, "online");
    const sena = await seed();
    await charge(sena.id, { kind: "DEPOSIT", origin: "TURNERO", amountCents: 1_000_00, paid: true });
    expect((await row(sena.id)).onlineDepositCents).toBe(1_000_00); // el trigger de M18
    await expectBlocked(sena.id, INSURER, "online");
    const full = await seed();
    await charge(full.id, { kind: "FULL", origin: "LINK", amountCents: COPAGO, paid: true });
    await expectBlocked(full.id, INSURER, "online");
  });

  it("[F2-6] Payment legado con plata → legacyPayment", async () => {
    const b = await seed();
    await db.payment.create({ data: { bookingId: b.id, status: "PAID", amountCents: COPAGO } });
    await expectBlocked(b.id, INSURER, "legacyPayment");
  });

  it("[F2-6] la OS ya pagó el turno → insurerPaid", async () => {
    await expectBlocked((await seed({ insurerPaidAt: new Date() })).id, INSURER, "insurerPaid");
  });

  it("[F2-6] P2: Particular, texto libre, OS sin arancel, sin cobertura e invitado", async () => {
    await expectBlocked((await seed({ patientId: patients.particular })).id, INSURER, "particular");
    await expectBlocked((await seed({ patientId: patients.freeText })).id, INSURER, "freeText");
    await expectBlocked((await seed({ patientId: patients.noFee })).id, INSURER, "noInsurerFee");
    await expectBlocked((await seed({ patientId: patients.none })).id, INSURER, "noCoverage");
    await expectBlocked((await seed({ patientId: null })).id, INSURER, "noCoverage");
  });

  it("[F2-6] copago ya en $0 → nothingToDefer; reverso de un turno que le cobra al paciente → notDeferred", async () => {
    await expectBlocked((await seed({ copagoCents: 0 })).id, INSURER, "nothingToDefer");
    await expectBlocked((await seed()).id, { to: "patient", amountCents: 2_000_00 }, "notDeferred");
  });

  it("[F2-6] monto inválido o clave que no es UUID → invalid, sin escribir", async () => {
    const b = await seed({ copagoCents: 0 });
    const before = await snapshot(b.id);
    asUser(secretaria.userId);
    for (const amountCents of [0, -1, 1.5, 100_000_01]) {
      expect(await setBookingCopagoPayer(b.id, { to: "patient", amountCents }, v(b.updatedAt), key())).toEqual({
        ok: false,
        error: COPAGO_PAYER_COPY.amountInvalid,
        code: "invalid",
      });
    }
    expect(await setBookingCopagoPayer(b.id, { to: "patient", amountCents: 100 }, v(b.updatedAt), "no-uuid")).toMatchObject({ code: "invalid" });
    expect(await snapshot(b.id)).toEqual(before);
  });

  // ── [F2-7] / [F2-8] ───────────────────────────────────────────────────────────────────────────────────────────────

  const sumOf = (gs: readonly CollectedGroup[], s: CollectedGroup["source"]) => gs.filter((g) => g.source === s).reduce((a, g) => a + g.amountCents, 0);

  /** Caja del mes (todas las fuentes) y el widget de Ingresos del Inicio, del Titular. Tienen que coincidir ([CF2-PS2-2]). */
  async function money(W: { T: EphemeralTenant }) {
    const range = revenuePeriod("month", new Date());
    const gs = await runWithRls(W.T.tenantId, (tx) => collectedGroupsInTx(tx, W.T.tenantId, range, { includeInsurer: true }));
    asUser(W.T.userId);
    const rev = await getRevenue("month");
    if (!rev.ok) throw new Error(rev.error);
    const caja = { manual: sumOf(gs, "manual"), online: sumOf(gs, "online"), insurer: sumOf(gs, "insurer") };
    expect(caja).toEqual({ manual: rev.data.manualCents, online: rev.data.mpCents, insurer: rev.data.insurerCents });
    return caja;
  }
  async function facturacionOf(W: { T: EphemeralTenant; pat: string }) {
    asUser(W.T.userId);
    const all = await getPatientBookingsAll(W.pat, 100);
    return { rows: all.rows, summary: billingSummary(all.rows, { grouped: false }) };
  }
  async function portalOf(W: { T: EphemeralTenant; pat: string }) {
    const t = await db.tenant.findUniqueOrThrow({ where: { id: W.T.tenantId }, select: { id: true, slug: true, name: true, vertical: true, publicEmail: true } });
    return loadPortalAccount({ tenantId: W.T.tenantId, patientId: W.pat, tenant: t, modules: new Set() });
  }

  it("[F2-7] pasar a la OS no mueve plata: Caja, Ingresos, Facturación y portal; la OS queda pendiente y se cuenta al confirmarla", async () => {
    const W = await world(db);
    try {
      // Copago ya congelado en el turno (el portal solo suma montos explícitos, `loosePendingCents`): así el «antes»
      // del portal también debe, y se ve que pasar a la OS reemplaza un override propio.
      const b = await seed({ tenant: W.T, patientId: W.pat, copagoCents: COPAGO });
      // Antes: el paciente debe el copago (Facturación y portal) y nada entró.
      expect((await facturacionOf(W)).summary).toMatchObject({ pendingCents: FEE + COPAGO, copagoPaidCents: 0, osPaidCents: 0 });
      expect((await portalOf(W)).totals.pendingCents).toBe(COPAGO);

      asUser(W.secretaria.userId);
      const r = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key());
      expect(r).toMatchObject({ ok: true });
      expect(await money(W)).toEqual({ manual: 0, online: 0, insurer: 0 });
      const f = await facturacionOf(W);
      expect(f.rows.find((x) => x.id === b.id)).toMatchObject({ copagoCents: 0, osAmountCents: FEE, insurerPaidAt: null, paymentStatus: "UNPAID" });
      // Facturación: solo la parte de la OS pendiente; nada percibido.
      expect(f.summary).toMatchObject({ pendingCents: FEE, copagoPaidCents: 0, osPaidCents: 0 });
      const p = await portalOf(W);
      expect(p.totals.pendingCents).toBe(0);
      expect(p.looseBookings.find((x) => x.id === b.id)).toMatchObject({ pending: false, paid: false });

      // Facturación (Titular) confirma la OS: entra el arancel por la fuente `insurer`, el copago sigue en 0.
      asUser(W.T.userId);
      const fresh = await row(b.id);
      // BC3 4B (W1-REV-1): un turno «A cargo de la OS» se confirma con el monto (el toggle viejo lo rechaza). La OS pagó el
      // arancel; la diferencia (el copago que tomó) no se cobra al paciente (`collectDifferenceCents: null`).
      expect(
        await setBookingInsurerPaidAmount(b.id, { paidCents: FEE, collectDifferenceCents: null }, v(fresh.updatedAt), key())
      ).toMatchObject({ ok: true });
      expect(await money(W)).toEqual({ manual: 0, online: 0, insurer: FEE });
      expect((await facturacionOf(W)).summary).toMatchObject({ pendingCents: 0, copagoPaidCents: 0, osPaidCents: FEE });
      expect((await portalOf(W)).totals.pendingCents).toBe(0);
    } finally {
      await W.T.cleanup();
    }
  });

  it("[F2-8] la OS paga menos: reverso con $X → «Por cobrar» X → cobro con medio → PAID por X, sin re-congelar", async () => {
    const W = await world(db);
    const X = 2_500_00;
    try {
      const b = await seed({ tenant: W.T, patientId: W.pat });
      asUser(W.secretaria.userId);
      const d = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key());
      if (!d.ok) throw new Error(d.error);
      asUser(W.T.userId);
      // BC3 4B (W1-REV-1): con la marca de 4B se confirma con el monto (el toggle viejo lo rechaza).
      const os = await setBookingInsurerPaidAmount(b.id, { paidCents: FEE, collectDifferenceCents: null }, d.data.updatedAt, key());
      if (!os.ok) throw new Error(os.error);
      const osAt = (await row(b.id)).insurerPaidAt;
      expect(osAt).toBeInstanceOf(Date);

      // Llegó la liquidación y la OS pagó menos: la recepción carga la diferencia (P3 = a). Con la OS ya confirmada.
      asUser(W.secretaria.userId);
      expect(await getCopagoPayerSuggestion(b.id)).toEqual({ ok: true, data: { suggestedCents: COPAGO } });
      const back = await setBookingCopagoPayer(b.id, { to: "patient", amountCents: X }, os.data.updatedAt, key());
      expect(back).toMatchObject({ ok: true, data: { copagoCents: X, replayed: false } });
      if (!back.ok) return;
      const owed = await row(b.id);
      expect(owed).toMatchObject({ copagoCents: X, paymentStatus: "UNPAID" });
      // El reverso no toca la confirmación de la OS (ni la fecha con la que Caja la cuenta).
      expect(+owed.insurerPaidAt!).toBe(+osAt!);
      // Vuelve a «Por cobrar» en el predicado real (fila como la arma la agenda: copago ya resuelto).
      expect(copagoOwedCents({ ...owed, arrivedAt: null } as unknown as BookingDTO)).toBe(X);
      expect((await facturacionOf(W)).summary).toMatchObject({ pendingCents: X, osPaidCents: FEE });
      expect((await portalOf(W)).totals.pendingCents).toBe(X);

      asUser(W.secretaria.userId);
      const paid = await setBookingCopagoPaid(b.id, { paid: true, method: "CASH" }, back.data.updatedAt);
      expect(paid).toMatchObject({ ok: true, data: { method: "CASH" } });
      expect(await row(b.id)).toMatchObject({ paymentStatus: "PAID", copagoCents: X, copagoPaymentMethod: "CASH", copagoCollectedById: W.secretaria.userId });
      expect(await money(W)).toEqual({ manual: X, online: 0, insurer: FEE });
      expect((await facturacionOf(W)).summary).toMatchObject({ pendingCents: 0, copagoPaidCents: X, osPaidCents: FEE });
      expect((await audits(b.id)).map((e) => e.action)).toEqual([
        "booking.copago.insurer_defer",
        "booking.insurer_paid",
        "booking.copago.insurer_undefer",
        "booking.copago_paid",
      ]);
      expect((await audits(b.id))[2].payload).toMatchObject({ overrideCents: 0, fromCents: 0, resolvedCents: COPAGO, toCents: X });
      // Ya cobrado: ni volver a la OS ni otro reverso.
      const now = await row(b.id);
      asUser(W.secretaria.userId);
      expect(await setBookingCopagoPayer(b.id, INSURER, v(now.updatedAt), key())).toMatchObject({ ok: false, code: "paid" });
    } finally {
      await W.T.cleanup();
    }
  });
});
