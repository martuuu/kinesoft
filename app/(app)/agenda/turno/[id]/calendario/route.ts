import { runWithRls } from "@/lib/rls";
import { tryGetActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { notLapsedPublicHoldWhere } from "@/lib/booking-visibility";
import { givenWordsOf } from "@/lib/patient-short-name";
import { displayMemberName } from "@/lib/display-name";
import { readIdleShellState } from "@/lib/idle-logout-internal";
import { rateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { ARCHIVE_COPY } from "@/lib/archive-types";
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
 *   5b. BC4 (C-ARC4 (d)): un turno en Archivados → 404 con «Este turno está en Archivados.» (mismo permiso de ver que
 *      el punto 6; sin permiso, el 404 de siempre);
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

/** «Dirección, Ciudad» de la sede (la misma forma que arma el drawer con `locationAddresses`). */
function locationAddressOf(l: { address: string | null; city: string | null } | null): string | null {
  return [l?.address, l?.city].map((s) => s?.trim()).filter(Boolean).join(", ") || null;
}

export async function GET(_req: Request, { params }: { params: { id: string } }): Promise<Response> {
  if ((await readIdleShellState()).kind === "expired") return plain(401, "Unauthorized");
  const actor = await tryGetActor();
  if (!actor) return plain(401, "Unauthorized");
  if (actor.support) return plain(404, "Not found");
  if (!ID_RE.test(params.id ?? "")) return plain(404, "Not found");

  const rl = await rateLimit(`ics:booking:${actor.userId}`, RATE);
  if (!rl.ok) return plain(429, "Too many requests", { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) });

  const loaded = await runWithRls(actor.tenantId, async (tx) => {
    const booking = await tx.booking.findFirst({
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
    });
    // [MB2-ZF2] ZA-B3 · paridad con el drawer: un turno sin `locationId` es de la sede PRINCIPAL y la agenda (y el link
    // de Google del drawer) lo rotulan con ella (`lib/bookings.ts`: `locationName` = principal). Sin esto el `.ics` de
    // ese turno salía sin LOCATION y el de Google con el nombre: el mismo turno, dos eventos distintos. Como la agenda,
    // la principal sale aunque esté inactiva (el turno ya está ahí).
    const location =
      booking && !booking.location
        ? await tx.location.findFirst({
            where: { tenantId: actor.tenantId, isPrimary: true },
            select: { name: true, address: true, city: true },
          })
        : booking?.location ?? null;
    if (booking) return { kind: "live" as const, booking, location };
    // BC4 (C-ARC4 (d)): el turno puede estar en Archivados (el helper de arriba lo excluye, como a la agenda). Solo en
    // este camino de 404 (+1 sentencia, nunca en la descarga normal): el mismo `{ id, tenantId }` sin el helper, sin
    // ningún dato del turno más que de quién es (para el mismo permiso de abajo).
    const hidden = await tx.booking.findFirst({
      where: { id: params.id, tenantId: actor.tenantId },
      select: { practitionerId: true, archivedAt: true },
    });
    return hidden?.archivedAt ? { kind: "archived" as const, practitionerId: hidden.practitionerId } : null;
  });
  if (!loaded) return plain(404, "Not found");

  const caps = await memberCapabilitiesForActor(actor);
  if (loaded.kind === "archived") {
    // Mismo permiso de VER que el turno vivo: quien no lo vería en la agenda recibe el 404 de siempre (sin oráculo).
    if (!caps.has("agenda.viewAll") && !isActorPractitioner(actor, loaded.practitionerId)) return plain(404, "Not found");
    return plain(404, ARCHIVE_COPY.bookingArchived);
  }
  const { booking, location } = loaded;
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
    locationName: location?.name ?? null,
    locationAddress: locationAddressOf(location),
    telemedicine: booking.isTelemedicine,
    // [MB2-ZF2] ZA-B3: el origen canónico de la app y no el host del request. `req.url` lo arma el server con el
    // `Host` que mandó el cliente (o el de un preview/proxy): el link «Ver en la agenda» quedaba guardado en el
    // calendario de la persona apuntando a ese host. Mismo criterio que los mails (`NEXT_PUBLIC_APP_URL`).
    appUrl: env.NEXT_PUBLIC_APP_URL,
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
