/**
 * [PP-UI-PAY] Server de la pestaña «Pagos» (plan §33 §5.3 C-PP-M5; P2, P3, P6; D-PP-18; H-PPB-5; H-PAY-2).
 *
 * Símbolos reales contra Postgres, en los 3 roles: `loadPortalPlanPayOffers` / `getPortalPaymentsPage` (la oferta
 * «Pagar el plan» y los turnos de plan para la hoja de «Ambos»), `startPortalPlanPayment` (el link del plan desde el
 * portal), `getPortalPaymentReceipt`, el route handler del POST (`pagos/pagar`) y `getPublicPaymentLink` («Volver a
 * <Consultorio>»). Se mockea la sesión de Supabase (`asUser`), `next/headers` (integration-setup) y la red de Mercado
 * Pago (`installFakeMp` con el webhook real: el pago se acredita de verdad y el comprobante sale de la fila).
 *
 * Lo que se afirma es el efecto observable: la fila de `OnlineCharge` (origen, kind, plan, monto, key, creador,
 * concepto), el audit, la ausencia de filas en cada rechazo y lo que devuelven las lecturas.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST as webhook } from "@/app/api/webhooks/mercadopago/route";
import { GET as payGET, POST as payPOST } from "@/app/(portal)/portal/c/[slug]/pagos/pagar/route";
import {
  getPortalPaymentReceipt,
  getPortalPaymentsPage,
  loadPortalPlanPayOffers,
  startPortalPlanPayment,
} from "@/lib/portal-payments-page-internal";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { getPublicPaymentLink } from "@/lib/public-payment-link";
import { PORTAL_GUEST_CREATOR } from "@/lib/portal-payments-internal";
import { PLAN_CHARGE_CONCEPT } from "@/lib/plan-payment-logic";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { bookingManage, clinicPayments } from "@/lib/portal-paths";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { ownerClient, createEphemeralTenant, addPatient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { addPlanBooking, createPlan } from "@/tests/helpers/plan-factory";
import { asUser } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpGetPreference,
  installFakeMp,
  payFake,
  setPaymentPolicy,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const CUOTA = 500_000; // $ 5.000 por sesión (plan-factory)

describe.skipIf(!RUN)("[PP-UI-PAY] pestaña Pagos: «Pagar el plan» desde el portal, oferta, comprobante y «Volver»", { timeout: 120_000 }, () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp;
  let accountId = "";
  let me = "";
  let mePatient = "";
  let otherPatient = "";
  let slug = "";
  let tenantName = "";

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    const t = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true, name: true } });
    slug = t.slug;
    tenantName = t.name;
    me = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    mePatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId, email: `${me}@test.local` });
    await db.patient.update({ where: { id: mePatient }, data: { userId: me } });
    otherPatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    accountId = (await connectFakeAccount(db, T, { practitionerId: T.practitionerId })).accountId;
    fake = installFakeMp({ webhook, reset: false });
  }, 60_000);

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
    await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "COPAGO", useClinicAccount: false });
    await db.bookingPaymentPolicy.update({ where: { tenantId: T.tenantId }, data: { planPaymentMode: "TOTAL" } });
    await db.mpAccount.update({ where: { id: accountId }, data: { status: "ACTIVE", reauthRequiredAt: null } });
    asUser(me);
  });

  const planCharges = (programId: string) => db.onlineCharge.findMany({ where: { tenantId: T.tenantId, programId }, orderBy: { createdAt: "asc" } });
  const ref = async () => (await requirePortalPatient(slug))!;
  const statementOf = async (programId: string) => {
    const page = await getPortalPaymentsPage(slug);
    return { page, plan: page!.payments.account.plans.find((p) => p.programId === programId)! };
  };

  it("[PP-UI-PAY-I1] TOTAL: la oferta es el «Falta pagar» del estado de cuenta; el POST crea el link del plan (FREE, key portal:plan:, creador = paciente) y un replay da el mismo", async () => {
    const plan = await createPlan(db, T, { patientId: mePatient, sessions: 3, bookings: 0 });
    const { page, plan: st } = await statementOf(plan.programId);
    expect(st.dueCents).toBe(3 * CUOTA);
    expect(page!.offers[plan.programId]).toEqual({ programId: plan.programId, mode: "TOTAL", pay: { kind: "payable", amountCents: 3 * CUOTA, capped: false } });

    const uuid = randomUUID();
    const r = await startPortalPlanPayment(slug, { programId: plan.programId, sheetUuid: uuid });
    expect(r.ok).toBe(true);
    const rows = await planCharges(plan.programId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      origin: "LINK",
      kind: "FREE",
      status: "ACTIVE",
      bookingId: null,
      patientId: mePatient,
      amountCents: 3 * CUOTA,
      concept: PLAN_CHARGE_CONCEPT,
      idempotencyKey: `portal:plan:${plan.programId}:${uuid}`,
      createdByUserId: me,
    });
    // C-PP-M1/M5: 24 h desde el portal; la preferencia del fake existe.
    expect(rows[0]!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DAY + 60_000);
    expect(fakeMpGetPreference(rows[0]!.preferenceId!)).toBeTruthy();
    if (r.ok) expect(r.checkoutUrl).toBe(rows[0]!.checkoutUrl);
    const audits = () =>
      db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: rows[0]!.id, action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate } });
    expect((await audits()).map((a) => (a.payload as { via?: string; purpose?: string }) ?? {})).toEqual([
      expect.objectContaining({ via: "portal", purpose: "plan", programId: plan.programId, amountCents: 3 * CUOTA }),
    ]);

    // Replay de la MISMA hoja: el mismo cobro, sin otra fila ni otro audit.
    const again = await startPortalPlanPayment(slug, { programId: plan.programId, sheetUuid: uuid });
    expect(again).toEqual(r);
    expect(await planCharges(plan.programId)).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });

  it("[PP-UI-PAY-I2] P6 / D-PP-18: PER_BOOKING no ofrece ni crea; el override BOTH del plan sí; la hoja de «Ambos» conoce sus turnos", async () => {
    await db.bookingPaymentPolicy.update({ where: { tenantId: T.tenantId }, data: { planPaymentMode: "PER_BOOKING" } });
    const plan = await createPlan(db, T, { patientId: mePatient, sessions: 2, bookings: 0 });
    const done = await addPlanBooking(db, T, {
      patientId: mePatient,
      programId: plan.programId,
      sessionId: plan.sessionIds[0],
      status: "COMPLETED",
      scheduledFor: new Date(Date.now() - 2 * DAY),
      copagoCents: CUOTA,
      pricedByPlan: true,
    });
    let { page } = await statementOf(plan.programId);
    expect(page!.offers[plan.programId]).toMatchObject({ mode: "PER_BOOKING", pay: { kind: "none" } });
    const r = await startPortalPlanPayment(slug, { programId: plan.programId, sheetUuid: randomUUID() });
    expect(r).toEqual({ ok: false, code: "plan-mode" });
    expect(await planCharges(plan.programId)).toHaveLength(0);
    // Por turno sí: el turno ya hecho está en «Para pagar» y la page sabe de qué plan es.
    expect(page!.payments.payable.map((p) => p.bookingId)).toContain(done);
    expect(page!.planOfBooking[done]).toBe(plan.programId);

    await db.treatmentProgram.update({ where: { id: plan.programId }, data: { paymentMode: "BOTH" } });
    ({ page } = await statementOf(plan.programId));
    expect(page!.offers[plan.programId]).toMatchObject({ mode: "BOTH", pay: { kind: "payable" } });
    expect(page!.planOfBooking[done]).toBe(plan.programId);
    expect(page!.payments.payable.find((p) => p.bookingId === done)?.options.map((o) => o.purpose)).toEqual(["REST"]);
  });

  it("[PP-UI-PAY-I3] C-PP1: plan de OTRA ficha, inexistente, PAUSED o consultorio suspendido → rechazo sin filas", async () => {
    const other = await createPlan(db, T, { patientId: otherPatient, sessions: 2, bookings: 0 });
    expect(await startPortalPlanPayment(slug, { programId: other.programId, sheetUuid: randomUUID() })).toEqual({ ok: false, code: "plan-not-found" });
    expect(await planCharges(other.programId)).toHaveLength(0);
    expect(await startPortalPlanPayment(slug, { programId: "no-existe", sheetUuid: randomUUID() })).toEqual({ ok: false, code: "plan-not-found" });
    expect(await startPortalPlanPayment(slug, { programId: other.programId, sheetUuid: "no-uuid" })).toEqual({ ok: false, code: "plan-invalid" });

    const paused = await createPlan(db, T, { patientId: mePatient, sessions: 2, bookings: 0, data: { status: "PAUSED" } });
    expect(await startPortalPlanPayment(slug, { programId: paused.programId, sheetUuid: randomUUID() })).toEqual({
      ok: false,
      code: "plan-not-payable-status",
    });
    const { page } = await statementOf(paused.programId);
    expect(page!.offers[paused.programId]?.pay).toEqual({ kind: "none" });
    expect(await planCharges(paused.programId)).toHaveLength(0);

    const live = await createPlan(db, T, { patientId: mePatient, sessions: 2, bookings: 0 });
    // Política OFF (fila 40): sin cobro online desde el portal.
    await db.bookingPaymentPolicy.update({ where: { tenantId: T.tenantId }, data: { mode: "OFF" } });
    expect(await startPortalPlanPayment(slug, { programId: live.programId, sheetUuid: randomUUID() })).toEqual({ ok: false, code: "plan-no-account" });
    expect((await loadPortalPlanPayOffers(await ref(), [{ programId: live.programId, status: "ACTIVE", dueCents: 2 * CUOTA }]))[live.programId]?.pay).toMatchObject({
      kind: "blocked",
      reason: "no-account",
    });
    await db.bookingPaymentPolicy.update({ where: { tenantId: T.tenantId }, data: { mode: "OPTIONAL" } });

    await db.tenant.update({ where: { id: T.tenantId }, data: { status: "SUSPENDED", statusChangedAt: new Date() } });
    try {
      const r = await startPortalPlanPayment(slug, { programId: live.programId, sheetUuid: randomUUID() });
      expect(r.ok).toBe(false);
      expect(await planCharges(live.programId)).toHaveLength(0);
      // Sin la identidad (o con las superficies cerradas) la oferta no ofrece pagar.
      const reff = await requirePortalPatient(slug);
      if (reff) {
        const o = await loadPortalPlanPayOffers(reff, [{ programId: live.programId, status: "ACTIVE", dueCents: 2 * CUOTA }]);
        expect(o[live.programId]?.pay.kind).not.toBe("payable");
      }
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { status: "ACTIVE", statusChangedAt: new Date() } });
    }
  });

  it("[PP-UI-PAY-I4] pagado con el fake → «Falta pagar» 0, sin oferta, comprobante solo de esta ficha y «Volver a <Consultorio>» a Pagos", async () => {
    const plan = await createPlan(db, T, { patientId: mePatient, sessions: 2, bookings: 0 });
    const r = await startPortalPlanPayment(slug, { programId: plan.programId, sheetUuid: randomUUID() });
    expect(r.ok).toBe(true);
    const [row] = await planCharges(plan.programId);
    await payFake(row!.preferenceId!, "approved");
    const paid = await db.onlineCharge.findUniqueOrThrow({ where: { id: row!.id } });
    expect(paid.status).toBe("PAID");

    const { page, plan: st } = await statementOf(plan.programId);
    expect(st.dueCents).toBe(0);
    expect(st.collectedCents).toBe(2 * CUOTA);
    expect(page!.offers[plan.programId]?.pay).toEqual({ kind: "none" });
    expect(page!.payments.history.map((h) => h.id)).toContain(row!.id);

    const receipt = await getPortalPaymentReceipt(slug, row!.id);
    expect(receipt).toMatchObject({ id: row!.id, status: "PAID", title: PLAN_CHARGE_CONCEPT, amountCents: 2 * CUOTA });
    expect(receipt?.receipt?.operationId).toMatch(/^\d+$/);
    // Otra cuenta (sin ficha vinculada) no ve el comprobante.
    const intruder = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: intruder, email: `${intruder}@test.local` } });
    try {
      asUser(intruder);
      expect(await getPortalPaymentReceipt(slug, row!.id)).toBeNull();
      expect(await getPortalPaymentsPage(slug)).toBeNull();
    } finally {
      asUser(me);
      await db.userProfile.delete({ where: { id: intruder } }).catch(() => {});
    }

    // H-PAY-2: el link del portal (paciente con cuenta) vuelve a Pagos del consultorio.
    const link = await getPublicPaymentLink(row!.publicToken!);
    expect(link?.back).toEqual({ label: `Volver a ${tenantName}`, href: clinicPayments(slug) });
  });

  it("[PP-UI-PAY-I5] H-PAY-2: invitado → gestión del turno; link del staff → sin «Volver»", async () => {
    const b = await addPlanBooking(db, T, { patientId: mePatient, scheduledFor: new Date(Date.now() + 5 * DAY), copagoCents: CUOTA });
    const mk = (key: string, createdByUserId: string) =>
      db.onlineCharge.create({
        data: {
          tenantId: T.tenantId,
          origin: "LINK",
          kind: "FULL",
          mpAccountId: accountId,
          practitionerId: T.practitionerId,
          patientId: mePatient,
          bookingId: b,
          amountCents: CUOTA,
          copagoBasisCents: CUOTA,
          concept: "Saldo del turno",
          publicToken: randomBytes(16).toString("base64url"),
          expiresAt: new Date(Date.now() + DAY),
          idempotencyKey: key,
          createdByUserId,
        },
        select: { publicToken: true, id: true },
      });
    const guest = await mk(`portal:${b}:REST:${randomUUID()}`, PORTAL_GUEST_CREATOR);
    expect((await getPublicPaymentLink(guest.publicToken!))?.back).toEqual({ label: `Volver a ${tenantName}`, href: bookingManage(b) });
    await db.onlineCharge.update({ where: { id: guest.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledByUserId: T.userId, cancelReason: "manual" } });
    const staff = await mk(`link:${randomUUID()}`, T.userId);
    expect((await getPublicPaymentLink(staff.publicToken!))?.back ?? null).toBeNull();
  });

  it("[PP-UI-PAY-I6] route handler: GET sin efectos; POST de otro origen o mal formado → ?error=invalid sin filas; POST válido → 303 al checkout", async () => {
    const plan = await createPlan(db, T, { patientId: mePatient, sessions: 1, bookings: 0 });
    const url = `http://localhost:3000${clinicPayments(slug)}/pagar`;
    const params = { params: { slug } };
    const form = (fields: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.set(k, v);
      return f;
    };
    const post = (body: FormData, origin = "http://localhost:3000") =>
      payPOST(new Request(url, { method: "POST", body, headers: { origin, host: "localhost:3000" } }), params);

    const get = await payGET(new Request(url, { headers: { host: "localhost:3000" } }), params);
    expect(get.status).toBe(303);
    expect(get.headers.get("location")).toBe(`http://localhost:3000${clinicPayments(slug)}`);
    expect(get.headers.get("cache-control")).toBe("no-store");

    const good = { choice: `plan:${plan.programId}`, sheetUuid: randomUUID() };
    for (const res of [
      await post(form(good), "https://evil.example"),
      await post(form({ ...good, choice: "plan:../x" })),
      await post(form({ ...good, sheetUuid: "x" })),
    ]) {
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`http://localhost:3000${clinicPayments(slug)}?error=invalid`);
    }
    expect(await planCharges(plan.programId)).toHaveLength(0);

    const ok = await post(form(good));
    expect(ok.status).toBe(303);
    const [row] = await planCharges(plan.programId);
    expect(row).toBeTruthy();
    expect(ok.headers.get("location")).toBe(row!.checkoutUrl);
    expect(row!.amountCents).toBe(CUOTA);
  });
});
