// Sin Actor (paciente sin cuenta, o con la cuenta del portal): canal service, SOLO LECTURA, con `tenantId` y `patientId`
// a mano en el WHERE (en prod la conexión tiene BYPASSRLS: es la única barrera, AGENTS §4).
import { prismaService as prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { publicPractitionerName } from "@/lib/display-name";
import { verifyBookingIcsToken } from "@/lib/booking-manage-token";
import { resolveGuest } from "@/lib/portal-bookings-internal";
import { getPortalUser, requirePortalPatient } from "@/lib/portal-identity-internal";
import { patientBookingCalendarEvent } from "@/lib/email/templates-bookings";
import { bookingIcsUid, buildBookingIcs, calendarFileName, icsSequenceFromVersion, type IcsStatus } from "@/lib/calendar-links";
import { BOOKING_ARCHIVED_PATIENT_ICS_COPY } from "@/lib/bookings-constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * [PP-UI-RSC] `GET /booking/<id>/ics` · el `.ics` de UN turno para el paciente (C-CAL, R9/R11; H-KMAIL-2 actualizado por
 * PP-W1-FIX M5). Es una route y no un `blob:` armado en el cliente porque en iOS Safari solo una respuesta `text/calendar`
 * de verdad abre «Agregar al Calendario».
 *
 * Quién lo puede bajar (una sola credencial decide; ninguna se canjea por otra):
 *   1. `?t=<token .ics>` (mail, resultado del turnero, detalle del portal): `verifyBookingIcsToken(t, { expectedBookingId:
 *      id, currentScheduledFor })`. SOLO el token de solo lectura: un link de gestión o el valor de una cookie en `t` dan
 *      `invalid` (dominios de MAC distintos) → 404, igual que vencido, de otro turno o viejo (reprogramado). Con `t`
 *      presente no se mira nada más: un `t` malo no cae a la cookie ni a la sesión.
 *   2. Sin `t`, la cookie de gestión `ks_bm` de ESTE turno (`resolveGuest`: firma, turno, vencimiento y horario contra la
 *      fila): desde la página de gestión del invitado.
 *   3. Sin `t` ni cookie, la sesión del portal del paciente DUEÑO (C-PP1: `requirePortalPatient(slug)` del consultorio del
 *      turno, y la ficha de la sesión tiene que ser la del turno). Staff, superadmin o cuenta deshabilitada → no.
 *   Nada de eso → 404 (no se confirma que el turno exista). Un turno que el consultorio archivó (BC4, C-ARC4 (d)) → 404 con
 *   «Este turno fue cancelado.» solo para su dueño.
 *
 * Contenido (C-CAL): UID `<id>@kinesoft` (el mismo que el mail, la agenda exportada y el drawer del staff) y SEQUENCE de la
 * versión de la fila (`icsSequenceFromVersion`: crece con cada reprogramación, así el calendario reemplaza el evento).
 * Título «Turno en <Consultorio>» (`patientBookingCalendarEvent`, el mismo del link de Google del mail): sin servicio,
 * sin nombre, sin nada clínico; lugar = sede y dirección; descripción = «Con <profesional>» (nombre público). Un turno
 * cancelado sale `STATUS:CANCELLED` con el mismo UID (bajarlo de nuevo lo tacha).
 *
 * Nunca escribe ni deja cookie (es un GET de solo lectura); `Cache-Control: private, no-store`, `Referrer-Policy:
 * no-referrer` (la URL puede traer el token; desde `next.config.mjs`) y `noindex`. Rate limit por IP como el de la descarga del staff (corta un
 * raspado a ritmo de script; adivinar un token no es viable: MAC de 256 bits). Logs: id y motivo, nunca el token.
 */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RATE = { limit: 30, windowMs: 60_000 } as const;

// `Referrer-Policy: no-referrer` lo pone `next.config.mjs` (`bookingManageReferrerPaths`, H-RSC-UI-2): si la route lo
// mandaba también, Next lo agregaba DESPUÉS del global y la respuesta salía con dos valores.
const NO_STORE = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}

function icsStatus(status: string): IcsStatus {
  if (status === "CANCELLED") return "CANCELLED";
  return status === "PENDING" ? "TENTATIVE" : "CONFIRMED";
}

/** Dueño del turno según la credencial: el par (tenantId, patientId) con el que se lee la fila. */
type Owner = { tenantId: string; patientId: string; via: "ics" | "cookie" | "session" };

async function ownerFromSession(bookingId: string): Promise<Owner | null> {
  const me = await getPortalUser();
  // C-PP1: sin sesión del portal, o staff / superadmin / deshabilitada → nada (ni siquiera se busca el turno).
  if (!me || me.denied !== null) return null;
  const b = await prisma.booking.findFirst({
    where: { id: bookingId },
    select: { tenantId: true, patientId: true, tenant: { select: { slug: true } } },
  });
  if (!b?.patientId) return null;
  const ref = await requirePortalPatient(b.tenant.slug);
  if (!ref || ref.tenantId !== b.tenantId || ref.patientId !== b.patientId) return null;
  return { tenantId: ref.tenantId, patientId: ref.patientId, via: "session" };
}

export async function GET(req: Request, { params }: { params: { id: string } }): Promise<Response> {
  const id = params.id;
  if (!ID_RE.test(id ?? "")) return notFound();
  const rl = await rateLimit(`pub:ics:${clientIp(req.headers)}`, RATE);
  if (!rl.ok) {
    return new Response("Too many requests", {
      status: 429,
      headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8", "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) },
    });
  }

  const url = new URL(req.url);
  const t = url.searchParams.has("t") ? url.searchParams.get("t") ?? "" : null;

  let owner: Owner | null = null;
  if (t !== null) {
    // Firma, forma, turno y reloj antes de ir a la base (el horario se compara después, con la fila).
    const pre = verifyBookingIcsToken(t, { expectedBookingId: id });
    if (pre.status !== "ok") {
      logger.info("booking.ics.refused", { bookingId: id, via: "ics", reason: pre.status });
      return notFound();
    }
    owner = { tenantId: pre.claims.tenantId, patientId: pre.claims.patientId, via: "ics" };
  } else {
    const guest = await resolveGuest(id);
    owner = guest ? { tenantId: guest.claims.tenantId, patientId: guest.claims.patientId, via: "cookie" } : await ownerFromSession(id);
    if (!owner) return notFound();
  }

  const b = await prisma.booking.findFirst({
    where: { id, tenantId: owner.tenantId, patientId: owner.patientId, AND: [notLapsedPublicHoldWhere(new Date())] },
    select: {
      scheduledFor: true,
      durationMin: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      tenant: { select: { name: true } },
      // DIR-0: sin `email`; el paciente nunca ve el email del profesional como nombre.
      practitioner: { select: { user: { select: { fullName: true } } } },
      location: { select: { name: true, address: true } },
    },
  });
  if (!b) {
    // BC4 (C-ARC4 (d)): el consultorio archivó el turno (el helper lo excluye). Para el paciente es un turno cancelado
    // («Archivados» es una pantalla del consultorio). Solo en este camino de 404 (+1 sentencia) y con el MISMO dueño ya
    // verificado (`tenantId` + `patientId` de la credencial): no es un oráculo de ids ajenos.
    const hidden = await prisma.booking.findFirst({
      where: { id, tenantId: owner.tenantId, patientId: owner.patientId },
      select: { archivedAt: true },
    });
    if (hidden?.archivedAt) {
      logger.info("booking.ics.refused", { bookingId: id, via: owner.via, reason: "archived" });
      return new Response(BOOKING_ARCHIVED_PATIENT_ICS_COPY, {
        status: 404,
        headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return notFound();
  }
  if (owner.via === "ics") {
    // `stale` = el turno se reprogramó después de firmar el mail: ese `.ics` traería el horario viejo → 404 (H-KMAIL-2).
    const again = verifyBookingIcsToken(t, { expectedBookingId: id, currentScheduledFor: b.scheduledFor });
    if (again.status !== "ok") {
      logger.info("booking.ics.refused", { bookingId: id, via: "ics", reason: again.status });
      return notFound();
    }
  }

  let body: string;
  try {
    const ev = patientBookingCalendarEvent({
      clinicName: b.tenant.name,
      practitionerName: publicPractitionerName(b.practitioner.user.fullName),
      scheduledFor: b.scheduledFor,
      durationMin: b.durationMin,
      locationName: b.location?.name ?? null,
      locationAddress: b.location?.address ?? null,
    });
    body = buildBookingIcs({
      uid: bookingIcsUid(id),
      sequence: icsSequenceFromVersion(b.createdAt, b.updatedAt),
      start: ev.start,
      end: ev.end,
      title: ev.title,
      location: ev.location,
      description: ev.description,
      status: icsStatus(b.status),
    });
  } catch (err) {
    // Fecha rota: nunca un archivo roto en el calendario de la persona.
    logger.warn("booking.ics.build_failed", { bookingId: id, error: err instanceof Error ? err.name : "unknown" });
    return notFound();
  }
  return new Response(body, {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${calendarFileName(b.scheduledFor)}"`,
    },
  });
}
