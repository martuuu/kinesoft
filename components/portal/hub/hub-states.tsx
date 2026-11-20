/**
 * [PP-UI-HUB] Estados del hub (prototipo `design_source/pp0/hub.html`): carga, sin turnos, sin consultorios, pedido de
 * vínculo pendiente y cuenta rechazada. Server components sin JS (salvo el form de «Buscar», que es un POST con su
 * botón isla `PortalFormSubmit`, GA LOAD-PUB).
 */
import type { ReactNode } from "react";
import type { PortalDenyReason } from "@/lib/portal-identity-internal";
import { PORTAL_SEARCH, type PortalSearchOutcome } from "@/lib/portal-copy";
import { portalLinkRequestedMessage } from "@/lib/portal-link-internal";
import { searchMyPortalPatients } from "@/lib/portal";
import { hubHome } from "@/lib/portal-paths";
import { PortalSkeleton } from "@/components/portal/ui/skeleton";
import { PortalFormSubmit } from "@/components/portal/ui/form-submit";
import type { HubPendingLink } from "./hub-context";
import { IconAlert, IconBuilding, IconCalendar, IconClock, IconLogout } from "./icons";
import s from "./hub.module.css";

/** Carga: título + tres tarjetas de turno en skeleton (prototipo «Cargando (skeleton)»). */
export function HubLoadingState() {
  return (
    <div className={s.page} role="status" aria-live="polite" aria-busy="true">
      <span className="k-sr-only">Cargando tus turnos…</span>
      <div aria-hidden="true" style={{ display: "grid", gap: 8, paddingTop: 8 }}>
        <PortalSkeleton width="55%" height={30} />
        <PortalSkeleton width="38%" height={14} />
      </div>
      <div className={s.col} aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className={`${s.card} ${s.skAppt}`}>
            <PortalSkeleton shape="block" width={54} height={72} />
            <span className={s.skLines}>
              <PortalSkeleton width={`${55 - i * 5}%`} height={14} />
              <PortalSkeleton width={`${80 - i * 5}%`} height={18} />
              <PortalSkeleton width={`${65 - i * 5}%`} height={14} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Sin turnos próximos (prototipo «Sin turnos próximos»). El CTA lo pasa la page (hoja o link según consultorios). */
export function HubEmptyBookings({ action }: { action?: ReactNode }) {
  return (
    <div className={s.card}>
      <div className={s.empty}>
        <div className={s.emptyIco}>
          <IconCalendar />
        </div>
        <h2>No tenés turnos próximos</h2>
        <p>Cuando saques un turno en alguno de tus consultorios, lo vas a ver acá.</p>
        {action}
      </div>
    </div>
  );
}

/**
 * «Buscar mis consultorios» (ES4-D2): POST que corre el auto-vínculo por email sin salir y volver a entrar. El
 * resultado vuelve en `?buscar=` (solo los tres códigos de `PORTAL_SEARCH`, nunca texto libre).
 */
export function HubSearchClinics({ outcome }: { outcome: PortalSearchOutcome | null }) {
  return (
    <form action={searchMyPortalPatients} style={{ display: "grid", gap: 6, justifyItems: "center" }}>
      {outcome ? (
        <p role="status" style={{ margin: 0, fontSize: 14, color: outcome === "ok" ? "var(--success-fg)" : "var(--navy-500)" }}>
          {PORTAL_SEARCH[outcome]}
        </p>
      ) : null}
      {/* GA LOAD-PUB: «Buscando…» con la A4 mientras corre el auto-vínculo (antes, sin señal). */}
      <PortalFormSubmit className={s.secAction} busyText="Buscando…">
        {PORTAL_SEARCH.cta}
      </PortalFormSubmit>
    </form>
  );
}

/** La cuenta no tiene consultorios vinculados todavía. */
export function HubNoClinics({ email, outcome }: { email: string | null; outcome: PortalSearchOutcome | null }) {
  return (
    <div className={s.card}>
      <div className={s.empty}>
        <div className={s.emptyIco}>
          <IconBuilding />
        </div>
        <h2>Todavía no tenés consultorios</h2>
        <p>
          Pedile a tu consultorio que te invite al portal
          {email ? (
            <>
              {" "}
              con tu email <strong>{email}</strong>
            </>
          ) : null}
          . Cuando lo haga, vas a ver acá tus turnos.
        </p>
        <HubSearchClinics outcome={outcome} />
      </div>
    </div>
  );
}

/** R1 (OTP#2): «Le pedimos a <Consultorio> que te vincule» mientras el pedido siga PENDING. */
export function HubPendingLinks({ items }: { items: readonly HubPendingLink[] }) {
  if (items.length === 0) return null;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {items.map((p) => (
        <p key={p.slug} className={s.note} role="status" style={{ margin: 0 }}>
          <IconClock />
          <span>
            {portalLinkRequestedMessage(p.name)} Cuando te vincule, lo vas a ver en tus consultorios.
          </span>
        </p>
      ))}
    </div>
  );
}

/**
 * C-PP1 / H-ID-4: la cuenta con sesión no puede usar el portal. «Esta cuenta es del equipo» SOLO con `staff`; superadmin
 * y deshabilitada ven «Esta cuenta no puede usar el portal de pacientes». En los dos casos, salir (si no, el ingreso no le
 * emite código y quedaría en un loop sin salida).
 */
export function HubDenied({ reason }: { reason: PortalDenyReason }) {
  const staff = reason === "staff";
  return (
    <div className={s.center}>
      <div className={s.empty}>
        <div className={`${s.emptyIco} ${s.emptyIcoDanger}`}>
          <IconAlert />
        </div>
        <h1 style={{ margin: "6px 0 0", fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em" }}>
          {staff ? "Esta cuenta es del equipo" : "Esta cuenta no puede usar el portal de pacientes"}
        </h1>
        <p>
          {staff
            ? "Entraste con una cuenta del equipo de un consultorio. El portal es para pacientes: entrá con tu email personal."
            : "Cerrá sesión y entrá con el email con el que te atendés en tu consultorio."}
        </p>
        <form action={`/api/auth/sign-out?next=${encodeURIComponent(hubHome())}`} method="post">
          <button type="submit" className={`${s.btn} ${s.btnOutline}`}>
            <IconLogout />
            Cerrar sesión
          </button>
        </form>
      </div>
    </div>
  );
}
