/**
 * [PP-UI-CLI] Piezas server (sin JS) de las pantallas de turnos del consultorio: la tarjeta de la lista, el rótulo de
 * estado, las notas, los accesos al consultorio (E4) y el vacío. Copia visual del prototipo `design_source/pp0/`.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { PortalBookingListItem } from "@/lib/portal-bookings-internal";
import type { SelfServiceNote } from "@/lib/portal-self-service-copy";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { clinicBooking } from "@/lib/portal-paths";
import { ChevronRight } from "@/components/portal/ui/icons";
import { arTime, bookingStatusTag, dateTile, type StatusTone } from "./clinic-format";
import { clinicContactHrefs } from "./clinic-contact-links";
import type { ClinicContactAccess } from "@/lib/portal-self-service-types";
import { preferredCalendar } from "@/lib/calendar-links";
import { IconCalendar, IconCalendarPlus, IconChat, IconCheck, IconClock, IconExternal, IconInfo, IconPhone } from "./icons";
import s from "./clinic.module.css";

export function Tag({ tone, children }: { tone?: StatusTone | "plan"; children: ReactNode }) {
  return (
    <span className={s.tag} data-tone={tone}>
      {children}
    </span>
  );
}

const NOTE_ICON = { neutral: IconClock, warn: IconClock, ok: IconCheck, info: IconInfo, danger: IconInfo } as const;

export function Note({
  tone = "neutral",
  children,
  role,
  icon,
}: {
  tone?: SelfServiceNote["tone"] | "info" | "danger";
  children: ReactNode;
  role?: "status" | "alert";
  icon?: ReactNode;
}) {
  const I = NOTE_ICON[tone];
  return (
    <p className={s.note} data-tone={tone === "neutral" ? undefined : tone} role={role}>
      {icon ?? <I />}
      <span>{children}</span>
    </p>
  );
}

/** Tarjeta de un turno en «Próximos» / «Historial» (prototipo `.card.appt`). Lleva al detalle. */
export function BookingCard({ slug, b, now }: { slug: string; b: PortalBookingListItem; now: Date }) {
  const tile = dateTile(b.scheduledForIso, now);
  const past = new Date(b.scheduledForIso).getTime() < now.getTime();
  const status = bookingStatusTag(b.status, b.scheduledForIso, now);
  // En Próximos el «Confirmado» de cada fila es ruido (son todos): se muestra solo lo que cambia algo.
  const showStatus = past || b.status !== "CONFIRMED";
  const sub = [b.practitionerName, b.locationName].filter(Boolean).join(" · ");
  return (
    <Link href={clinicBooking(slug, b.bookingId)} className={`${s.card} ${s.appt}`} data-booking-row="">
      <span className={s.dtile} data-past={past ? "" : undefined} aria-hidden="true">
        <span className={s.dtTop}>{tile.top}</span>
        <span className={s.dtDay}>{tile.day}</span>
        <span className={s.dtWeek}>{tile.weekday}</span>
      </span>
      <span className={s.apptMain}>
        <span className={s.apptTime}>
          {arTime(b.scheduledForIso)} · {b.serviceName}
        </span>
        {sub ? <span className={s.apptSub}>{sub}</span> : null}
        {showStatus || b.isPlanBooking ? (
          <span className={s.tags}>
            {showStatus ? <Tag tone={status.tone}>{status.label}</Tag> : null}
            {b.isPlanBooking ? <Tag tone="plan">Parte de tu plan</Tag> : null}
          </span>
        ) : null}
      </span>
      <ChevronRight className={s.chev} />
    </Link>
  );
}

/**
 * E4 / D-PP-4: WhatsApp y teléfono DEL CONSULTORIO cuando algún camino manda a escribirle (fuera de plazo, plazo apagado,
 * bloqueo de plata, cambios agotados). Solo los canales que publicó; sin ninguno no se pinta nada.
 */
export function ContactButtons({ contact }: { contact: ClinicContactAccess | null }) {
  const h = clinicContactHrefs(contact);
  if (!h.whatsapp && !h.phone) return null;
  return (
    <div className={h.whatsapp && h.phone ? s.actions2 : s.actions} data-clinic-contact="">
      {h.whatsapp ? (
        <a className={s.btn} data-variant="outline" href={h.whatsapp} target="_blank" rel="noopener noreferrer">
          <IconChat />
          {SELF_SERVICE_COPY.contact.whatsapp}
          <span className="k-sr-only"> del consultorio (se abre en otra pestaña)</span>
        </a>
      ) : null}
      {h.phone ? (
        <a className={s.btn} data-variant="outline" href={h.phone}>
          <IconPhone />
          {SELF_SERVICE_COPY.contact.call}
          <span className="k-sr-only"> al consultorio</span>
        </a>
      ) : null}
    </div>
  );
}

/**
 * BC3 C-AUS10 · el aviso de la política DEL PROFESIONAL del turno (plazos, seña y multa), con las líneas tal cual las
 * armó el server (`policyNotice`, copy único de `bookingPolicyNotice`). En el detalle la primera línea (siempre la de
 * los plazos) repite lo que ya dicen las notas de autogestión (`selfServiceNotes`), así que por defecto se omite
 * (`withWindows` la deja, para una pantalla sin esas notas). Sin líneas que mostrar, nada.
 */
export function PolicyNotice({ lines, withWindows = false }: { lines: readonly string[] | null | undefined; withWindows?: boolean }) {
  const shown = (lines ?? []).slice(withWindows ? 0 : 1).filter((l) => l.trim() !== "");
  if (shown.length === 0) return null;
  return (
    <p className={s.note} data-tone="info" data-policy-notice="">
      <IconInfo />
      <span>{shown.join(" ")}</span>
    </p>
  );
}

/**
 * BC3 C-AUS4 · los accesos genéricos al consultorio (`ContactButtons`) sobran en el modo `whatsapp`: el bloque de la
 * isla ya trae el WhatsApp con el mensaje armado y el teléfono. Pura, para que el detalle del portal y el del invitado
 * decidan igual.
 */
export function showClinicContact(self: { needsClinicContact: boolean; cancel: { mode: string | null } }): boolean {
  return self.needsClinicContact && self.cancel.mode !== "whatsapp";
}

export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <div className={s.card}>
      <div className={s.empty}>
        <span className={s.emptyIco} aria-hidden="true">
          <IconCalendar />
        </span>
        <h2>{title}</h2>
        {text ? <p>{text}</p> : null}
        {action}
      </div>
    </div>
  );
}

/**
 * «Agregar al calendario» del detalle (C-CAL, R9/R11): Google Calendar (link de plantilla) y el `.ics` con el token de
 * SOLO lectura para Apple / Outlook / Android, el de la plataforma detectada primero (`preferredCalendar` con el
 * user agent del request: lo decide el server, sin JS). Mismo copy y orden que `ResultCalendar` del turnero (UI-TRN-BR);
 * no se reusa el componente porque es una isla de cliente que trae `components/ui/button` y el CSS del resultado: con
 * él el detalle medía 129,8 kB gz (> 125, `perf:bundle`). Título sin PHI («Turno en <Consultorio>», lo arma MGA).
 */
export function BookingCalendar({ googleUrl, icsUrl, userAgent }: { googleUrl: string; icsUrl: string; userAgent: string | null }) {
  const google = (
    <a key="google" className={`${s.btn} ${s.block}`} data-variant="outline" href={googleUrl} target="_blank" rel="noopener noreferrer" data-cal="google">
      <IconCalendar />
      {/* claim-ok: lib/calendar-links.ts:178 (link de plantilla de Google Calendar, C-CAL) */}
      Google Calendar
      <IconExternal />
      <span className="k-sr-only"> (se abre en otra pestaña)</span>
    </a>
  );
  const ics = (
    // `data-nav-ignore`: la route `/booking/<id>/ics` responde `attachment` (la URL no cambia, la barra quedaría 20 s).
    <a key="apple" className={`${s.btn} ${s.block}`} data-variant="outline" href={icsUrl} data-cal="apple" data-nav-ignore="">
      <IconCalendarPlus />
      <span style={{ display: "grid", textAlign: "left", lineHeight: 1.2 }}>
        Apple, Outlook y otros
        <span className={s.tiny}>Descarga un archivo .ics</span>
      </span>
    </a>
  );
  return (
    <section id="calendario" className={s.stack} aria-labelledby="calendario-h">
      <h2 className={s.cardH} id="calendario-h">
        {SELF_SERVICE_COPY.actions.calendar}
      </h2>
      <div className={s.actions}>{preferredCalendar(userAgent) === "apple" ? [ics, google] : [google, ics]}</div>
    </section>
  );
}
