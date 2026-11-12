/**
 * [PP-UI-CLI] Turnos del consultorio: Próximos / Historial (prototipo `consultorio.html#turnos`, §5.1).
 *
 * Cada vista es su URL (`clinicBookings(slug, view)`: «Próximos» sin query, «Historial» con `?ver=historial`), no un
 * tab de cliente: se comparte, vuelve con «atrás» y no suma JS. Los datos salen de `getPortalBookings` (MGA, allow-list
 * `PORTAL_BOOKING_LIST_KEYS`): Próximos = PENDING/CONFIRMED desde hace 4 h, el más cercano primero; Historial = el resto
 * de 12 meses, el más nuevo primero. Agrupados por mes AR. Cada fila lleva al detalle.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { getPortalBookings } from "@/lib/portal-bookings-internal";
import { clinicBookingWizard, clinicBookings, type ClinicBookingsView } from "@/lib/portal-paths";
import { BookingCard, EmptyState } from "@/components/portal/clinic/booking-blocks";
import { groupByMonth } from "@/components/portal/clinic/clinic-format";
import { BOOKINGS_COPY } from "@/components/portal/clinic/clinic-copy";
import { IconCalendarPlus, IconPlus } from "@/components/portal/clinic/icons";
import s from "@/components/portal/clinic/clinic.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Turnos" };

export default async function ClinicBookingsPage({
  params,
  searchParams,
}: {
  params: { slug: string };
  searchParams?: { [k: string]: string | string[] | undefined };
}) {
  const shell = await loadPortalClinicShell(params.slug);
  if (!shell) notFound();
  const slug = shell.ctx.slug;
  const view: ClinicBookingsView = searchParams?.ver === "historial" ? "historial" : "proximos";
  const rows = await getPortalBookings(slug, view);
  if (!rows) notFound();
  const now = new Date();
  const canBook = shell.nav.canBook;
  const bookLink = (cls: string, size?: "sm") => (
    // Sale al turnero público del consultorio (otro grupo de rutas): <a> plano.
    <a className={size ? `${cls} ${s.btnSm}` : cls} data-variant="primary" href={clinicBookingWizard(slug)}>
      {size ? <IconPlus /> : <IconCalendarPlus />}
      {BOOKINGS_COPY.book}
    </a>
  );

  return (
    <div className={`${s.page} ${s.wide}`}>
      <div className={s.titleRow}>
        <h1 className={s.title}>{BOOKINGS_COPY.title}</h1>
        {canBook ? bookLink(s.btn, "sm") : null}
      </div>

      <nav className={s.seg} aria-label={BOOKINGS_COPY.title}>
        <Link
          className={s.segItem}
          href={clinicBookings(slug, "proximos")}
          aria-current={view === "proximos" ? "page" : undefined}
          replace
        >
          {BOOKINGS_COPY.upcoming}
        </Link>
        <Link
          className={s.segItem}
          href={clinicBookings(slug, "historial")}
          aria-current={view === "historial" ? "page" : undefined}
          replace
        >
          {BOOKINGS_COPY.history}
        </Link>
      </nav>

      {rows.length === 0 ? (
        view === "proximos" ? (
          <EmptyState
            title={BOOKINGS_COPY.noUpcoming}
            text={canBook ? BOOKINGS_COPY.noUpcomingText : undefined}
            action={canBook ? bookLink(s.btn) : null}
          />
        ) : (
          <EmptyState title={BOOKINGS_COPY.noHistory} text={BOOKINGS_COPY.noHistoryText} />
        )
      ) : (
        <div className={s.stack} data-bookings-view={view}>
          {groupByMonth(rows, now).map((g) => (
            <section key={g.label} className={s.stack} aria-label={g.label}>
              <h2 className={s.month}>{g.label}</h2>
              {g.rows.map((b) => (
                <BookingCard key={b.bookingId} slug={slug} b={b} now={now} />
              ))}
            </section>
          ))}
          {view === "historial" ? <p className={s.listFoot}>{BOOKINGS_COPY.historyFoot}</p> : null}
        </div>
      )}
    </div>
  );
}
