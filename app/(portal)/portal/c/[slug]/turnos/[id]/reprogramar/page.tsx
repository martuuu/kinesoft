// load-ok: notFound() del turno o de una ventana cerrada; en el portal un notFound en el stream responde 200 (AUDIT:3601 fila 153) y no hay test de status. Hereda el esqueleto del consultorio.
/**
 * [PP-UI-CLI] «Cambiar día y horario» de un turno del paciente (prototipo `consultorio.html#reprogramar`, C-PP-M3,
 * D-PP-5).
 *
 * El veredicto es el del detalle (`getPortalBookingDetail` → `selfService.reschedule`, la MISMA lectura que la escritura
 * de RSC): con `allowed` se pinta el selector con la primera ventana de horarios, que se pide acá en el server con la
 * MISMA action que usa el cliente para «Días siguientes» (`listPortalRescheduleSlots`: rate limit `pub:slots:<ip>`,
 * identidad por la sesión, nunca ids del cliente); así la pantalla llega con los horarios y sin un spinner.
 * Sin `allowed`: la nota de K-SELF (`rescheduleContactNote`: fuera de plazo, cambios agotados, plazo apagado, sin
 * confirmar) y WhatsApp / teléfono del consultorio (E4).
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPortalBookingDetail } from "@/lib/portal-bookings-internal";
import { listPortalRescheduleSlots } from "@/lib/portal-booking-manage";
import { SELF_SERVICE_COPY, rescheduleContactNote } from "@/lib/portal-self-service-copy";
import { clinicBooking, clinicBookings } from "@/lib/portal-paths";
import type { ClinicContactAccess, RescheduleVerdict } from "@/lib/portal-self-service-types";
import { ContactButtons, Note } from "@/components/portal/clinic/booking-blocks";
import { RescheduleFlow } from "@/components/portal/clinic/reschedule-flow";
import { DETAIL_COPY } from "@/components/portal/clinic/clinic-copy";
import s from "@/components/portal/clinic/clinic.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Cambiar día y horario" };

/** Servicio que el consultorio no ofrece online con ese profesional (hallazgo 84): no hay grilla pública que ofrecer. */
const NOT_OFFERED = "Este turno no se puede cambiar online. Para cambiarlo, escribile al consultorio.";

export default async function ClinicBookingReschedulePage({ params }: { params: { slug: string; id: string } }) {
  const res = await getPortalBookingDetail(params.slug, params.id);
  if (!res) notFound();
  const { clinic, booking: b } = res;
  const slug = clinic.slug;
  const detail = clinicBooking(slug, b.bookingId);
  const verdict = b.selfService.reschedule;

  const unavailable = (text: string, contact: ClinicContactAccess | null) => (
    <div className={`${s.page} ${s.narrow}`} data-reschedule-step="unavailable">
      <h1 className={s.title}>{SELF_SERVICE_COPY.reschedule.title}</h1>
      <Note tone="warn">{text}</Note>
      <ContactButtons contact={contact} />
      <Link className={`${s.btn} ${s.block}`} data-variant="outline" href={detail}>
        {DETAIL_COPY.backToBooking}
      </Link>
    </div>
  );
  const verdictText = (v: RescheduleVerdict | null) =>
    v?.kind === "contact"
      ? rescheduleContactNote(v, { clinicName: clinic.name, rescheduleMinMinutes: clinic.windows.rescheduleMinMinutes })
      : DETAIL_COPY.notAvailable;

  if (verdict.kind !== "allowed") return unavailable(verdictText(verdict), b.clinicContact);

  const r = await listPortalRescheduleSlots({ scope: { kind: "patient", slug }, bookingId: b.bookingId });
  if (!r.ok) return unavailable(r.error, null);
  if (r.data.kind === "unavailable") {
    return unavailable(r.data.reason === "not-offered" ? NOT_OFFERED : verdictText(r.data.verdict), r.data.clinicContact);
  }
  if (r.data.kind !== "window") notFound();

  return (
    <RescheduleFlow
      scope={{ kind: "patient", slug }}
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
      links={{ detail, list: clinicBookings(slug), calendar: `${detail}#calendario` }}
    />
  );
}
