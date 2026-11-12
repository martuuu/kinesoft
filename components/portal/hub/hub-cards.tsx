/**
 * [PP-UI-HUB] Tarjetas del hub (prototipo `design_source/pp0/hub.html`): turno próximo (Inicio), consultorio
 * (Consultorios), fila de consultorio (columna de escritorio y hoja «¿En qué consultorio?») y «Sacar turno».
 * Server components: el HTML llega armado y sin JS (salvo la hoja, que es la isla de `PortalSheetButton`, ≤ 2 kB).
 *
 * Solo campos del DTO de `loadPortalHubContext` (allow-list `PORTAL_HUB_*_KEYS`: sin notas, montos ni PHI clínica).
 * Cada tarjeta lleva `data-palette` del consultorio: el turno de Palermo se ve con el color de Palermo dentro del hub.
 */
import Link from "next/link";
import type { PortalHubBooking, PortalHubClinic } from "@/lib/portal-identity-internal";
import { clinicBooking, clinicBookingWizard, clinicHome } from "@/lib/portal-paths";
import { PortalSheetButton } from "@/components/portal/ui/sheet-button";
import { pressClass } from "@/components/portal/ui/page-enter";
import { HubClinicLogo } from "./clinic-logo";
import { arTime, hubDateTile, hubNextLine, hubWhen } from "./hub-format";
import { IconCheck, IconChevronRight, IconClock, IconPlus } from "./icons";
import s from "./hub.module.css";

type Clinic = Pick<PortalHubClinic, "slug" | "name" | "palette" | "logoUrl" | "canBook">;

/** Un turno próximo (prototipo `.card.appt`): baldosa de fecha, consultorio, hora · servicio, profesional. */
export function HubBookingCard({ clinic, booking, now }: { clinic: Clinic; booking: PortalHubBooking; now: Date }) {
  const when = new Date(booking.scheduledForIso);
  const tile = hubDateTile(when, now);
  return (
    <Link
      href={clinicBooking(clinic.slug, booking.id)}
      className={`${s.card} ${s.appt} ${pressClass}`}
      data-palette={clinic.palette}
      data-hub-booking=""
    >
      <span className={s.dtile} aria-hidden="true">
        <span className={s.dtileTop}>{tile.top}</span>
        <span className={s.dtileDay}>{tile.day}</span>
        <span className={s.dtileWd}>{tile.weekday}</span>
      </span>
      <span className={s.apptMain}>
        <span className={s.cchip}>
          <HubClinicLogo name={clinic.name} logoUrl={clinic.logoUrl} palette={clinic.palette} size={22} />
          <span className={s.cchipName}>{clinic.name}</span>
        </span>
        <span className={s.apptTime}>
          {/* La baldosa es decorativa: el lector de pantalla oye la fecha completa acá. */}
          <span className="k-sr-only">{hubWhen(when, now)}. </span>
          <span aria-hidden="true">{arTime(when)}</span> · {booking.serviceName}
        </span>
        <span className={s.apptSub}>{booking.practitionerName}</span>
        <span className={s.tags}>
          {booking.status === "CONFIRMED" ? (
            <span className={`${s.tag} ${s.tagOk}`}>
              <IconCheck />
              Confirmado
            </span>
          ) : (
            <span className={`${s.tag} ${s.tagInfo}`}>A confirmar</span>
          )}
        </span>
      </span>
      <IconChevronRight className={s.chev} />
    </Link>
  );
}

/** Tarjeta de Consultorios: logo, nombre, próximo turno, «Entrar» y «Sacar turno» (solo con `canBook`). */
export function HubClinicCard({ clinic, nextIso, now }: { clinic: Clinic; nextIso: string | null; now: Date }) {
  return (
    <article className={`${s.card} ${s.clinicCard}`} data-palette={clinic.palette} data-hub-clinic={clinic.slug}>
      <Link href={clinicHome(clinic.slug)} className={`${s.clinicTop} ${pressClass}`}>
        <HubClinicLogo name={clinic.name} logoUrl={clinic.logoUrl} palette={clinic.palette} size={52} />
        <span className={s.rowMain}>
          <h3>{clinic.name}</h3>
        </span>
        <IconChevronRight className={s.chev} />
      </Link>
      <div className={s.clinicNext}>
        <IconClock />
        {hubNextLine(nextIso, now)}
      </div>
      <div className={clinic.canBook ? s.actions2 : undefined}>
        <Link href={clinicHome(clinic.slug)} className={`${s.btn} ${s.btnSm} ${s.btnPrimary} ${clinic.canBook ? "" : s.btnBlock}`}>
          Entrar
        </Link>
        {clinic.canBook ? (
          <a href={clinicBookingWizard(clinic.slug)} className={`${s.btn} ${s.btnSm} ${s.btnOutline}`}>
            Sacar turno
          </a>
        ) : null}
      </div>
    </article>
  );
}

/** Fila de un consultorio (lista de escritorio «Tus consultorios» y hoja de «Sacar turno»). */
function ClinicRow({ clinic, href, sub, external }: { clinic: Clinic; href: string; sub: string; external?: boolean }) {
  const inner = (
    <>
      <HubClinicLogo name={clinic.name} logoUrl={clinic.logoUrl} palette={clinic.palette} size={36} />
      <span className={s.rowMain}>
        <span className={s.rowTitle}>{clinic.name}</span>
        <span className={s.rowSub}>{sub}</span>
      </span>
      <IconChevronRight className={s.chev} />
    </>
  );
  // El turnero es otro grupo de rutas (otro layout y presupuesto): `<a>` y no `Link`, sin prefetch del RSC.
  return external ? (
    <a href={href} className={s.row}>
      {inner}
    </a>
  ) : (
    <Link href={href} className={s.row}>
      {inner}
    </Link>
  );
}

export function HubClinicList({ clinics, now }: { clinics: readonly (Clinic & { nextBooking: PortalHubBooking | null })[]; now: Date }) {
  return (
    <ul className={`${s.card} ${s.list}`}>
      {clinics.map((c) => (
        <li key={c.slug}>
          <ClinicRow clinic={c} href={clinicHome(c.slug)} sub={hubNextLine(c.nextBooking?.scheduledForIso ?? null, now)} />
        </li>
      ))}
    </ul>
  );
}

/**
 * «Sacar turno» del Inicio. Con un solo consultorio que da turnos, link directo a su turnero; con dos o más, la hoja
 * «¿En qué consultorio?» (prototipo `#sh-sacar`); sin ninguno, nada (no se ofrece lo que el turnero rechazaría).
 * `variant`: «link» = la acción del encabezado de la sección; «button» = el botón grande del estado vacío.
 */
export function HubBookAction({ clinics, variant }: { clinics: readonly Clinic[]; variant: "link" | "button" }) {
  const bookable = clinics.filter((c) => c.canBook);
  if (bookable.length === 0) return null;
  const cls = variant === "link" ? s.secAction : `${s.btn} ${s.btnPrimary}`;
  const label =
    variant === "link" ? (
      "Sacar turno"
    ) : (
      <>
        <IconPlus />
        Sacar turno
      </>
    );
  if (bookable.length === 1) {
    return (
      <a href={clinicBookingWizard(bookable[0].slug)} className={cls}>
        {label}
      </a>
    );
  }
  return (
    <PortalSheetButton label={label} buttonClassName={cls} title="¿En qué consultorio?">
      <ul className={`${s.list}`} style={{ marginTop: 8, border: "1px solid var(--line)", borderRadius: "var(--r-lg)" }}>
        {bookable.map((c) => (
          <li key={c.slug} data-palette={c.palette}>
            <ClinicRow clinic={c} href={clinicBookingWizard(c.slug)} sub="Elegí día y horario" external />
          </li>
        ))}
      </ul>
    </PortalSheetButton>
  );
}
