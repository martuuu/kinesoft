/**
 * [PP-UI-RSC] Gestión del invitado contra Postgres (plan §33 C-PP4, R3, R7, R9; H-KMAIL-2): el canje del link
 * (`/booking/<id>/gestionar/canje`), las pages `gestionar` y `reprogramar` y la route del `.ics`.
 *
 * Símbolos REALES en los tres roles (`test:integration` = kinesoft_app, `:owner` = BYPASSRLS, `:service` =
 * kinesoft_service): los route handlers (`GET`), las pages (server components renderizadas con `renderToStaticMarkup`)
 * y, debajo, las lecturas de MGA y la action de RSC. Se mockea solo lo externo: la cookie y los headers (el jar de
 * `next/headers` de integration-setup, que hace de navegador), la sesión de Supabase (`asUser`), `next/cache`, la
 * navegación de Next (`redirect` tira, como en Next) y el despacho del mail.
 *
 * ⛔ = se rechaza **y** las filas quedan intactas: foto del turno (con `updatedAt`), de la ficha, de los cobros y de los
 * audits del consultorio antes y después. «El GET nunca escribe» se afirma igual en los caminos buenos.
 *
 *   [PP-UI-RSC-I1] canje bueno: 303 sin `t`, cookie httpOnly/Lax/`Path=/booking/<id>`/≤ 1 h, no-referrer/noindex/no-store,
 *                  sin escribir; la page con `?t=` redirige al canje sin leer el turno.
 *   [PP-UI-RSC-I2] canje malo (otro turno, vencido, token `.ics`, valor de cookie, basura, sin `t`): 303 sin cookie, sin escribir.
 *   [PP-UI-RSC-I3] page con la cookie: lo de C-PP4 y nada más (barrido sin PHI), «Guardá este link» vigente, `.ics` de
 *                  solo lectura, CTA de cuenta del consultorio; sin escribir.
 *   [PP-UI-RSC-I4] page ⛔: sin cookie, de otro turno, vencida → genérica; vieja (turno movido) → con el contacto del
 *                  consultorio; `reprogramar` igual.
 *   [PP-UI-RSC-I5] R3: reprogramar como invitado re-escribe la cookie; la page sigue andando con la nueva y la vieja ⛔.
 *   [PP-UI-RSC-I6] `.ics` con cada credencial válida (token `.ics`, cookie, sesión del dueño) e inválida (link de gestión,
 *                  cookie como `t`, otro turno, viejo, vencido, `t` malo con cookie buena, otra cuenta, staff, nadie).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cookies } from "next/headers";

const nav = vi.hoisted(() => ({ redirects: [] as string[] }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/booking/x/gestionar",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    nav.redirects.push(to);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

import { GET as canjeGET } from "@/app/(booking)/booking/[id]/gestionar/canje/route";
import { GET as icsGET } from "@/app/(booking)/booking/[id]/ics/route";
import GuestManagePage from "@/app/(booking)/booking/[id]/gestionar/page";
import GuestReschedulePage from "@/app/(booking)/booking/[id]/reprogramar/page";
import {
  BOOKING_MANAGE_COOKIE,
  makeBookingManageCookie,
  signBookingIcsToken,
  signBookingManageToken,
  verifyBookingIcsToken,
  verifyBookingManageCookie,
  verifyBookingManageToken,
} from "@/lib/booking-manage-token";
import { listPortalRescheduleSlots, reschedulePortalBookingAction } from "@/lib/portal-booking-manage";
import { icsSequenceFromVersion } from "@/lib/calendar-links";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { __setEmailTransportForTests } from "@/lib/email";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { GUEST_COPY } from "@/components/booking/manage/manage-copy";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { createEphemeralTenant, ownerClient, sweepOrphanTestTenants, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const ORIGIN = "http://localhost:3000";
const CLINIC = "Kine Gestión RSC";
const SECRET = {
  dni: "DNI-SECRETO-5512",
  phone: "1155557777",
  email: "guest-secreto@correo.test",
  notes: "nota-secreta-del-kine",
  title: "titulo-secreto-del-turno",
  lastName: "ApellidoSecreto",
};

const at = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));
function weekdays(): string[] {
  const out: string[] = [];
  for (let d = 7; d <= 40; d++) {
    const key = toARDateKey(new Date(Date.now() + d * DAY));
    if (toARDow(new Date(localToARIso(`${key}T12:00:00`))) !== 0) out.push(key);
  }
  return out;
}
const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");
const prop = (ics: string, name: string) =>
  unfold(ics)
    .split("\r\n")
    .find((l) => l.startsWith(`${name}:`))
    ?.slice(name.length + 1);

describe.skipIf(!RUN)("[PP-UI-RSC] gestión del invitado: canje, páginas y .ics (C-PP4)", { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let SVC: string;
  let DAYS: string[];
  // Desde el 6: DAYS[2] y DAYS[3] quedan libres para el reprogramar de I5 (servicio con cupo 1).
  let dayIdx = 6;
  const users: string[] = [];
  /** Ficha creada por el turnero, sin cuenta (el invitado), con PHI de más para el barrido. */
  let guestA: string;
  /** Cuenta del portal con su ficha en A (sesión del dueño para el `.ics`). */
  let me: string;
  let mineA: string;
  let other: string;
  let staffPatient: string;

  async function portalUser(): Promise<string> {
    const id = `pp-ui-rsc-user-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Paciente Portal" } });
    users.push(id);
    return id;
  }

  async function patient(t: EphemeralTenant, userId: string | null, extra: Partial<{ documentId: string; phone: string; email: string; notes: string; lastName: string }> = {}) {
    const s = uniqueSuffix();
    const p = await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: "Lucía",
        lastName: extra.lastName ?? `Rsc ${s}`,
        documentId: extra.documentId ?? `DNI-${s}`,
        email: extra.email ?? `ficha-${s}@test.local`,
        phone: extra.phone ?? null,
        notes: extra.notes ?? null,
        userId,
        selfCreatedAt: userId ? null : new Date(),
      },
      select: { id: true },
    });
    return p.id;
  }

  async function booking(t: EphemeralTenant, patientId: string, o: { when?: Date; status?: "CONFIRMED" | "CANCELLED" } = {}) {
    const when = o.when ?? at(DAYS[dayIdx++ % DAYS.length], "10:00");
    return db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: t === A ? SVC : t.serviceId,
        locationId: null,
        scheduledFor: when,
        durationMin: 60,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: `pub:${t.tenantId}:${randomUUID()}`,
        title: SECRET.title,
        notes: SECRET.notes,
      },
      select: { id: true, scheduledFor: true, createdAt: true, updatedAt: true },
    });
  }

  type B0 = { id: string; scheduledFor: Date };
  const linkFor = (t: EphemeralTenant, patientId: string, b: B0, now?: number) =>
    signBookingManageToken({ bookingId: b.id, patientId, tenantId: t.tenantId, scheduledFor: b.scheduledFor, now });
  const icsFor = (t: EphemeralTenant, patientId: string, b: B0, now?: number) =>
    signBookingIcsToken({ bookingId: b.id, patientId, tenantId: t.tenantId, scheduledFor: b.scheduledFor, now });
  const cookieFor = (t: EphemeralTenant, patientId: string, b: B0, now?: number) =>
    makeBookingManageCookie({ bookingId: b.id, patientId, tenantId: t.tenantId, scheduledFor: b.scheduledFor, now })!.value;
  const setCookie = (value: string | null) => (value == null ? cookies().delete(BOOKING_MANAGE_COOKIE) : cookies().set(BOOKING_MANAGE_COOKIE, value));

  /** Todo lo que un GET podría tocar: el turno, la ficha, los cobros y los audits del consultorio. */
  async function snap(bookingId: string, patientId: string) {
    const [b, p, charges, audits, notifications] = await Promise.all([
      db.booking.findUniqueOrThrow({ where: { id: bookingId } }),
      db.patient.findUniqueOrThrow({ where: { id: patientId } }),
      db.onlineCharge.findMany({ where: { tenantId: A.tenantId }, orderBy: { id: "asc" } }),
      db.auditEvent.findMany({ where: { tenantId: A.tenantId }, orderBy: { id: "asc" } }),
      db.notification.count({ where: { tenantId: A.tenantId } }),
    ]);
    return { b, p, charges, audits, notifications };
  }

  const canje = (id: string, t?: string | null) =>
    canjeGET(new Request(`${ORIGIN}/booking/${id}/gestionar/canje${t == null ? "" : `?t=${encodeURIComponent(t)}`}`), { params: { id } });
  const ics = (id: string, t?: string | null) =>
    icsGET(new Request(`${ORIGIN}/booking/${id}/ics${t == null ? "" : `?t=${encodeURIComponent(t)}`}`), { params: { id } });
  const page = async (id: string, searchParams: Record<string, string> = {}) =>
    renderToStaticMarkup((await GuestManagePage({ params: { id }, searchParams })) as ReactElement);
  const reprogramar = async (id: string) => renderToStaticMarkup((await GuestReschedulePage({ params: { id } })) as ReactElement);

  /** El `Set-Cookie` de una respuesta, partido en atributos (o null si no hay). */
  function setCookieOf(res: Response): { value: string; attrs: Record<string, string | true> } | null {
    const raw = res.headers.get("set-cookie");
    if (!raw) return null;
    const [pair, ...rest] = raw.split(";").map((x) => x.trim());
    const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    expect(name).toBe(BOOKING_MANAGE_COOKIE);
    const attrs: Record<string, string | true> = {};
    for (const a of rest) {
      const i = a.indexOf("=");
      attrs[(i < 0 ? a : a.slice(0, i)).toLowerCase()] = i < 0 ? true : a.slice(i + 1);
    }
    return { value, attrs };
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    for (const t of [A, B]) {
      await db.tenant.update({
        where: { id: t.tenantId },
        data: {
          name: t === A ? CLINIC : "Otro Consultorio RSC",
          portalCancelMinMinutes: 24 * 60,
          portalRescheduleMinMinutes: 60,
          businessHoursStart: 8,
          businessHoursEnd: 23,
          publicSlotStepMin: 30,
          whatsapp: "+5491122223333",
          phone: "011 4444-5555",
        },
      });
    }
    SVC = (
      await db.service.create({
        data: { tenantId: A.tenantId, practitionerId: null, name: "Kine RSC 60", durationMin: 60, priceCents: 0, maxConcurrent: 1 },
      })
    ).id;
    DAYS = weekdays();
    guestA = await patient(A, null, { documentId: SECRET.dni, phone: SECRET.phone, email: SECRET.email, notes: SECRET.notes, lastName: SECRET.lastName });
    me = await portalUser();
    other = await portalUser();
    mineA = await patient(A, me);
    await patient(A, other);
    staffPatient = await patient(A, A.userId);
  }, 180_000);

  beforeEach(() => {
    __rateLimitInternals.reset();
    nav.redirects.length = 0;
    setCookie(null);
    asAnonymous();
    __setEmailTransportForTests(async () => ({ ok: true, transport: "resend", providerId: `re_${randomUUID()}` }));
  });
  afterEach(() => {
    __setEmailTransportForTests(null);
    setCookie(null);
    asAnonymous();
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } }).catch(() => {});
    await db?.$disconnect();
  }, 180_000);

  // ───────────────────────────────────────────────────────────────────────────
  it("[PP-UI-RSC-I1] canje bueno: 303 sin t, cookie de C-PP4 y nada escrito; la page con ?t= va al canje", async () => {
    const b = await booking(A, guestA);
    const t = linkFor(A, guestA, b);
    const before = await snap(b.id, guestA);

    const res = await canje(b.id, t);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/booking/${b.id}/gestionar`);
    expect(res.headers.get("location")).not.toContain("t=");
    // H-RSC-UI-2 (integrador de W4): el no-referrer lo pone `next.config.mjs` ([PP-INT-W4-2]); la route ya no lo manda
    // (Next lo agregaba después del global: dos valores). El valor exacto en la respuesta real lo pide [PP-UI-RSC-E2E].
    expect(res.headers.get("referrer-policy")).toBeNull();
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    const c = setCookieOf(res)!;
    expect(c).not.toBeNull();
    expect(c.attrs.httponly).toBe(true);
    expect(c.attrs.samesite).toBe("Lax");
    expect(c.attrs.path).toBe(`/booking/${b.id}`);
    const maxAge = Number(c.attrs["max-age"]);
    expect(maxAge).toBeGreaterThan(3500);
    expect(maxAge).toBeLessThanOrEqual(3600);
    // Es una COOKIE (dominio `cookie`), de este turno, y no vale como link ni como `.ics`.
    expect(verifyBookingManageCookie(c.value, { expectedBookingId: b.id, currentScheduledFor: b.scheduledFor })).toMatchObject({
      status: "ok",
      claims: { bookingId: b.id, patientId: guestA, tenantId: A.tenantId },
    });
    expect(verifyBookingManageToken(c.value, { expectedBookingId: b.id }).status).toBe("invalid");
    expect(verifyBookingIcsToken(c.value, { expectedBookingId: b.id }).status).toBe("invalid");
    // La cookie nunca vive más que el link: con un link que vence en 30 min, la cookie también.
    const near = await booking(A, guestA, { when: new Date(Date.now() - 24 * HOUR + 30 * 60_000) });
    const short = setCookieOf(await canje(near.id, linkFor(A, guestA, near)))!;
    expect(Number(short.attrs["max-age"])).toBeLessThanOrEqual(30 * 60);

    // La page con `?t=` no pinta nada: redirige al canje (la route es la que escribe la cookie).
    await expect(page(b.id, { t })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(nav.redirects).toEqual([`/booking/${b.id}/gestionar/canje?t=${encodeURIComponent(t)}`]);
    expect(await snap(b.id, guestA)).toEqual(before);
  });

  it("[PP-UI-RSC-I2] canje malo: 303 sin cookie (otro turno, vencido, .ics, valor de cookie, basura, sin t) y nada escrito", async () => {
    const b = await booking(A, guestA);
    const sibling = await booking(A, guestA);
    const inB = await booking(B, await patient(B, null));
    const before = await snap(b.id, guestA);
    const bad: Array<[string, string | null]> = [
      ["link de otro turno de la misma ficha", linkFor(A, guestA, sibling)],
      ["link de otro consultorio", linkFor(B, guestA, { id: inB.id, scheduledFor: inB.scheduledFor })],
      ["vencido", linkFor(A, guestA, b, Date.now() - 100 * DAY)],
      ["token .ics", icsFor(A, guestA, b)],
      ["valor de cookie", cookieFor(A, guestA, b)],
      ["basura", "abc.def"],
      ["vacío", ""],
      ["sin t", null],
    ];
    for (const [label, t] of bad) {
      const res = await canje(b.id, t);
      expect(res.status, label).toBe(303);
      expect(res.headers.get("location"), label).toBe(`/booking/${b.id}/gestionar`);
      expect(res.headers.get("set-cookie"), label).toBeNull();
      expect(res.headers.get("referrer-policy"), label).toBeNull(); // de next.config ([PP-INT-W4-2])
    }
    // Un id que nunca emitimos: 404 (sin Location armada con cualquier cosa).
    const weird = await canjeGET(new Request(`${ORIGIN}/booking/x%2Fy/gestionar/canje?t=a`), { params: { id: "x/y" } });
    expect(weird.status).toBe(404);
    expect(weird.headers.get("set-cookie")).toBeNull();
    expect(await snap(b.id, guestA)).toEqual(before);
  });

  it("[PP-UI-RSC-I3] page con la cookie: lo de C-PP4 y nada de PHI; «Guardá este link» vigente; .ics de solo lectura", async () => {
    const b = await booking(A, guestA);
    const c = setCookieOf(await canje(b.id, linkFor(A, guestA, b)))!;
    setCookie(c.value);
    const before = await snap(b.id, guestA);

    const html = await page(b.id);
    expect(html).toContain('data-guest-booking="CONFIRMED"');
    expect(html).toContain(GUEST_COPY.title);
    expect(html).toContain(CLINIC);
    expect(html).toContain("Kine RSC 60");
    // Sin PHI: ni DNI, ni teléfono, ni email, ni notas, ni título del turno, ni el apellido de la ficha.
    for (const s of Object.values(SECRET)) expect(html, s).not.toContain(s);
    expect(html).not.toMatch(/tenantId|patientId|userId|documentId|obra social|cobertura/i);
    // Acciones con las reglas del portal: en plazo y sin plata → cambiar + cancelar (sin reintegro).
    expect(html).toContain(`href="/booking/${b.id}/reprogramar"`);
    expect(html).toContain("Cancelar turno");
    // CTA de cuenta que vuelve a ESTE consultorio.
    expect(html).toContain(`href="/portal?c=${A.slug}"`);

    // «Guardá este link»: un link de gestión VIGENTE de este turno (no la cookie).
    const saved = html.match(/\/booking\/[^/"]+\/gestionar\?t=([A-Za-z0-9_.%-]+)/);
    expect(saved).not.toBeNull();
    const savedToken = decodeURIComponent(saved![1]);
    expect(verifyBookingManageToken(savedToken, { expectedBookingId: b.id, currentScheduledFor: b.scheduledFor }).status).toBe("ok");
    expect(savedToken).not.toBe(c.value);

    // «Agregar al calendario»: el `.ics` con el token de SOLO lectura (no canjea nada).
    const icsHref = html.match(/href="([^"]*\/booking\/[^/"]+\/ics\?t=[^"]+)"/);
    expect(icsHref).not.toBeNull();
    const icsToken = new URL(icsHref![1].replace(/&amp;/g, "&"), ORIGIN).searchParams.get("t")!;
    expect(verifyBookingIcsToken(icsToken, { expectedBookingId: b.id }).status).toBe("ok");
    expect(verifyBookingManageToken(icsToken, { expectedBookingId: b.id }).status).toBe("invalid");

    expect(await snap(b.id, guestA)).toEqual(before);
  });

  it("[PP-UI-RSC-I4] page ⛔: sin cookie, de otro turno o vencida → genérica; vieja (turno movido) → con el consultorio", async () => {
    const b = await booking(A, guestA);
    const sibling = await booking(A, guestA);
    const cases: Array<[string, string | null]> = [
      ["sin cookie", null],
      ["cookie de otro turno", cookieFor(A, guestA, sibling)],
      ["cookie vencida", cookieFor(A, guestA, b, Date.now() - 2 * HOUR)],
      ["link en vez de cookie", linkFor(A, guestA, b)],
    ];
    for (const [label, value] of cases) {
      setCookie(value);
      const before = await snap(b.id, guestA);
      for (const html of [await page(b.id), await reprogramar(b.id)]) {
        expect(html, label).toContain("data-guest-expired");
        expect(html, label).toContain(GUEST_COPY.expiredTitle);
        // Genérica: sin consultorio (no se deriva de un id suelto) y sin nada del turno.
        expect(html, label).not.toContain(CLINIC);
        expect(html, label).not.toContain("wa.me");
        expect(html, label).not.toContain("Kine RSC 60");
      }
      expect(await snap(b.id, guestA), label).toEqual(before);
    }

    // Link viejo: el turno se movió después del canje. La cookie es nuestra y de este turno → con el consultorio.
    const moved = await booking(A, guestA);
    setCookie(setCookieOf(await canje(moved.id, linkFor(A, guestA, moved)))!.value);
    await db.booking.update({ where: { id: moved.id }, data: { scheduledFor: new Date(moved.scheduledFor.getTime() + HOUR) } });
    const before = await snap(moved.id, guestA);
    for (const html of [await page(moved.id), await reprogramar(moved.id)]) {
      expect(html).toContain("data-guest-expired");
      expect(html).toContain(CLINIC);
      expect(html).toContain("https://wa.me/5491122223333");
      expect(html).not.toContain("Kine RSC 60");
      for (const s of Object.values(SECRET)) expect(html, s).not.toContain(s);
    }
    expect(await snap(moved.id, guestA)).toEqual(before);
  });

  it("[PP-UI-RSC-I5] R3: reprogramar como invitado re-escribe la cookie; la page sigue con la nueva y la vieja ⛔", async () => {
    const b = await booking(A, guestA, { when: at(DAYS[2], "10:00") });
    const old = setCookieOf(await canje(b.id, linkFor(A, guestA, b)))!.value;
    setCookie(old);

    const html = await reprogramar(b.id);
    expect(html).toContain('data-reschedule-step="pick"');
    expect(html).toContain(`href="/booking/${b.id}/gestionar"`); // «‹ Tu turno»
    for (const s of Object.values(SECRET)) expect(html, s).not.toContain(s);

    const day = DAYS[3];
    const slots = await listPortalRescheduleSlots({ scope: { kind: "guest" }, bookingId: b.id, day });
    if (!slots.ok || slots.data.kind !== "day") throw new Error(`sin horarios: ${JSON.stringify(slots)}`);
    const to = slots.data.slots.find((s) => s.available && s.iso === at(day, "15:00").toISOString())!;
    expect(to).toBeTruthy();
    const r = await reschedulePortalBookingAction({
      scope: { kind: "guest" },
      bookingId: b.id,
      expectedScheduledFor: b.scheduledFor.toISOString(),
      toScheduledFor: to.iso,
    });
    expect(r).toMatchObject({ ok: true, data: { scheduledForIso: to.iso } });
    const fresh = cookies().get(BOOKING_MANAGE_COOKIE)!.value;
    expect(fresh).not.toBe(old);

    // Con la cookie nueva la page muestra el horario nuevo y «Guardá este link» firmado sobre ese horario.
    const after = await page(b.id);
    expect(after).toContain('data-guest-booking="CONFIRMED"');
    const saved = after.match(/\/booking\/[^/"]+\/gestionar\?t=([A-Za-z0-9_.%-]+)/)!;
    expect(verifyBookingManageToken(decodeURIComponent(saved[1]), { expectedBookingId: b.id, currentScheduledFor: new Date(to.iso) }).status).toBe("ok");
    // El link viejo canjea (sin base) pero la page lo rechaza: con el consultorio, sin el turno.
    setCookie(old);
    const stale = await page(b.id);
    expect(stale).toContain("data-guest-expired");
    expect(stale).toContain(CLINIC);
  });

  it("[PP-UI-RSC-I6] .ics: token .ics, cookie o sesión del dueño → archivo; todo lo demás → 404 sin escribir", async () => {
    const b = await booking(A, mineA); // ficha con cuenta: sirve para las tres credenciales
    const sibling = await booking(A, mineA);
    const theirs = await booking(A, staffPatient);
    const before = await snap(b.id, mineA);
    const row = await db.booking.findUniqueOrThrow({ where: { id: b.id } });

    const expectIcs = async (res: Response, label: string) => {
      expect(res.status, label).toBe(200);
      expect(res.headers.get("content-type"), label).toBe("text/calendar; charset=utf-8");
      expect(res.headers.get("content-disposition"), label).toMatch(/^attachment; filename="turno-\d{4}-\d{2}-\d{2}\.ics"$/);
      expect(res.headers.get("cache-control"), label).toBe("private, no-store");
      expect(res.headers.get("referrer-policy"), label).toBeNull(); // de next.config ([PP-INT-W4-2])
      expect(res.headers.get("x-robots-tag"), label).toMatch(/noindex/);
      expect(res.headers.get("set-cookie"), label).toBeNull();
      const body = await res.text();
      expect(prop(body, "UID"), label).toBe(`${b.id}@kinesoft`);
      expect(prop(body, "SEQUENCE"), label).toBe(String(icsSequenceFromVersion(row.createdAt, row.updatedAt)));
      expect(prop(body, "SUMMARY"), label).toBe(`Turno en ${CLINIC}`);
      expect(prop(body, "STATUS"), label).toBe("CONFIRMED");
      expect(body, label).not.toContain("Kine RSC 60");
      for (const s of Object.values(SECRET)) expect(body, s).not.toContain(s);
      expect(body, label).not.toContain("Lucía");
    };
    const expect404 = async (res: Response, label: string) => {
      expect(res.status, label).toBe(404);
      expect(res.headers.get("set-cookie"), label).toBeNull();
      expect(res.headers.get("content-type") ?? "", label).not.toContain("calendar");
    };

    // 1) token `.ics` (sin cookie ni sesión).
    await expectIcs(await ics(b.id, icsFor(A, mineA, b)), "token .ics");
    // 2) cookie de gestión de ESTE turno.
    setCookie(cookieFor(A, mineA, b));
    await expectIcs(await ics(b.id), "cookie");
    setCookie(null);
    // 3) sesión del dueño.
    asUser(me);
    await expectIcs(await ics(b.id), "sesión del dueño");
    asAnonymous();

    // Inválidas.
    const moved = await booking(A, mineA);
    const movedIcs = icsFor(A, mineA, moved);
    await db.booking.update({ where: { id: moved.id }, data: { scheduledFor: new Date(moved.scheduledFor.getTime() + HOUR) } });
    const cases: Array<[string, () => void, string, string | null]> = [
      ["link de gestión como t", () => {}, b.id, linkFor(A, mineA, b)],
      ["valor de cookie como t", () => {}, b.id, cookieFor(A, mineA, b)],
      ["token .ics de otro turno", () => {}, b.id, icsFor(A, mineA, sibling)],
      ["token .ics vencido", () => {}, b.id, icsFor(A, mineA, b, Date.now() - 100 * DAY)],
      ["token .ics viejo (turno movido)", () => {}, moved.id, movedIcs],
      ["t malo con cookie buena (no cae a la cookie)", () => setCookie(cookieFor(A, mineA, b)), b.id, "abc.def"],
      ["t malo con sesión del dueño (no cae a la sesión)", () => asUser(me), b.id, ""],
      ["cookie de otro turno", () => setCookie(cookieFor(A, mineA, sibling)), b.id, null],
      ["otra cuenta", () => asUser(other), b.id, null],
      ["staff con ficha vinculada, su propio turno", () => asUser(A.userId), theirs.id, null],
      ["sin credencial", () => {}, b.id, null],
    ];
    for (const [label, who, id, t] of cases) {
      setCookie(null);
      asAnonymous();
      who();
      await expect404(await ics(id, t), label);
    }
    setCookie(null);
    asAnonymous();

    // Cancelado: mismo UID con STATUS:CANCELLED (bajarlo de nuevo lo tacha).
    const gone = await booking(A, mineA, { status: "CANCELLED" });
    const res = await ics(gone.id, icsFor(A, mineA, gone));
    expect(res.status).toBe(200);
    expect(prop(await res.text(), "STATUS")).toBe("CANCELLED");

    expect(await snap(b.id, mineA)).toEqual(before);
  });
});
