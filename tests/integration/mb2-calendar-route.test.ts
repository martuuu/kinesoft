/**
 * MB2-BOOK (C-CAL, §33 §1b) · `GET /agenda/turno/<id>/calendario` — el `.ics` de UN turno para «Agregar a mi
 * calendario» del drawer del staff.
 *
 * Corre el route handler REAL (`app/(app)/agenda/turno/[id]/calendario/route.ts`) contra el Docker local, con los dos
 * roles (`npm run test:integration -- mb2-calendar` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS como prod, donde el
 * `where: { tenantId }` a mano es la única barrera). Solo se mockea la sesión de Supabase (tests/helpers/actor.ts).
 *
 * Lo observable: status, headers (tipo, adjunto con el día AR, sin cache) y el cuerpo (UID estable, horas en UTC,
 * título con el nombre CORTO + servicio, nada clínico del turno, SEQUENCE que sube con cada escritura).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { localToARIso } from "@/lib/datetime-ar";
import { env } from "@/lib/env";

// El 401 real: en dev/test `.env.local` habilita el actor demo y `tryGetActor()` caería al consultorio demo (404) en
// vez de devolver null. Se apaga ANTES de los imports y solo en este archivo (molde de `hc-export-routes.test.ts`).
const demo = vi.hoisted(() => {
  const prev = process.env.KINESOFT_ALLOW_DEMO_ACTOR;
  process.env.KINESOFT_ALLOW_DEMO_ACTOR = "0";
  return { prev };
});

const RUN = process.env.INTEGRATION === "1";
// [MB2-ZF2] ZA-B3: el request llega con un host que NO es el de la app (proxy, preview, `Host` armado a mano). El link
// del `.ics` tiene que salir con `NEXT_PUBLIC_APP_URL`, nunca con este.
const ORIGIN = "http://otro-host.example";
const APP = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
const ar = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));
const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");
const prop = (ics: string, name: string) =>
  unfold(ics)
    .split("\r\n")
    .find((l) => l.startsWith(`${name}:`))
    ?.slice(name.length + 1);

describe.skipIf(!RUN)("[MB2-BOOK] route del .ics de un turno (C-CAL)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let assistantA: string;
  let colleagueA: { userId: string; practitionerId: string };
  let bookingA: string;
  let guestA: string;
  let bookingB: string;
  let lapsedA: string;

  const route = () => import("@/app/(app)/agenda/turno/[id]/calendario/route");
  const get = async (id: string) =>
    (await route()).GET(new Request(`${ORIGIN}/agenda/turno/${encodeURIComponent(id)}/calendario`), { params: { id } });

  const mkBooking = (t: EphemeralTenant, data: Record<string, unknown>) =>
    db.booking.create({
      data: {
        tenantId: t.tenantId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: randomUUID(),
        ...data,
      } as never,
      select: { id: true },
    });

  beforeAll(async () => {
    if (!RUN) return;
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    assistantA = (await addStaff(db, A, "ASSISTANT")).userId;
    colleagueA = await addPractitioner(db, A, "PRACTITIONER");
    const patientA = await addPatient(db, A, { firstName: "María José", lastName: "González" });
    const patientB = await addPatient(db, B, { firstName: "Otro", lastName: "Consultorio" });
    bookingA = (
      await mkBooking(A, {
        patientId: patientA,
        scheduledFor: ar("2027-10-04", "13:00"),
        title: "Lumbalgia aguda",
        description: "Detalle clínico L4-L5",
        notes: "Nota clínica del turno",
      })
    ).id;
    guestA = (await mkBooking(A, { patientId: null, guestName: "Pérez, Juan", scheduledFor: ar("2027-10-04", "21:30"), status: "PENDING" })).id;
    bookingB = (await mkBooking(B, { patientId: patientB, scheduledFor: ar("2027-10-04", "10:00") })).id;
    // Reserva del turnero sin pagar y vencida: para la agenda no existe (`notLapsedPublicHoldWhere`).
    lapsedA = (
      await mkBooking(A, {
        patientId: patientA,
        scheduledFor: ar("2027-10-05", "10:00"),
        status: "PENDING",
        paymentStatus: "UNPAID",
        idempotencyKey: `pub:${randomUUID()}`,
        createdAt: new Date(Date.now() - 24 * 3_600_000),
      })
    ).id;
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
    if (demo.prev === undefined) delete process.env.KINESOFT_ALLOW_DEMO_ACTOR;
    else process.env.KINESOFT_ALLOW_DEMO_ACTOR = demo.prev;
  });

  beforeEach(() => {
    cookies().delete("kine_tenant");
    __rateLimitInternals.reset();
    asAnonymous();
  });

  it("[MB2-BOOK5] sin sesión → 401 sin cache y sin cuerpo de calendario", async () => {
    const res = await get(bookingA);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).not.toContain("BEGIN:VCALENDAR");
  });

  it("[MB2-BOOK6] turno propio → 200 text/calendar, adjunto turno-<día AR>.ics, privado sin cache", async () => {
    asUser(A.userId);
    const res = await get(bookingA);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="turno-2027-10-04.ics"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const ics = await res.text();
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(prop(ics, "METHOD")).toBe("PUBLISH");
    expect(prop(ics, "UID")).toBe(`${bookingA}@kinesoft`);
    // 13:00 AR = 16:00Z (corre con TZ=UTC).
    expect(prop(ics, "DTSTART")).toBe("20271004T160000Z");
    expect(prop(ics, "DTEND")).toBe("20271004T164500Z");
    expect(prop(ics, "STATUS")).toBe("CONFIRMED");
    // Nombre corto + servicio; nada clínico del turno; link a la agenda de ese día.
    expect(prop(ics, "SUMMARY")).toMatch(/^María José G\. · /);
    expect(ics).not.toMatch(/González|Lumbalgia|Detalle clínico|Nota clínica/);
    expect(prop(ics, "URL")).toBe(`${APP}/agenda?date=2027-10-04`);
  });

  it("[MB2-ZF2-1] ZA-B3: el link a la agenda sale con NEXT_PUBLIC_APP_URL, nunca con el host del request", async () => {
    asUser(A.userId);
    const ics = await (await get(bookingA)).text();
    expect(prop(ics, "URL")).toBe(`${APP}/agenda?date=2027-10-04`);
    expect(ics).not.toContain("otro-host.example");
    expect(prop(ics, "DESCRIPTION")).toContain(`Ver en la agenda: ${APP}/agenda?date=2027-10-04`);
  });

  it("[MB2-ZF2-2] ZA-B3: turno sin sede = la principal, con nombre y dirección (como la agenda y Google del drawer)", async () => {
    const loc = await db.location.create({
      data: { tenantId: A.tenantId, name: "Sede Centro", isPrimary: true, address: "Av. Corrientes 1234", city: "CABA" },
      select: { id: true },
    });
    const other = await db.location.create({
      data: { tenantId: A.tenantId, name: "Sede Norte", isPrimary: false, address: "Cabildo 500", city: null },
      select: { id: true },
    });
    const onOther = (await mkBooking(A, { patientId: null, guestName: "Ana Sosa", scheduledFor: ar("2027-10-06", "09:00"), locationId: other.id })).id;
    try {
      asUser(A.userId);
      // bookingA no tiene `locationId`: es de la principal.
      expect(prop(await (await get(bookingA)).text(), "LOCATION")).toBe("Sede Centro\\, Av. Corrientes 1234\\, CABA");
      expect(prop(await (await get(onOther)).text(), "LOCATION")).toBe("Sede Norte\\, Cabildo 500");
      // La principal de OTRO consultorio no se cuela: el turno de B sigue siendo 404 para A y el de B sin sede no
      // toma la de A.
      asUser(B.userId);
      expect(prop(await (await get(bookingB)).text(), "LOCATION")).toBeUndefined();
    } finally {
      await db.booking.deleteMany({ where: { id: onOther } });
      await db.location.deleteMany({ where: { id: { in: [loc.id, other.id] } } });
    }
  });

  it("[MB2-BOOK7] turno de OTRO consultorio → 404 (igual que inexistente o id roto)", async () => {
    asUser(A.userId);
    for (const id of [bookingB, "no-existe-123", "../../etc"]) {
      const res = await get(id);
      expect(res.status, id).toBe(404);
      expect(res.headers.get("cache-control"), id).toBe("private, no-store");
      expect(await res.text(), id).not.toContain("BEGIN:VCALENDAR");
    }
    // Y al revés: el titular de B tampoco baja el de A.
    asUser(B.userId);
    expect((await get(bookingA)).status).toBe(404);
  });

  it("[MB2-BOOK8] la Secretaria y otro profesional del consultorio (agenda.viewAll) lo bajan; sin datos clínicos", async () => {
    for (const u of [assistantA, colleagueA.userId]) {
      asUser(u);
      const res = await get(bookingA);
      expect(res.status, u).toBe(200);
      const ics = await res.text();
      expect(prop(ics, "UID")).toBe(`${bookingA}@kinesoft`);
      expect(ics).not.toMatch(/Lumbalgia|Detalle clínico|Nota clínica/);
    }
  });

  it("[MB2-BOOK9] invitado «Pérez, Juan» → «Juan P.»; PENDING → TENTATIVE; 21:30 AR del 4 = archivo del 4", async () => {
    asUser(A.userId);
    const res = await get(guestA);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="turno-2027-10-04.ics"');
    const ics = await res.text();
    expect(prop(ics, "SUMMARY")).toMatch(/^Juan P\. · /);
    expect(prop(ics, "STATUS")).toBe("TENTATIVE");
    expect(prop(ics, "DTSTART")).toBe("20271005T003000Z");
  });

  it("[MB2-BOOK10] SEQUENCE sube con cada escritura; cancelado → STATUS:CANCELLED con el mismo UID", async () => {
    asUser(A.userId);
    const before = Number(prop(await (await get(guestA)).text(), "SEQUENCE"));
    await db.booking.update({
      where: { id: guestA },
      data: { status: "CANCELLED", updatedAt: new Date(Date.now() + 5_000) },
    });
    const ics = await (await get(guestA)).text();
    expect(Number(prop(ics, "SEQUENCE"))).toBeGreaterThan(before);
    expect(prop(ics, "STATUS")).toBe("CANCELLED");
    expect(prop(ics, "UID")).toBe(`${guestA}@kinesoft`);
  });

  it("[MB2-BOOK11] la reserva del turnero vencida sin pago no existe para la agenda → 404", async () => {
    asUser(A.userId);
    expect((await get(lapsedA)).status).toBe(404);
  });
});
