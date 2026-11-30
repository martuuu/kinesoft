/**
 * [PP-UI-RSC] `GET /booking/<id>/reprogramar` · «Cambiar día y horario» del invitado (plan §33 C-PP4, C-PP-M3, R3, D-PP-5;
 * prototipo `design_source/pp0/turnero.html#g-reprogramar`).
 *
 * Misma pantalla que la del portal (`RescheduleFlow` de UI-CLI, H-CLI-3) con `scope: { kind: "guest" }`:
 *   - el veredicto sale del detalle del invitado (`getGuestBookingDetail`, la MISMA lectura que la escritura de RSC); sin
 *     cookie de este turno, vencida o vieja → «Este link ya no sirve»;
 *   - la primera ventana de horarios se pide en el server con la MISMA action que usa el cliente para «Días siguientes»
 *     (`listPortalRescheduleSlots`: rate limit `pub:slots:<ip>`, identidad = la cookie, nunca ids del cliente);
 *   - confirmar va por `reschedulePortalBookingAction`, que al invitado le re-escribe la cookie atada al horario NUEVO
 *     (R3; la action se postea a esta ruta y la cookie tiene `Path=/booking/<id>`). Sin eso, el siguiente paso caía en
 *     «Este link ya no sirve». El link del mail viejo muere y sale un mail con el nuevo; quien dejó solo el celular lo
 *     guarda desde «Guardá este link» de la página de gestión.
 *
 * Headers como `gestionar`: `force-dynamic` (no-store de Next), `noindex` y `referrer: no-referrer`.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { getGuestBookingDetail } from "@/lib/portal-bookings-internal";
import { listPortalRescheduleSlots } from "@/lib/portal-booking-manage";
import { SELF_SERVICE_COPY, rescheduleContactNote } from "@/lib/portal-self-service-copy";
import { bookingManage } from "@/lib/portal-paths";
import type { ClinicContactAccess, RescheduleVerdict } from "@/lib/portal-self-service-types";
import { ContactButtons, Note } from "@/components/portal/clinic/booking-blocks";
import { RescheduleFlow } from "@/components/portal/clinic/reschedule-flow";
import { DETAIL_COPY } from "@/components/portal/clinic/clinic-copy";
import c from "@/components/portal/clinic/clinic.module.css";
import { GuestFrame } from "@/components/booking/manage/guest-frame";
import { GuestExpired } from "@/components/booking/manage/guest-expired";
import { guestExpiredClinic } from "@/components/booking/manage/guest-manage-internal";
import { GUEST_COPY, bookingManageRescheduled } from "@/components/booking/manage/manage-copy";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: SELF_SERVICE_COPY.reschedule.title,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Servicio que el consultorio no ofrece online con ese profesional (hallazgo 84): no hay grilla pública que ofrecer. */
const NOT_OFFERED = "Este turno no se puede cambiar online. Para cambiarlo, escribile al consultorio.";

export default async function GuestReschedulePage({ params }: { params: { id: string } }) {
  const res = await getGuestBookingDetail(params.id);
  if (!res) return <GuestExpired clinic={await guestExpiredClinic(params.id)} />;
  const { clinic, booking: b } = res;
  const detail = bookingManage(b.bookingId);
  const back = { href: detail, label: GUEST_COPY.back };
  const verdict = b.selfService.reschedule;

  const unavailable = (text: string, contact: ClinicContactAccess | null) => (
    <GuestFrame clinic={clinic} back={back}>
      <div className={`${c.page} ${c.narrow}`} data-reschedule-step="unavailable">
        <h1 className={c.title}>{SELF_SERVICE_COPY.reschedule.title}</h1>
        <Note tone="warn">{text}</Note>
        <ContactButtons contact={contact} />
        <Link className={`${c.btn} ${c.block}`} data-variant="outline" href={detail} prefetch={false}>
          {DETAIL_COPY.backToBooking}
        </Link>
      </div>
    </GuestFrame>
  );
  const verdictText = (v: RescheduleVerdict | null) =>
    v?.kind === "contact"
      ? rescheduleContactNote(v, { clinicName: clinic.name, rescheduleMinMinutes: clinic.windows.rescheduleMinMinutes })
      : DETAIL_COPY.notAvailable;

  if (verdict.kind !== "allowed") return unavailable(verdictText(verdict), b.clinicContact);

  const r = await listPortalRescheduleSlots({ scope: { kind: "guest" }, bookingId: b.bookingId });
  if (!r.ok) {
    // `notAllowed` = la cookie dejó de valer entre el detalle y la grilla (vencida en ese instante): misma pantalla.
    if (r.code === "notAllowed") return <GuestExpired clinic={await guestExpiredClinic(params.id)} />;
    return unavailable(r.error, null);
  }
  if (r.data.kind === "unavailable") {
    return unavailable(r.data.reason === "not-offered" ? NOT_OFFERED : verdictText(r.data.verdict), r.data.clinicContact);
  }
  if (r.data.kind !== "window") return unavailable(DETAIL_COPY.notAvailable, null);

  return (
    <GuestFrame clinic={clinic} back={back}>
      <RescheduleFlow
        scope={{ kind: "guest" }}
        bookingId={b.bookingId}
        currentIso={b.scheduledForIso}
        serviceName={b.serviceName}
        durationMin={b.durationMin}
        practitionerName={b.practitionerName}
        placeLabel={[b.locationName, b.locationAddress].filter(Boolean).join(" · ") || null}
        paidOnlineCents={b.paidOnlineCents}
        remaining={r.data.remaining}
        initialWindow={r.data.window}
        nowIso={new Date().toISOString()}
        // HF-TRN: después del cambio, «Volver a tu turno» y «Agregar al calendario» llevan `?reprogramado=1`: «Tu turno»
        // abre con la tarjeta de estado «Turno reprogramado» (antes no decía nada y el cambio pasaba desapercibido).
        links={{
          detail,
          list: bookingManageRescheduled(detail),
          calendar: `${bookingManageRescheduled(detail)}#calendario`,
          listLabel: GUEST_COPY.backToBooking,
        }}
        guest
      />
    </GuestFrame>
  );
}
