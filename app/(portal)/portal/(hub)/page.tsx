/**
 * [PP-UI-HUB] `/portal`: sin sesión, el ingreso (`PortalSignIn`, UI-AUTH); con sesión, el Inicio del hub (plan §33
 * §5.1; prototipo `design_source/pp0/hub.html` «Inicio»).
 *
 * Inicio:
 *   - «Hola, <nombre>» + la fecha de hoy (AR);
 *   - próximos turnos de TODOS los consultorios (`loadPortalHubContext`: el próximo de cada uno, ordenados por fecha;
 *     el detalle y el resto de los turnos están en la pestaña Turnos de cada consultorio);
 *   - «Sacar turno» (link directo con un consultorio que da turnos; hoja «¿En qué consultorio?» con dos o más);
 *   - los pedidos de vínculo PENDING (R1): «Le pedimos a <Consultorio> que te vincule»;
 *   - la tarjeta «Instalá la app» (D-PP-16: la del consultorio si hay uno solo, la del hub con 0 o 2+; la guía de MB2
 *     baja con `import()` al tocar);
 *   - en escritorio, la columna «Tus consultorios».
 * Cuenta rechazada (C-PP1, H-ID-4): el motivo y salir. Sin consultorios: el vacío con «Buscar» (ES4-D2).
 *
 * `force-dynamic` y sin `unstable_cache`: todo es de la sesión (PHI). Las lecturas las comparte el layout por `cache()`.
 */
import { PortalSignIn } from "@/components/portal/auth/portal-sign-in";
import type { PortalSearchParams } from "@/components/portal/auth/auth-paths";
import { loadHubContext, loadHubPendingLinks, loadHubViewer } from "@/components/portal/hub/hub-context";
import { HubBookAction, HubBookingCard, HubClinicList } from "@/components/portal/hub/hub-cards";
import { hubGreetingDate } from "@/components/portal/hub/hub-format";
import { HubInstallButton } from "@/components/portal/hub/install-button";
import { HubDenied, HubEmptyBookings, HubNoClinics, HubPendingLinks } from "@/components/portal/hub/hub-states";
import { IconDownload } from "@/components/portal/hub/icons";
import s from "@/components/portal/hub/hub.module.css";
import { BRAND_NAME } from "@/lib/brand";
import type { PortalSearchOutcome } from "@/lib/portal-copy";

export const dynamic = "force-dynamic";

/** `?buscar=`: resultado de «Buscar mis consultorios» (solo los tres códigos conocidos; nunca texto libre). */
function searchOutcome(raw: string | string[] | undefined): PortalSearchOutcome | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "ok" || v === "nada" || v === "limite" ? v : null;
}

export default async function PortalHubHome({ searchParams }: { searchParams?: PortalSearchParams }) {
  const hub = await loadHubContext();
  if (hub.status === "signed-out") return <PortalSignIn searchParams={searchParams} />;
  if (hub.status === "denied") return <HubDenied reason={hub.reason} />;

  const viewer = await loadHubViewer();
  const pending = viewer ? await loadHubPendingLinks(viewer.id, hub.clinics.map((c) => c.slug)) : [];
  const now = new Date();
  // PP-ZF1 (ZB-8): el saludo usa el nombre (`firstName`); el avatar y el riel, nombre + apellido (`fullName`).
  const firstName = viewer?.firstName ?? "";
  const upcoming = hub.clinics
    .flatMap((c) => (c.nextBooking ? [{ clinic: c, booking: c.nextBooking }] : []))
    .sort((a, b) => a.booking.scheduledForIso.localeCompare(b.booking.scheduledForIso));
  // D-PP-16: con un solo consultorio la app que se instala es la suya (y se llama como él).
  const install = hub.install;
  const installName =
    install.scope === "clinic" ? (hub.clinics.find((c) => c.slug === install.slug)?.name ?? BRAND_NAME) : BRAND_NAME;

  return (
    <div className={s.page}>
      <div>
        <h1 className={s.title}>{firstName ? `Hola, ${firstName}` : "Hola"}</h1>
        <p className={s.greetDate}>{hubGreetingDate(now)}</p>
      </div>

      <HubPendingLinks items={pending} />

      {hub.clinics.length === 0 ? (
        <HubNoClinics email={viewer?.email ?? null} outcome={searchOutcome(searchParams?.buscar)} />
      ) : (
        <div className={s.grid}>
          <section className={s.col} aria-labelledby="hub-upcoming">
            <div className={s.secH}>
              <h2 id="hub-upcoming">Próximos turnos</h2>
              {upcoming.length > 0 ? <HubBookAction clinics={hub.clinics} variant="link" /> : null}
            </div>
            {upcoming.length === 0 ? (
              <HubEmptyBookings action={<HubBookAction clinics={hub.clinics} variant="button" />} />
            ) : (
              upcoming.map(({ clinic, booking }) => (
                <HubBookingCard key={booking.id} clinic={clinic} booking={booking} now={now} />
              ))
            )}
          </section>

          <div className={s.col}>
            <div className={`${s.card} ${s.install}`} data-hub-install={install.scope}>
              <span className={s.appIco} aria-hidden="true">
                <IconDownload />
              </span>
              <span className={s.installMain}>
                <span className={s.installTitle}>Instalá la app</span>
                <span className={s.installSub}>Abrí tus turnos con un toque y recibí avisos, como cualquier app.</span>
              </span>
              <HubInstallButton appName={installName} className={`${s.btn} ${s.btnSm} ${s.btnSecondary}`} />
            </div>
            <section className={`${s.col} ${s.dOnly}`} aria-labelledby="hub-clinics">
              <div className={s.secH}>
                <h2 id="hub-clinics">Tus consultorios</h2>
              </div>
              <HubClinicList clinics={hub.clinics} now={now} />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
