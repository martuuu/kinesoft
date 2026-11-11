/**
 * [PP-PAY] Pago de un turno desde el portal (plan §33 §5.3 C-PP-M1; D-PP-2; M2 del revisor de W1).
 *
 * Símbolos reales (`startPortalBookingPayment`, `getPortalBookingPayOptions`, `loadPortalPayments`, `chargeViewOf` +
 * `cobroRowView`) contra Postgres, en los 3 roles. Se mockea la sesión de Supabase (`asUser`), `next/headers`
 * (integration-setup) y la red de Mercado Pago (`installFakeMp`: la preferencia se crea y se vence de verdad en el fake).
 *
 * Lo que se afirma es el efecto observable: la fila de `OnlineCharge` (kind, monto, key, creador, concepto, estado y
 * motivo de anulación), la preferencia del fake (creada / vencida) y la ausencia de filas en los rechazos.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import {
  getPortalBookingPayOptions,
  loadPortalPayments,
  PORTAL_GUEST_CREATOR,
  startPortalBookingPayment,
} from "@/lib/portal-payments-internal";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { BOOKING_MANAGE_COOKIE, makeBookingManageCookie } from "@/lib/booking-manage-token";
import { chargeFlagsOf, chargeViewOf } from "@/lib/online-charges-view";
import { cobroRowView } from "@/lib/cobros-view";
import { PORTAL_PAY_COPY } from "@/lib/portal-payments-logic";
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
import { connectFakeAccount, fakeMpGetPreference, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const COPAGO = 20_000_00;
const SEÑA = 5_000_00;

describe.skipIf(!RUN)("[PP-PAY] pago de un turno desde el portal", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp;
  let accountId = "";
  let me: string; // usuario del portal
  let mePatient: string;
  let otherPatient: string;
  let noAccountKine: { userId: string; practitionerId: string };
  let slug = "";
  let slot = 0;
  const extraUsers: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    slug = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true } })).slug;
    noAccountKine = await addPractitioner(db, T, "PRACTITIONER");
    me = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    mePatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId, email: `${me}@test.local` });
    await db.patient.update({ where: { id: mePatient }, data: { userId: me } });
    otherPatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    fake = installFakeMp();
    accountId = (await connectFakeAccount(db, T, { practitionerId: T.practitionerId })).accountId;
  }, 60_000);

  afterAll(async () => {
    fake?.uninstall();
    if (db) {
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: { in: [me, ...extraUsers] } } }).catch(() => {});
      await db.$disconnect();
    }
  });

  beforeEach(async () => {
    __rateLimitInternals.reset();
    cookies().delete(BOOKING_MANAGE_COOKIE);
    process.env.MP_CONNECT_MODE = "fake";
    await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: SEÑA, useClinicAccount: false });
    await db.mpAccount.update({ where: { id: accountId }, data: { status: "ACTIVE", reauthRequiredAt: null } });
    asUser(me);
  });

  async function seedBooking(o: { patientId?: string; practitionerId?: string; status?: "CONFIRMED" | "COMPLETED" | "PENDING" } = {}) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: o.patientId ?? mePatient,
        practitionerId: o.practitionerId ?? T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + 3 * DAY + slot * 3_600_000),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        paymentStatus: "UNPAID",
        copagoCents: COPAGO,
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true, patientId: true },
    });
  }

  /** Link del STAFF vivo (como `createPaymentLink`): key `link:`, el owner como creador, sin preferencia. */
  async function staffLink(bookingId: string, kind: "FULL" | "DEPOSIT" = "FULL", amountCents = COPAGO) {
    return db.onlineCharge.create({
      data: {
        tenantId: T.tenantId,
        origin: "LINK",
        kind,
        mpAccountId: accountId,
        practitionerId: T.practitionerId,
        patientId: mePatient,
        bookingId,
        amountCents,
        copagoBasisCents: kind === "FULL" ? COPAGO : null,
        concept: "Sesión armada por la recepción",
        publicToken: randomBytes(16).toString("base64url"),
        expiresAt: new Date(Date.now() + 7 * DAY),
        idempotencyKey: `link:${randomUUID()}`,
        createdByUserId: T.userId,
      },
      select: { id: true },
    });
  }

  const pay = (bookingId: string, purpose: "DEPOSIT" | "REST", sheetUuid = randomUUID()) =>
    startPortalBookingPayment({ kind: "patient", slug }, { bookingId, purpose, sheetUuid });
  const links = (bookingId: string) => db.onlineCharge.findMany({ where: { bookingId, origin: "LINK" }, orderBy: { createdAt: "asc" } });

  it("[PP-PAY1] REST desde el portal: LINK FULL del turno, key `portal:`, creador = paciente, 24 h, concepto sin PHI, preferencia con back_urls a /pagar", async () => {
    const b = await seedBooking();
    const uuid = randomUUID();
    const r = await pay(b.id, "REST", uuid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [row] = await links(b.id);
    expect(row).toMatchObject({
      id: r.chargeId,
      origin: "LINK",
      kind: "FULL",
      status: "ACTIVE",
      amountCents: COPAGO,
      copagoBasisCents: COPAGO,
      mpAccountId: accountId,
      patientId: mePatient,
      createdByUserId: me,
      idempotencyKey: `portal:${b.id}:REST:${uuid}`,
    });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(DAY + 5_000);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(DAY - 60_000);
    // C-PP6: «Saldo del turno del lun 09/11 10:30», sin servicio ni nada clínico.
    expect(row.concept).toMatch(/^Saldo del turno del (dom|lun|mar|mié|jue|vie|sáb) \d{2}\/\d{2} \d{2}:\d{2}$/);
    const service = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    expect(row.concept).not.toContain(service.name);
    const pref = fakeMpGetPreference(row.preferenceId!);
    expect(pref?.amountCents).toBe(COPAGO);
    expect((pref!.backUrls as { success: string }).success).toBe(`${r.payUrl}?r=ok`);
    expect(new URL(r.payUrl).pathname).toBe(`/pagar/${row.publicToken}`);
    expect(r.checkoutUrl).toBe(row.checkoutUrl);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, action: "paymentLink.create", entityId: row.id } });
    expect(audit.payload).toMatchObject({ via: "portal", guest: false, purpose: "REST" });
    expect(JSON.stringify(audit.payload)).not.toContain(row.publicToken!);
  });

  it("[PP-PAY2] replay de la misma hoja = el mismo cobro (una sola fila, misma URL)", async () => {
    const b = await seedBooking();
    const uuid = randomUUID();
    const a = await pay(b.id, "DEPOSIT", uuid);
    const again = await pay(b.id, "DEPOSIT", uuid);
    expect(a.ok && again.ok).toBe(true);
    if (!a.ok || !again.ok) return;
    expect(again.chargeId).toBe(a.chargeId);
    expect(again.checkoutUrl).toBe(a.checkoutUrl);
    const rows = await links(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "DEPOSIT", amountCents: SEÑA, copagoBasisCents: null });
    expect(rows[0].concept).toMatch(/^Seña del turno del /);
  });

  it("[PP-PAY3] link vivo del STAFF → se reusa su /pagar (no se crea nada)", async () => {
    const b = await seedBooking();
    const s = await staffLink(b.id);
    const opts = await getPortalBookingPayOptions({ kind: "patient", slug }, b.id);
    expect(opts).toMatchObject({ kind: "payable", options: [{ purpose: "REST", amountCents: COPAGO }] });
    const r = await pay(b.id, "REST");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.chargeId).toBe(s.id);
    const rows = await links(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].preferenceId).not.toBeNull();
    // La seña no se ofrece con un link del staff vivo: la única opción es la que armó la recepción.
    expect((await pay(b.id, "DEPOSIT")).ok).toBe(false);
    expect(await links(b.id)).toHaveLength(1);
  });

  it("[PP-PAY4] cambiar de propósito anula el link anterior (`manual`) y vence su preferencia en Mercado Pago (M2)", async () => {
    const b = await seedBooking();
    const dep = await pay(b.id, "DEPOSIT");
    expect(dep.ok).toBe(true);
    if (!dep.ok) return;
    const before = await db.onlineCharge.findUniqueOrThrow({ where: { id: dep.chargeId } });
    expect(fakeMpGetPreference(before.preferenceId!)?.expired).toBe(false);

    const rest = await pay(b.id, "REST");
    expect(rest.ok).toBe(true);
    if (!rest.ok) return;
    expect(rest.chargeId).not.toBe(dep.chargeId);
    const old = await db.onlineCharge.findUniqueOrThrow({ where: { id: dep.chargeId } });
    expect(old).toMatchObject({ status: "CANCELLED", cancelReason: "manual", cancelledByUserId: me });
    expect(fakeMpGetPreference(old.preferenceId!)?.expired).toBe(true);
    const live = await db.onlineCharge.findMany({ where: { bookingId: b.id, status: "ACTIVE" } });
    expect(live.map((c) => c.id)).toEqual([rest.chargeId]);
  });

  it("[PP-PAY5] algo AUTHORIZED bloquea (en proceso), sin escribir", async () => {
    const b = await seedBooking();
    const s = await staffLink(b.id);
    await db.onlineCharge.update({ where: { id: s.id }, data: { status: "AUTHORIZED" } });
    const r = await pay(b.id, "REST");
    expect(r).toMatchObject({ ok: false, reason: "in-flight", message: PORTAL_PAY_COPY.unavailable["in-flight"] });
    expect(await links(b.id)).toHaveLength(1);
  });

  it("[PP-PAY6] Mercado Pago apagado bloquea", async () => {
    const b = await seedBooking();
    process.env.MP_CONNECT_MODE = "off";
    try {
      expect(await pay(b.id, "REST")).toMatchObject({ ok: false, reason: "off" });
    } finally {
      process.env.MP_CONNECT_MODE = "fake";
    }
    expect(await links(b.id)).toHaveLength(0);
  });

  it("[PP-PAY7] política OFF bloquea", async () => {
    const b = await seedBooking();
    await setPaymentPolicy(db, T.tenantId, { mode: "OFF" });
    expect(await pay(b.id, "REST")).toMatchObject({ ok: false, reason: "off" });
    expect(await links(b.id)).toHaveLength(0);
  });

  it("[PP-PAY8] cuenta no ACTIVE (reconectar) o sin cuenta bloquea", async () => {
    const b = await seedBooking();
    await db.mpAccount.update({ where: { id: accountId }, data: { status: "REAUTH_REQUIRED", reauthRequiredAt: new Date() } });
    expect(await pay(b.id, "REST")).toMatchObject({ ok: false, reason: "no-account" });
    await db.mpAccount.update({ where: { id: accountId }, data: { status: "ACTIVE", reauthRequiredAt: null } });
    const other = await seedBooking({ practitionerId: noAccountKine.practitionerId });
    expect(await pay(other.id, "REST")).toMatchObject({ ok: false, reason: "no-account" });
    expect(await links(b.id)).toHaveLength(0);
    expect(await links(other.id)).toHaveLength(0);
  });

  it("[PP-PAY9] turno de otra ficha → «Turno no encontrado», sin escribir ni revelar nada", async () => {
    const b = await seedBooking({ patientId: otherPatient });
    const r = await pay(b.id, "REST");
    expect(r).toMatchObject({ ok: false, reason: "not-found", message: PORTAL_PAY_COPY.unavailable["not-yours"] });
    expect(await getPortalBookingPayOptions({ kind: "patient", slug }, b.id)).toMatchObject({ kind: "unavailable", reason: "not-found" });
    expect(await links(b.id)).toHaveLength(0);
    // Un id inexistente responde exactamente igual.
    expect(await pay("noexiste123", "REST")).toEqual(r);
  });

  it("[PP-PAY10] invitado: con la cookie de ESE turno paga (creador `portal-guest`); con la de otro turno, rechazo", async () => {
    const mine = await seedBooking();
    const other = await seedBooking();
    const cookieFor = (bk: { id: string; scheduledFor: Date }) =>
      makeBookingManageCookie({ bookingId: bk.id, patientId: mePatient, tenantId: T.tenantId, scheduledFor: bk.scheduledFor })!.value;

    const wrong = await startPortalBookingPayment({ kind: "guest", cookie: cookieFor(other) }, { bookingId: mine.id, purpose: "REST", sheetUuid: randomUUID() });
    expect(wrong).toMatchObject({ ok: false, reason: "not-found" });
    expect(await links(mine.id)).toHaveLength(0);
    // Sin cookie (la de `cookies()` vacía): rechazo.
    expect(await startPortalBookingPayment({ kind: "guest" }, { bookingId: mine.id, purpose: "REST", sheetUuid: randomUUID() })).toMatchObject({ ok: false, reason: "not-found" });

    cookies().set(BOOKING_MANAGE_COOKIE, cookieFor(mine));
    const ok = await startPortalBookingPayment({ kind: "guest" }, { bookingId: mine.id, purpose: "REST", sheetUuid: randomUUID() });
    expect(ok.ok).toBe(true);
    const [row] = await links(mine.id);
    expect(row).toMatchObject({ createdByUserId: PORTAL_GUEST_CREATOR, patientId: mePatient, kind: "FULL" });

    // Reprogramado (otro `scheduledFor`): la cookie vieja ya no vale.
    await db.booking.update({ where: { id: other.id }, data: { scheduledFor: new Date(other.scheduledFor.getTime() + DAY) } });
    expect(
      await startPortalBookingPayment({ kind: "guest", cookie: cookieFor(other) }, { bookingId: other.id, purpose: "REST", sheetUuid: randomUUID() })
    ).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("[PP-PAY11] Cobros muestra «Link de pago · desde el portal» (y el link del staff, el origen de siempre)", async () => {
    const b = await seedBooking();
    const r = await pay(b.id, "REST");
    expect(r.ok).toBe(true);
    const s = await seedBooking();
    await staffLink(s.id);
    const rows = await db.onlineCharge.findMany({
      where: { bookingId: { in: [b.id, s.id] } },
      include: { mpAccount: { select: { kind: true } } },
    });
    const view = (c: (typeof rows)[number]) =>
      cobroRowView(
        chargeViewOf(
          {
            ...c,
            accountKind: c.mpAccount.kind,
            practitionerName: null,
            flags: chargeFlagsOf(c.rawPayload),
            imputedKind: null,
          },
          { appUrl: "https://app.test" }
        )
      );
    const portal = rows.find((c) => c.bookingId === b.id)!;
    const staff = rows.find((c) => c.bookingId === s.id)!;
    expect(view(portal).originLabel).toBe(PORTAL_PAY_COPY.fromPortal);
    expect(view(portal).title).toBe(portal.concept);
    expect(view(staff).originLabel).toBe("Link de pago");
  });

  // Fixer de PP-W2: consultorio suspendido → el portal no ofrece ni crea pagos (BO2-D, como CXL y RSC).
  it("[PP-PAY13] [PP-W2F16] consultorio suspendido: «off» en la hoja y en el POST, sin filas; reactivado, paga", async () => {
    const b = await seedBooking();
    await db.tenant.update({ where: { id: T.tenantId }, data: { status: "SUSPENDED", statusChangedAt: new Date() } });
    try {
      // La identidad del portal ya corta con el consultorio suspendido (`requirePortalPatient`): se prueba el invitado,
      // que no pasa por ahí (la cookie de gestión sigue siendo válida).
      const c = makeBookingManageCookie({ bookingId: b.id, patientId: mePatient, tenantId: T.tenantId, scheduledFor: b.scheduledFor })!;
      const guest = { kind: "guest" as const, cookie: c.value };
      expect(await getPortalBookingPayOptions(guest, b.id)).toMatchObject({ kind: "unavailable", reason: "off" });
      expect(await startPortalBookingPayment(guest, { bookingId: b.id, purpose: "DEPOSIT", sheetUuid: randomUUID() })).toMatchObject({
        ok: false,
        reason: "off",
      });
      expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, bookingId: b.id } })).toBe(0);
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { status: "ACTIVE", statusChangedAt: new Date() } });
    }
    expect(await pay(b.id, "DEPOSIT")).toMatchObject({ ok: true });
  });

  it("[PP-PAY12] pestaña Pagos: «Para pagar» con las opciones del server e historial por allow-list", async () => {
    // Cuenta y ficha propias: las de arriba ya tienen una docena de turnos (el tope de «Para pagar» es 10).
    const u = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: u, email: `${u}@test.local` } });
    extraUsers.push(u);
    const pat = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    await db.patient.update({ where: { id: pat }, data: { userId: u } });
    asUser(u);
    const b = await seedBooking({ patientId: pat });
    const ref = await requirePortalPatient(slug);
    expect(ref).not.toBeNull();
    const dto = await loadPortalPayments(ref!);
    const item = dto.payable.find((p) => p.bookingId === b.id);
    expect(item?.options.map((o) => [o.purpose, o.amountCents])).toEqual([
      ["DEPOSIT", SEÑA],
      ["REST", COPAGO],
    ]);
    expect(dto.payable.some((p) => p.bookingId === b.id && p.isPlan)).toBe(false);
    // Allow-list: ni token, ni key, ni preferencia, ni servicio en el payload.
    const json = JSON.stringify(dto);
    for (const k of ["publicToken", "idempotencyKey", "preferenceId", "checkoutUrl", "rawPayload", "serviceId", "practitionerId"]) {
      expect(json).not.toContain(`"${k}"`);
    }
    // Un turno de otra ficha no aparece.
    const foreign = await seedBooking({ patientId: otherPatient });
    const dto2 = await loadPortalPayments(ref!);
    expect(dto2.payable.some((p) => p.bookingId === foreign.id)).toBe(false);
  });
});
