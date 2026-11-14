/**
 * [AUS-PT1..10] · BC3, el paciente cancela desde la app (C-AUS4; decisiones 32 y 34), suite escrita en W1 por AUS-T para
 * que la implemente AUS-PORT en W2 (`lib/portal-booking-cancel-internal.ts`, `lib/portal-self-service-{logic,types}.ts`,
 * `lib/portal-booking-manage.ts`) con el cargo automático de AUS-FEE (`createFeeInTx` / `createFeeLinkInTx` /
 * `afterFeeCommitted`) y el plazo efectivo del profesional de AUS-POL.
 *
 * C-AUS4: `decideCancelMode` con el plazo efectivo del profesional.
 *   - a tiempo: cancela y reintegra (C-PP-M2 intacto), con el rastro `PATIENT_PORTAL` / `PATIENT_LINK`;
 *   - tarde, sin pagado de antemano ni multa: modo `whatsapp` (sin botón, nada escrito);
 *   - tarde, con pagado de antemano o multa: modo `forfeit` con la pérdida armada en el server
 *     `{ forfeitCents, feeCents, feeOwedCents }`, reenviada como `expected` (si cambió → `stale`); al confirmar: CANCELLED
 *     sin reintegro, links del turno anulados, el cargo se crea solo (origen `PATIENT_*`) + link y mail si corresponde;
 *   - reprogramado tarde (A1) = tarde; turnos de plan: como PP («Avisar», `notify`).
 *
 * NACIERON `it.fails` (en W1: «tarde» = `notify`, `expected` solo aceptaba `refund`/`cancel`, sin rastro ni cargo). Excepción:
 * [AUS-PT7] (plan → `notify`) ya andaba y es un cinturón: nació `it`. AUS-PORT (W2) dio vuelta el resto con AUS-FEE
 * (`quoteFeeInTx` / `createFeeInTx` / `afterFeeCommitted`); nunca se borran.
 *
 * Firmas que la suite fija (handoff «AUS-T (W1) → AUS-PORT / AUS-FEE»):
 *   - `CancelDecision` suma `{ mode: "whatsapp"; reason: "late"; message; … }` (los datos de `lateCancelContact`, AUS-MAIL)
 *     y `{ mode: "forfeit"; reason: "late"; forfeitCents; feeCents; feeOwedCents; … }`;
 *   - `PortalCancelInput.expected` acepta `{ mode: "forfeit", forfeitCents, feeCents, feeOwedCents }`;
 *   - el link del cargo: LINK FREE con `feeId`, `concept = bookingFeeConcept(scheduledFor)`, `createdByUserId` = el usuario
 *     del paciente o `PORTAL_GUEST_CREATOR`; el mail: `EmailLog` `kind = "booking_fee_patient"`, `entity = "BookingFee"`.
 *
 * Símbolos reales contra Postgres en los 3 roles; se reemplazan la red de MP (fake), el rate limit y la sesión.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
}));

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { runWithRls } from "@/lib/rls";
import {
  PORTAL_RESCHEDULE_AUDIT,
  cancelPortalBooking,
  readPortalCancelDecision,
  type PortalCancelInput,
} from "@/lib/portal-booking-cancel-internal";
import type { PortalPatientRef } from "@/lib/portal-identity-internal";
import { PORTAL_GUEST_CREATOR } from "@/lib/portal-payments-internal";
import { makeBookingManageCookie } from "@/lib/booking-manage-token";
import { bookingFeeConcept, lateCancelWhatsAppMessage } from "@/lib/booking-fee-message-logic";
import { mpFetch } from "@/lib/mp-connect/http";
import { buildChargePreference, connectNotificationUrl } from "@/lib/mp-connect/preference";
import { asAnonymous } from "@/tests/helpers/actor";
import {
  connectFakeAccount,
  fakeMpRefunds,
  FAKE_APP_URL,
  installFakeMp,
  payFake,
  type FakeAccount,
  type InstalledFakeMp,
} from "@/tests/helpers/mp-connect-fake";
import { addPlanBooking, createPlan } from "@/tests/helpers/plan-factory";
import { addPatient, createEphemeralTenant, ownerClient, sweepOrphanTestTenants, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const COPAGO = 5000_00;
const DEPOSIT = 2000_00;
const CANCEL_WINDOW_MIN = 24 * 60;
const TEST_TIMEOUT = 180_000;
const HOOK_TIMEOUT = 120_000;

type Who = { bookingId: string; patientId: string; scheduledFor: Date };
type Expected = PortalCancelInput["expected"];
/** `expected` del modo `forfeit` (todavía no está en el tipo: lo suma AUS-PORT). */
const forfeit = (forfeitCents: number, feeCents: number, feeOwedCents: number) =>
  ({ mode: "forfeit", forfeitCents, feeCents, feeOwedCents }) as unknown as Expected;

describe.skipIf(!RUN)("[AUS-PT] el paciente cancela desde la app: a tiempo, WhatsApp o «Cancelar igual» (C-AUS4)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let acc: FakeAccount;
  let fake: InstalledFakeMp | null = null;
  let slot = 0;
  const extraUsers: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
  }, HOOK_TIMEOUT);
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    T = await createEphemeralTenant(db);
    fake = installFakeMp({ webhook: (req) => POST(req) });
    acc = await connectFakeAccount(db, T, {});
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: CANCEL_WINDOW_MIN } });
    asAnonymous();
  }, HOOK_TIMEOUT);
  afterEach(async () => {
    fake?.uninstall();
    fake = null;
    asAnonymous();
    await T?.cleanup();
    for (const id of extraUsers.splice(0)) await db.userProfile.deleteMany({ where: { id } });
  }, HOOK_TIMEOUT);

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Multa del consultorio (fija), por ausente y por tardía, cobrable por MP. */
  async function feeRule(cents: number) {
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      `auspt-rule-${uniqueSuffix()}`,
      T.tenantId,
      cents,
      T.userId
    );
  }
  /** `late`: dentro del plazo de 24 h (3 h desde ahora); si no, a 3+ días (a tiempo). 13:00 UTC = 10:00 AR. */
  function nextSlot(late: boolean): Date {
    slot += 1;
    if (late) return new Date(Date.now() + 3 * HOUR + slot * MIN);
    const d = new Date(Date.now() + (3 + slot) * DAY);
    d.setUTCHours(13, 0, 0, 0);
    return d;
  }
  async function plainBooking(o: { late?: boolean; patientId?: string } = {}): Promise<Who> {
    const patientId =
      o.patientId ?? (await addPatient(db, T, { firstName: "Bea", lastName: "Gómez", email: `bea-${randomUUID().slice(0, 8)}@test.local` }));
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        patientId,
        scheduledFor: nextSlot(o.late ?? false),
        durationMin: 45,
        status: "CONFIRMED",
        copagoCents: COPAGO,
        idempotencyKey: `test-${randomUUID()}`,
      },
      select: { id: true, scheduledFor: true },
    });
    return { patientId, bookingId: b.id, scheduledFor: b.scheduledFor };
  }
  /** Link de seña sobre el turno, pagado por la ruta real del webhook (molde de `pp-cxl-cancel`). */
  async function paidDeposit(o: { late?: boolean } = {}) {
    const f = await plainBooking(o);
    const charge = await db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "LINK",
        kind: "DEPOSIT",
        mpAccountId: acc.accountId,
        practitionerId: T.practitionerId,
        patientId: f.patientId,
        bookingId: f.bookingId,
        amountCents: DEPOSIT,
        concept: "Seña del turno",
        publicToken: randomBytes(16).toString("base64url"),
        createdByUserId: T.userId,
        expiresAt: new Date(Date.now() + DAY),
        idempotencyKey: `link:${randomUUID()}`,
      },
    });
    const body = buildChargePreference({
      charge: { id: charge.id, amountCents: DEPOSIT, scheduledFor: new Date() },
      tenantName: "Consultorio de prueba",
      mode: "LINK",
      notificationUrl: connectNotificationUrl(FAKE_APP_URL, acc.webhookRef),
      backUrls: { success: `${FAKE_APP_URL}/ok`, failure: `${FAKE_APP_URL}/ko`, pending: `${FAKE_APP_URL}/pend` },
      expiresAt: new Date(Date.now() + DAY),
    });
    const r = await mpFetch("/checkout/preferences", { token: acc.accessToken, method: "POST", body });
    if (!r.ok) throw new Error("no se creó la preferencia en el fake");
    const pref = r.json as { id: string; init_point: string };
    await db.onlineCharge.update({ where: { id: charge.id }, data: { preferenceId: pref.id, checkoutUrl: pref.init_point } });
    const pay = await payFake(pref.id, "approved");
    expect(pay.webhookResult).toBe("applied");
    return { ...f, chargeId: charge.id, paymentId: pay.paymentId };
  }

  function guestPrincipal(f: Who): PortalCancelInput["principal"] {
    const c = makeBookingManageCookie({ bookingId: f.bookingId, patientId: f.patientId, tenantId: T.tenantId, scheduledFor: f.scheduledFor });
    if (!c) throw new Error("no se pudo emitir la cookie");
    return { kind: "guest", manageCookie: c.value };
  }
  /** Paciente con cuenta del portal vinculada a su ficha (la sesión ya resuelta, como en `pp-cxl-cancel`). */
  async function portalPrincipal(f: Who): Promise<{ principal: PortalCancelInput["principal"]; userId: string }> {
    const userId = randomUUID();
    extraUsers.push(userId);
    await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local` } });
    await db.patient.update({ where: { id: f.patientId }, data: { userId } });
    const ref: PortalPatientRef = {
      userId,
      tenantId: T.tenantId,
      patientId: f.patientId,
      tenant: { id: T.tenantId, slug: T.slug, name: "Consultorio de prueba", vertical: "GENERAL", publicEmail: null },
      modules: new Set(),
      surfacesOpen: true,
      patient: { firstName: "Bea", lastName: "Gómez", assignedPractitionerId: null },
    };
    return { principal: { kind: "ref", ref }, userId };
  }
  const input = (f: Who, expected: Expected, principal = guestPrincipal(f)): PortalCancelInput => ({
    principal,
    bookingId: f.bookingId,
    expectedScheduledFor: f.scheduledFor.toISOString(),
    expected,
    idempotencyKey: randomUUID(),
  });
  const decide = (f: Who) =>
    runWithRls(T.tenantId, (tx) =>
      readPortalCancelDecision(tx, {
        tenantId: T.tenantId,
        bookingId: f.bookingId,
        who: { tenantId: T.tenantId, patientId: f.patientId, userId: null, via: "guest", cookieScheduledForMs: f.scheduledFor.getTime() },
      })
    );
  /** Foto de lo que una decisión sin confirmar no puede escribir. */
  async function snapshot(bookingId: string) {
    const [booking, charges, fees, audits] = await Promise.all([
      db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true, updatedAt: true, cancelSource: true } }),
      db.onlineCharge.findMany({ where: { tenantId: T.tenantId, bookingId }, select: { id: true, status: true, updatedAt: true }, orderBy: { id: "asc" } }),
      db.bookingFee.count({ where: { tenantId: T.tenantId, bookingId } }),
      db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: bookingId } }),
    ]);
    return { booking, charges, fees, audits, refunds: fakeMpRefunds().length };
  }
  const feeOf = (bookingId: string) => db.bookingFee.findFirstOrThrow({ where: { tenantId: T.tenantId, bookingId } });
  async function waitFor<V>(what: string, read: () => Promise<V>, ok: (v: V) => boolean, ms = 5_000): Promise<V> {
    const until = Date.now() + ms;
    for (;;) {
      const v = await read();
      if (ok(v)) return v;
      if (Date.now() > until) throw new Error(`timeout esperando ${what}: ${JSON.stringify(v)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-PT1] tarde sin seña ni multa → modo `whatsapp` con el mensaje armado; nada escrito", async () => {
    const f = await plainBooking({ late: true });
    const before = await snapshot(f.bookingId);
    expect(await decide(f)).toMatchObject({ mode: "whatsapp", message: lateCancelWhatsAppMessage(f.scheduledFor) });
    // «Cancelar» con cualquier hoja vieja no cancela (no hay botón).
    const r = await cancelPortalBooking(input(f, { mode: "cancel", refundCents: 0 }));
    expect(r.ok).toBe(false);
    expect(await snapshot(f.bookingId)).toEqual(before);
  }, TEST_TIMEOUT);

  it("[AUS-PT2] tarde con seña (multa ≤ seña) → modo `forfeit` con la pérdida armada en el server", async () => {
    await feeRule(1500_00);
    const f = await paidDeposit({ late: true });
    const before = await snapshot(f.bookingId);
    expect(await decide(f)).toMatchObject({ mode: "forfeit", forfeitCents: DEPOSIT, feeCents: 1500_00, feeOwedCents: 0 });
    expect(await snapshot(f.bookingId)).toEqual(before);
  }, TEST_TIMEOUT);

  it("[AUS-PT3] «Cancelar igual» con seña: CANCELLED (PATIENT_PORTAL) sin reintegro y el cargo nace PAID por la seña", async () => {
    await feeRule(1500_00);
    const f = await paidDeposit({ late: true });
    const p = await portalPrincipal(f);
    const r = await cancelPortalBooking(input(f, forfeit(DEPOSIT, 1500_00, 0), p.principal));
    expect(r).toMatchObject({ ok: true, replay: false, refund: null });
    expect(await db.booking.findUniqueOrThrow({ where: { id: f.bookingId } })).toMatchObject({
      status: "CANCELLED",
      cancelSource: "PATIENT_PORTAL",
      cancelledByUserId: p.userId,
    });
    // La seña queda (sin reintegro) y consume la multa: el cargo nace PAID con `paidVia = DEPOSIT`.
    expect(await db.onlineCharge.findUniqueOrThrow({ where: { id: f.chargeId }, select: { status: true } })).toEqual({ status: "PAID" });
    expect(fakeMpRefunds().filter((x) => x.paymentId === f.paymentId)).toHaveLength(0);
    expect(await feeOf(f.bookingId)).toMatchObject({
      kind: "LATE_CANCEL",
      origin: "PATIENT_PORTAL",
      status: "PAID",
      paidVia: "DEPOSIT",
      amountCents: 1500_00,
      depositAppliedCents: 1500_00,
      createdByUserId: p.userId,
    });
    // Sin diferencia no hay link del cargo.
    expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, feeId: { not: null } } })).toBe(0);
  }, TEST_TIMEOUT);

  it("[AUS-PT4] tarde con multa y sin seña → «Cancelar igual» crea el cargo PENDING + link de 7 días + mail sin PHI", async () => {
    await feeRule(5000_00);
    const f = await plainBooking({ late: true });
    expect(await decide(f)).toMatchObject({ mode: "forfeit", forfeitCents: 0, feeCents: 5000_00, feeOwedCents: 5000_00 });
    const r = await cancelPortalBooking(input(f, forfeit(0, 5000_00, 5000_00)));
    expect(r).toMatchObject({ ok: true });
    const fee = await feeOf(f.bookingId);
    expect(fee).toMatchObject({ status: "PENDING", origin: "PATIENT_LINK", amountCents: 5000_00, depositAppliedCents: 0 });
    const link = await db.onlineCharge.findFirstOrThrow({ where: { tenantId: T.tenantId, feeId: fee.id } });
    expect(link).toMatchObject({
      origin: "LINK",
      kind: "FREE",
      status: "ACTIVE",
      bookingId: null,
      amountCents: 5000_00,
      concept: bookingFeeConcept(f.scheduledFor),
      idempotencyKey: `fee:${fee.id}:auto`,
    });
    const days = (+link.expiresAt! - Date.now()) / DAY;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    await waitFor(
      "el mail del cargo",
      () => db.emailLog.count({ where: { tenantId: T.tenantId, kind: "booking_fee_patient", entity: "BookingFee", entityId: fee.id } }),
      (n) => n === 1
    );
  }, TEST_TIMEOUT);

  it("[AUS-PT5] `expected` viejo (la pérdida cambió entre la hoja y el envío) → `stale`, nada escrito", async () => {
    await feeRule(5000_00);
    const f = await plainBooking({ late: true });
    const before = await snapshot(f.bookingId);
    // La hoja mostró una multa de $3.000; hoy es de $5.000.
    expect(await cancelPortalBooking(input(f, forfeit(0, 3000_00, 3000_00)))).toEqual({ ok: false, error: "stale" });
    expect(await snapshot(f.bookingId)).toEqual(before);
  }, TEST_TIMEOUT);

  it("[AUS-PT6] a tiempo con seña: reintegro entero (C-PP-M2 intacto), sin cargo, rastro `PATIENT_LINK` del invitado", async () => {
    await feeRule(5000_00);
    const f = await paidDeposit();
    const r = await cancelPortalBooking(input(f, { mode: "refund", refundCents: DEPOSIT }));
    expect(r).toMatchObject({ ok: true, replay: false, refund: { cents: DEPOSIT } });
    expect(fakeMpRefunds().filter((x) => x.paymentId === f.paymentId)).toHaveLength(1);
    expect(await db.bookingFee.count({ where: { tenantId: T.tenantId, bookingId: f.bookingId } })).toBe(0);
    expect(await db.booking.findUniqueOrThrow({ where: { id: f.bookingId } })).toMatchObject({
      status: "CANCELLED",
      cancelSource: "PATIENT_LINK",
      cancelledByUserId: null,
    });
  }, TEST_TIMEOUT);

  it("[AUS-PT7] turno de plan tarde, aun con multa: `notify` («Avisar que no puedo ir»), nunca forfeit ni cargo", async () => {
    await feeRule(5000_00);
    const patientId = await addPatient(db, T);
    const plan = await createPlan(db, T, { patientId, sessions: 1 });
    const scheduledFor = nextSlot(true);
    const bookingId = await addPlanBooking(db, T, { patientId, programId: plan.programId, sessionId: plan.sessionIds[0], scheduledFor, copagoCents: COPAGO });
    const f = { bookingId, patientId, scheduledFor };
    expect(await decide(f)).toMatchObject({ mode: "notify", reason: "plan-booking" });
    expect(await db.bookingFee.count({ where: { tenantId: T.tenantId, bookingId } })).toBe(0);
  }, TEST_TIMEOUT);

  it("[AUS-PT8] el invitado del link de gestión: cargo `PATIENT_LINK` y link con `PORTAL_GUEST_CREATOR`", async () => {
    await feeRule(5000_00);
    const f = await plainBooking({ late: true });
    const r = await cancelPortalBooking(input(f, forfeit(0, 5000_00, 5000_00)));
    expect(r).toMatchObject({ ok: true });
    expect(await db.booking.findUniqueOrThrow({ where: { id: f.bookingId } })).toMatchObject({ status: "CANCELLED", cancelSource: "PATIENT_LINK" });
    const fee = await feeOf(f.bookingId);
    expect(fee).toMatchObject({ origin: "PATIENT_LINK", createdByUserId: PORTAL_GUEST_CREATOR });
    expect(await db.onlineCharge.findFirstOrThrow({ where: { tenantId: T.tenantId, feeId: fee.id } })).toMatchObject({
      createdByUserId: PORTAL_GUEST_CREATOR,
    });
  }, TEST_TIMEOUT);

  it("[AUS-PT9] reprogramado tarde (A1) = tarde: con multa es `forfeit` (ya no `notify`) aunque el horario nuevo esté lejos", async () => {
    await feeRule(5000_00);
    const f = await plainBooking();
    // Lo reprogramó desde el portal cuando faltaban 2 h para el horario viejo (fuera del plazo de 24 h).
    await db.auditEvent.create({
      data: {
        tenantId: T.tenantId,
        entity: "Booking",
        entityId: f.bookingId,
        action: PORTAL_RESCHEDULE_AUDIT,
        payload: { fromScheduledFor: new Date(Date.now() + 2 * HOUR).toISOString() },
      },
    });
    expect(await decide(f)).toMatchObject({ mode: "forfeit", feeCents: 5000_00, feeOwedCents: 5000_00 });
  }, TEST_TIMEOUT);

  it("[AUS-PT10] el mensaje de WhatsApp no tiene servicio, profesional ni paciente (solo día y hora)", async () => {
    const f = await plainBooking({ late: true });
    const [svc, pro] = await Promise.all([
      db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } }),
      db.userProfile.findUniqueOrThrow({ where: { id: T.userId }, select: { fullName: true } }),
    ]);
    const d = (await decide(f)) as unknown as { mode: string; message?: string } | null;
    expect(d?.mode).toBe("whatsapp");
    expect(d?.message).toBe(lateCancelWhatsAppMessage(f.scheduledFor));
    const forbidden = [svc.name, pro.fullName, "Bea", "Gómez"].filter((x): x is string => typeof x === "string" && x.length > 2);
    for (const w of forbidden) expect(JSON.stringify(d)).not.toContain(w);
  }, TEST_TIMEOUT);
});
