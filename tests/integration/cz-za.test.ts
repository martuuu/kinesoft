/**
 * [CZ-ZA] Revisor ZA de CZ (plata y seguridad, 15-nov): lo que [CZ-$9] / [CZ-$10] no cubrían del contrato de ZA, contra
 * Postgres en los 3 roles. Símbolos reales (`loadClinicHomeExtras` / `portalFeeDueCents`, `getGuestBookingDetail`); se
 * mockea solo la sesión (`asUser`) y la cookie (`next/headers`, integration-setup).
 *
 * Por qué hacen falta: el Inicio del portal y el detalle del invitado leen por el canal service (BYPASSRLS, igual que
 * prod): el `tenantId` / `patientId` a mano es la ÚNICA barrera. [CZ-$9] probaba el ajeno del MISMO consultorio, pero no
 * el mismo usuario con ficha y cargo en OTRO consultorio (el caso real del portal multi-consultorio, `/portal` hub), ni
 * que un cargo cobrado a mano desaparezca del Inicio. [CZ-$10] probaba el detalle con sesión, no el del link de gestión.
 *
 *  - [CZ-ZA1] ZB-13: el cargo PENDING del mismo usuario en OTRO consultorio no suma en el Inicio de este (ni al revés);
 *    cobrado a mano (PAID · MANUAL) o perdonado desaparece; Inicio = Pagos en los dos consultorios.
 *  - [CZ-ZA2] ZB-4/22: el invitado (cookie del link de gestión) ve el cargo de SU turno con las 4 claves y nada más
 *    (ni regla, ni profesional, ni ids); la cookie de otro turno no abre el cargo ajeno.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import { loadClinicHomeExtras, portalFeeDueCents } from "@/components/portal/clinic/home-data";
import { loadPortalPayments } from "@/lib/portal-payments-internal";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { getGuestBookingDetail, PORTAL_BOOKING_DETAIL_KEYS } from "@/lib/portal-bookings-internal";
import { BOOKING_MANAGE_COOKIE, makeBookingManageCookie } from "@/lib/booking-manage-token";
import { __rateLimitInternals } from "@/lib/rate-limit";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser, asAnonymous } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const FEE = 5_000_00;
const HOUR = 3_600_000;

describe.skipIf(!RUN)("[CZ-ZA] plata del portal: aislamiento entre consultorios y vista del invitado", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let slugA = "";
  let slugB = "";
  let me = "";
  const pat: Record<"A" | "B" | "otherA", string> = { A: "", B: "", otherA: "" };
  const rule: Record<"A" | "B", string> = { A: "", B: "" };
  let slot = 0;

  async function ruleFor(t: EphemeralTenant): Promise<string> {
    const r = await db.absenceFeeRule.create({
      data: {
        tenantId: t.tenantId,
        practitionerId: null,
        active: true,
        amountKind: "FIXED",
        fixedCents: FEE,
        onNoShow: true,
        onLateCancel: true,
        chargeViaMp: false,
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        createdByUserId: t.userId,
      },
      select: { id: true },
    });
    return r.id;
  }

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    slugA = (await db.tenant.findUniqueOrThrow({ where: { id: A.tenantId }, select: { slug: true } })).slug;
    slugB = (await db.tenant.findUniqueOrThrow({ where: { id: B.tenantId }, select: { slug: true } })).slug;
    me = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    // El MISMO usuario con ficha en los dos consultorios (portal multi-consultorio).
    pat.A = await addPatient(db, A, { assignedPractitionerId: A.practitionerId, email: `${me}@test.local` });
    pat.B = await addPatient(db, B, { assignedPractitionerId: B.practitionerId, email: `${me}@test.local` });
    await db.patient.update({ where: { id: pat.A }, data: { userId: me } });
    await db.patient.update({ where: { id: pat.B }, data: { userId: me } });
    pat.otherA = await addPatient(db, A, { assignedPractitionerId: A.practitionerId });
    rule.A = await ruleFor(A);
    rule.B = await ruleFor(B);
  }, 120_000);

  afterAll(async () => {
    if (db) {
      await A?.cleanup();
      await B?.cleanup();
      await db.userProfile.deleteMany({ where: { id: me } }).catch(() => {});
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  afterEach(() => {
    cookies().delete(BOOKING_MANAGE_COOKIE);
  });

  /** Turno de hace 2 h, ausente (dentro de la gracia de 24 h de la cookie del invitado). */
  async function noShow(t: EphemeralTenant, patientId: string) {
    slot += 1;
    const b = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() - 2 * HOUR - slot * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        copagoCents: 20_000_00,
        paymentStatus: "UNPAID",
        idempotencyKey: randomUUID(),
      },
      select: { id: true, scheduledFor: true },
    });
    await db.booking.update({ where: { id: b.id }, data: { status: "NO_SHOW" } });
    return b;
  }

  async function fee(t: EphemeralTenant, ruleId: string, b: { id: string }, patientId: string, deposit = 0) {
    const f = await db.bookingFee.create({
      data: {
        tenantId: t.tenantId,
        bookingId: b.id,
        patientId,
        practitionerId: t.practitionerId,
        kind: "NO_SHOW",
        ruleId,
        amountCents: FEE,
        depositAppliedCents: deposit,
        status: "PENDING",
        origin: "STAFF",
        idempotencyKey: `fee:${randomUUID()}`,
        createdByUserId: t.userId,
      },
      select: { id: true },
    });
    return f.id;
  }

  async function pagosOwed(slug: string) {
    asUser(me);
    const ref = await requirePortalPatient(slug);
    return (await loadPortalPayments(ref!)).feesOwedCents;
  }

  it("[CZ-ZA1] ZB-13: el cargo del mismo usuario en OTRO consultorio no suma; cobrado a mano o perdonado desaparece; Inicio = Pagos", async () => {
    asUser(me);
    const baseA = await portalFeeDueCents(slugA);
    asUser(me);
    const baseB = await portalFeeDueCents(slugB);

    const inA = await fee(A, rule.A, await noShow(A, pat.A), pat.A, 1_000_00); // debe 4.000 en A
    await fee(B, rule.B, await noShow(B, pat.B), pat.B); // debe 5.000 en B
    await fee(A, rule.A, await noShow(A, pat.otherA), pat.otherA); // otro paciente de A: nada

    asUser(me);
    const hA = await loadClinicHomeExtras(slugA, { plan: false });
    asUser(me);
    const hB = await loadClinicHomeExtras(slugB, { plan: false });
    expect(hA.feeDueCents - baseA).toBe(4_000_00);
    expect(hB.feeDueCents - baseB).toBe(5_000_00);
    expect(hA.feeDueCents).toBe(await pagosOwed(slugA));
    expect(hB.feeDueCents).toBe(await pagosOwed(slugB));

    // Cobrado a mano en Recepción (lo que deja `collectBookingFee`): sale del Inicio, sin tocar el de B.
    await db.bookingFee.update({
      where: { id: inA },
      data: { status: "PAID", paidVia: "MANUAL", paymentMethod: "CASH", paidAt: new Date(), collectedById: A.userId },
    });
    asUser(me);
    expect((await loadClinicHomeExtras(slugA, { plan: false })).feeDueCents).toBe(baseA);
    asUser(me);
    expect(await portalFeeDueCents(slugB)).toBe(baseB + 5_000_00);
    expect(await pagosOwed(slugA)).toBe(baseA);

    // Perdonado: también sale.
    const waived = await fee(A, rule.A, await noShow(A, pat.A), pat.A);
    asUser(me);
    expect(await portalFeeDueCents(slugA)).toBe(baseA + FEE);
    await db.bookingFee.update({
      where: { id: waived },
      data: { status: "WAIVED", waivedAt: new Date(), waivedByUserId: A.userId, waiveReason: "manual" },
    });
    asUser(me);
    expect(await portalFeeDueCents(slugA)).toBe(baseA);
    expect(await pagosOwed(slugA)).toBe(baseA);
  });

  it("[CZ-ZA2] ZB-4/22: el invitado ve el cargo de SU turno (4 claves, sin ids ni regla); la cookie de otro turno no abre el ajeno", async () => {
    const mine = await noShow(A, pat.A);
    const feeId = await fee(A, rule.A, mine, pat.A, 1_000_00);
    const other = await noShow(A, pat.otherA);
    const otherFeeId = await fee(A, rule.A, other, pat.otherA);

    const cookieFor = (b: { id: string; scheduledFor: Date }, patientId: string) =>
      makeBookingManageCookie({ bookingId: b.id, patientId, tenantId: A.tenantId, scheduledFor: b.scheduledFor, now: new Date() })!
        .value;

    asAnonymous();
    cookies().set(BOOKING_MANAGE_COOKIE, cookieFor(mine, pat.A));
    const d = (await getGuestBookingDetail(mine.id))!;
    expect(d).not.toBeNull();
    expect(d.viewer).toBe("guest");
    expect(Object.keys(d.booking).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    expect(d.booking.fee).toEqual({ kind: "NO_SHOW", amountCents: FEE, status: "PENDING", owedCents: 4_000_00 });
    expect(Object.keys(d.booking.fee!).sort()).toEqual(["amountCents", "kind", "owedCents", "status"]);
    // Patrón de la vista del invitado: sin copago ni plan (no cambió con el campo nuevo).
    expect(d.booking.copagoCents).toBeNull();
    expect(d.booking.isPlanBooking).toBe(false);
    const json = JSON.stringify(d);
    for (const leak of [feeId, otherFeeId, rule.A, pat.otherA, other.id, A.practitionerId]) expect(json).not.toContain(leak);

    // La cookie de MI turno no abre el turno (ni el cargo) del otro paciente.
    expect(await getGuestBookingDetail(other.id)).toBeNull();
    // Una cookie firmada para el otro turno pero con MI paciente (claims cruzados) tampoco.
    cookies().set(BOOKING_MANAGE_COOKIE, cookieFor(other, pat.A));
    const crossed = await getGuestBookingDetail(other.id);
    expect(crossed?.booking.fee ?? null).toBeNull();
  });
});
