/**
 * [PP-UI-CLI] Inicio del consultorio en el portal (prototipo `design_source/pp0/consultorio.html#inicio`, §5.1).
 *
 * - **Próximo turno** con sus acciones: «Ver turno» y, si el server lo permite AHORA (`selfService.reschedule`, R4),
 *   «Cambiar día y horario»; si no, «Cómo llegar». El veredicto sale del MISMO detalle que la pantalla del turno
 *   (`getPortalBookingDetail`): Inicio no reconstruye reglas, así no ofrece algo que el detalle después niega.
 * - **Accesos**: «Sacar turno» (solo con el turnero del consultorio abierto, `nav.canBook`), «Mis turnos», la tercera
 *   pestaña con su rótulo («Tratamiento» o «Documentos») y «Pagos».
 * - **Después**: los dos turnos siguientes.
 * - **Plazos**: la nota «Podés cambiar tu turno hasta… y cancelarlo hasta…» con los plazos del consultorio (R10: con los
 *   dos apagados no se promete nada).
 *
 * - **Tu tratamiento** (PP-ZF2-6, ZB-10): tarjeta liviana del plan (título, n de N sesiones) solo con plan visible.
 * - **Te falta pagar** (PP-ZF2-6): la fila con el número de Pagos, solo con deuda.
 * - **Cargo pendiente** ([CZ-$U1], ZB-13): «Tenés un cargo pendiente de $X para pagar.», solo con cargos por ausencia
 *   pendientes (`feeDueCents`, 1 sentencia en `loadClinicHomeExtras`). Fila aparte: no se suma a «Te falta pagar».
 * - **Seña del plan** ([CF6-PSM-U-PORT1], C-PSM13): «Tenés que pagar la seña de tu plan: $X.», solo con la seña pendiente
 *   (`depositDueCents`, +0 sentencias: sale del mismo estado de cuenta). Otra fila aparte, tampoco se suma.
 *
 * UI-CLI había dejado afuera las dos últimas «para no duplicar lecturas» y el desvío del prototipo aprobado (PP0 «Va»)
 * no quedó anotado; el revisor ZB lo marcó y Martin lo pidió. Salen de `loadClinicHomeExtras` (funciones de server de
 * Tratamiento y Pagos, en paralelo con la lista de Próximos).
 *
 * Sentencias: el shell (memo del layout, 0) + la lista de Próximos (identidad 3 + 1) + el detalle del primero (~10) +
 * el plan (solo con plan, ~2) + el estado de cuenta (~3).
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { getPortalBookingDetail, getPortalBookings } from "@/lib/portal-bookings-internal";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { clinicBooking, clinicBookingReschedule, clinicBookingWizard, clinicBookings, clinicPayments } from "@/lib/portal-paths";
import { ChevronRight } from "@/components/portal/ui/icons";
import { EmptyState, Note } from "@/components/portal/clinic/booking-blocks";
import { bookingWhenLabel, untilLabel, windowsNote } from "@/components/portal/clinic/clinic-format";
import { directionsHref } from "@/components/portal/clinic/clinic-contact-links";
import {
  IconCalendar,
  IconCalendarPlus,
  IconFile,
  IconHeart,
  IconMap,
  IconPin,
  IconUser,
  IconWallet,
} from "@/components/portal/clinic/icons";
import { HOME_COPY } from "@/components/portal/clinic/clinic-copy";
import { loadClinicHomeExtras } from "@/components/portal/clinic/home-data";
import { HomeDepositRow, HomeDueRow, HomeFeeRow, HomePlanCard } from "@/components/portal/clinic/home-cards";
import s from "@/components/portal/clinic/clinic.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Inicio" };

export default async function ClinicHomePage({
  params,
  searchParams,
}: {
  params: { slug: string };
  searchParams?: { [k: string]: string | string[] | undefined };
}) {
  const shell = await loadPortalClinicShell(params.slug);
  if (!shell) notFound();
  const { ctx, nav, patient } = shell;
  const slug = ctx.slug;
  const [list, extras] = await Promise.all([
    getPortalBookings(slug, "proximos"),
    loadClinicHomeExtras(slug, { plan: nav.treatment.plan }),
  ]);
  const upcoming = list ?? [];
  const first = upcoming[0] ?? null;
  const detail = first ? await getPortalBookingDetail(slug, first.bookingId) : null;
  const next = detail?.booking ?? null;
  const now = new Date();
  const until = first ? untilLabel(first.scheduledForIso, now) : null;
  const canReschedule = next?.selfService.reschedule.kind === "allowed";
  const directions = directionsHref(next?.locationAddress);
  const plazos = windowsNote(ctx.windows);
  const TreatmentIcon = nav.treatmentLabel === "Tratamiento" ? IconHeart : IconFile;

  return (
    <div className={s.page}>
      <h1 className={s.title}>{HOME_COPY.greeting(patient.firstName)}</h1>

      {/* ES4-Z (b): vuelta de /portal/vincular (`submitPortalInvite`). */}
      {searchParams?.vinculado === "1" ? <Note tone="ok" role="status">{HOME_COPY.linked(ctx.name)}</Note> : null}

      <div className={s.homeGrid}>
        <div className={s.col}>
          {first ? (
            <section className={s.hero} aria-labelledby="next-h" data-next-booking="">
              <span className={s.heroK} id="next-h">
                {HOME_COPY.next}
                {until ? ` · ${until}` : ""}
              </span>
              <p className={s.heroDate}>{bookingWhenLabel(first.scheduledForIso, now)}</p>
              <ul className={s.heroMeta}>
                <li>
                  <IconHeart />
                  <span>
                    {first.serviceName} · {first.durationMin} min
                  </span>
                </li>
                <li>
                  <IconUser />
                  <span>{first.practitionerName}</span>
                </li>
                {first.locationName || next?.locationAddress ? (
                  <li>
                    <IconPin />
                    <span>{[first.locationName, next?.locationAddress].filter(Boolean).join(" · ")}</span>
                  </li>
                ) : null}
              </ul>
              <div className={s.heroActions}>
                {canReschedule ? (
                  <>
                    <Link className={s.btn} data-variant="onBrand" href={clinicBookingReschedule(slug, first.bookingId)}>
                      {SELF_SERVICE_COPY.actions.reschedule}
                    </Link>
                    <Link className={s.btn} data-variant="onBrandGhost" href={clinicBooking(slug, first.bookingId)}>
                      {HOME_COPY.see}
                    </Link>
                  </>
                ) : (
                  <>
                    <Link className={s.btn} data-variant="onBrand" href={clinicBooking(slug, first.bookingId)}>
                      {HOME_COPY.see}
                    </Link>
                    {directions ? (
                      <a className={s.btn} data-variant="onBrandGhost" href={directions} target="_blank" rel="noopener noreferrer">
                        <IconMap />
                        {HOME_COPY.directions}
                      </a>
                    ) : null}
                  </>
                )}
              </div>
            </section>
          ) : (
            <EmptyState
              title={HOME_COPY.noUpcoming}
              text={nav.canBook ? HOME_COPY.noUpcomingText : undefined}
              action={
                nav.canBook ? (
                  <a className={s.btn} data-variant="primary" href={clinicBookingWizard(slug)}>
                    <IconCalendarPlus />
                    {HOME_COPY.book}
                  </a>
                ) : null
              }
            />
          )}
          {extras.plan ? <HomePlanCard slug={slug} plan={extras.plan} now={now} /> : null}
        </div>

        <div className={s.col}>
          <nav className={s.qa} aria-label="Accesos">
            {nav.canBook ? (
              // Sale del portal al turnero público del consultorio (otro grupo de rutas): <a>, no prefetch de su bundle.
              <a className={s.qaItem} href={clinicBookingWizard(slug)}>
                <span className={s.qaIco} aria-hidden="true">
                  <IconCalendarPlus />
                </span>
                {HOME_COPY.book}
              </a>
            ) : null}
            <Link className={s.qaItem} href={clinicBookings(slug)}>
              <span className={s.qaIco} aria-hidden="true">
                <IconCalendar />
              </span>
              {HOME_COPY.myBookings}
            </Link>
            <Link className={s.qaItem} href={nav.tabs.find((t) => t.key === "tratamiento")!.href}>
              <span className={s.qaIco} aria-hidden="true">
                <TreatmentIcon />
              </span>
              {nav.treatmentLabel}
            </Link>
            <Link className={s.qaItem} href={clinicPayments(slug)}>
              <span className={s.qaIco} aria-hidden="true">
                <IconWallet />
              </span>
              {HOME_COPY.payments}
            </Link>
          </nav>

          {extras.dueCents > 0 ? <HomeDueRow slug={slug} dueCents={extras.dueCents} /> : null}
          {/* `Number.isSafeInteger`: un monto que no es entero positivo no se pinta (nunca «$ NaN» en la home). */}
          {Number.isSafeInteger(extras.feeDueCents) && extras.feeDueCents > 0 ? <HomeFeeRow slug={slug} feeDueCents={extras.feeDueCents} /> : null}
          {/* CF6b (C-PSM13): la seña del plan, en otra fila aparte (no se suma a «Te falta pagar»). */}
          {Number.isSafeInteger(extras.depositDueCents) && extras.depositDueCents > 0 ? (
            <HomeDepositRow slug={slug} depositDueCents={extras.depositDueCents} />
          ) : null}

          {upcoming.length > 1 ? (
            <section className={s.stack} aria-labelledby="after-h">
              <h2 className={s.sectionTitle} id="after-h">
                {HOME_COPY.after}
              </h2>
              <ul className={s.card} style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {upcoming.slice(1, 3).map((b) => (
                  <li key={b.bookingId}>
                    <Link className={s.appt} href={clinicBooking(slug, b.bookingId)}>
                      <span className={s.apptMain}>
                        <span className={s.apptTime} style={{ fontSize: 16 }}>
                          {bookingWhenLabel(b.scheduledForIso, now)}
                        </span>
                        <span className={s.apptSub}>
                          {b.serviceName} · {b.practitionerName}
                        </span>
                      </span>
                      <ChevronRight className={s.chev} />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {plazos ? <Note tone="neutral">{plazos}</Note> : null}
        </div>
      </div>
    </div>
  );
}
