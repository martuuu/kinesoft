import { runWithRls } from "@/lib/rls";
import { tryGetActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { givenWordsOf } from "@/lib/patient-short-name";
import { displayMemberName } from "@/lib/display-name";
import { readIdleShellState } from "@/lib/idle-logout-internal";
import { rateLimit } from "@/lib/rate-limit";
import {
  buildBookingIcs,
  calendarFileName,
  icsSequenceFromVersion,
  staffBookingEvent,
  type IcsStatus,
} from "@/lib/calendar-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * MB2-BOOK (C-CAL, §33 §1b) · `GET /agenda/turno/<id>/calendario` — el `.ics` de UN turno para «Agregar a mi
 * calendario» → «Apple / otro calendario» del drawer del turno del staff. Es una route y no un `blob:` armado en el
 * cliente porque en iOS Safari solo una respuesta `text/calendar` de verdad abre el diálogo «Agregar al Calendario».
 *
 * Mismo esquema que el resto de las descargas del staff (`/api/agenda/export`, HC):
 *   1. cierre por inactividad vencido → 401 (este GET no pasa por el layout `(app)`, que es el que redirige al login);
 *   2. sin sesión → 401 (el middleware ya manda al login a quien navega sin cookie; esto cubre la sesión vencida);
 *   3. soporte → 404: soporte mira en pantalla y no baja datos del consultorio (como el export, que le da 403; acá 404
 *      para no confirmar que el turno existe);
 *   4. id con forma de id, rate limit por usuario;
 *   5. el turno `where: { id, tenantId }` dentro de `runWithRls` (en prod la conexión tiene BYPASSRLS: el `tenantId` a
 *      mano es la única barrera) y sin la reserva pública vencida (`notLapsedPublicHoldWhere`, como la agenda);
 *   6. permiso de VER ese turno = el mismo criterio que la agenda (`listAgendaBookings`): `agenda.viewAll`, o el turno
 *      es del profesional del actor. Hoy todos los roles tienen `agenda.viewAll`; la rama del profesional queda como red
 *      (falla cerrado) para un rol futuro sin ella. Turno de otro consultorio, inexistente o sin permiso → 404 igual.
 *
 * Contenido (C-CAL): título «<nombre corto> · <servicio>» y descripción «<servicio> con <profesional>» + link a la
 * agenda de ese día (`staffBookingEvent`): ni título, ni descripción ni notas del turno (pueden ser clínicas). El
 * nombre corto es lo que ya ve en la agenda cualquiera que ve el turno. Un turno cancelado sale `STATUS:CANCELLED` con el
 * mismo UID: si ya estaba en el calendario, bajarlo de nuevo lo tacha.
 */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** El de la descarga suelta: generoso (se toca de a uno), pero corta un raspado turno por turno a ritmo de script. */
const RATE = { limit: 30, windowMs: 60_000 };

function plain(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", ...headers },
  });
}

function icsStatus(status: string): IcsStatus {
  if (status === "CANCELLED") return "CANCELLED";
  return status === "PENDING" ? "TENTATIVE" : "CONFIRMED";
}

export async function GET(req: Request, { params }: { params: { id: string } }): Promise<Response> {
  if ((await readIdleShellState()).kind === "expired") return plain(401, "Unauthorized");
  const actor = await tryGetActor();
  if (!actor) return plain(401, "Unauthorized");
  if (actor.support) return plain(404, "Not found");
  if (!ID_RE.test(params.id ?? "")) return plain(404, "Not found");

  const rl = await rateLimit(`ics:booking:${actor.userId}`, RATE);
  if (!rl.ok) return plain(429, "Too many requests", { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) });

  const booking = await runWithRls(actor.tenantId, (tx) =>
    tx.booking.findFirst({
      where: { id: params.id, tenantId: actor.tenantId, AND: [notLapsedPublicHoldWhere(new Date())] },
      select: {
        id: true,
        practitionerId: true,
        scheduledFor: true,
        durationMin: true,
        status: true,
        isTelemedicine: true,
        guestName: true,
        createdAt: true,
        updatedAt: true,
        patient: { select: { firstName: true, lastName: true } },
        service: { select: { name: true } },
        practitioner: { select: { user: { select: { fullName: true } } } },
        location: { select: { name: true, address: true, city: true } },
      },
    })
  );
  if (!booking) return plain(404, "Not found");

  const caps = await memberCapabilitiesForActor(actor);
  if (!caps.has("agenda.viewAll") && !isActorPractitioner(actor, booking.practitionerId)) return plain(404, "Not found");

  const p = booking.patient;
  const event = staffBookingEvent({
    id: booking.id,
    scheduledFor: booking.scheduledFor,
    durationMin: booking.durationMin,
    serviceName: booking.service.name,
    // Mismo nombre que la agenda (`agenda-page-loader`: `displayMemberName`).
    practitionerName: displayMemberName(booking.practitioner.user.fullName),
    patient: p
      ? { patientName: `${p.firstName} ${p.lastName}`, patientGivenWords: givenWordsOf(p.firstName) }
      : booking.guestName,
    locationName: booking.location?.name ?? null,
    locationAddress: [booking.location?.address, booking.location?.city].filter(Boolean).join(", ") || null,
    telemedicine: booking.isTelemedicine,
    appUrl: new URL(req.url).origin,
  });
  const body = buildBookingIcs({
    uid: event.uid,
    sequence: icsSequenceFromVersion(booking.createdAt, booking.updatedAt),
    start: event.start,
    end: event.end,
    title: event.title,
    location: event.location,
    description: event.description,
    url: event.url,
    status: icsStatus(booking.status),
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${calendarFileName(booking.scheduledFor)}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
