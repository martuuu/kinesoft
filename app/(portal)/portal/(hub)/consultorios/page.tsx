/**
 * [PP-UI-HUB] `/portal/consultorios` (plan §33 §5.1; prototipo `design_source/pp0/hub.html` «Consultorios»): los
 * consultorios de la cuenta con su logo, nombre y próximo turno, «Entrar» y «Sacar turno» (solo si el consultorio da
 * turnos online: módulo `turneroPublico` ∧ turnero abierto, `canBook`).
 *
 * Sin sesión o rechazada: el layout ya pinta el marco sin barra; acá se manda al ingreso (no hay nada que mostrar).
 */
import { redirect } from "next/navigation";
import { loadHubContext, loadHubViewer } from "@/components/portal/hub/hub-context";
import { HubClinicCard } from "@/components/portal/hub/hub-cards";
import { HubDenied, HubNoClinics, HubSearchClinics } from "@/components/portal/hub/hub-states";
import s from "@/components/portal/hub/hub.module.css";
import { portalSignInHref } from "@/components/portal/auth/auth-paths";
import { hubClinics } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";

export default async function PortalHubClinics() {
  const hub = await loadHubContext();
  // W4R-7 (fixer W4): con `?next=` vuelve acá después de ingresar (no al Inicio del hub).
  if (hub.status === "signed-out") redirect(portalSignInHref(hubClinics()));
  if (hub.status === "denied") return <HubDenied reason={hub.reason} />;
  const viewer = await loadHubViewer();
  const now = new Date();

  return (
    <div className={s.page}>
      <div>
        <h1 className={s.title}>Consultorios</h1>
        <p className={s.lead}>Donde te atendés. Entrá a cada uno para ver tus turnos, tu tratamiento y tus pagos.</p>
      </div>
      {hub.clinics.length === 0 ? (
        <HubNoClinics email={viewer?.email ?? null} outcome={null} />
      ) : (
        <>
          <div className={s.grid2}>
            {hub.clinics.map((c) => (
              <HubClinicCard key={c.slug} clinic={c} nextIso={c.nextBooking?.scheduledForIso ?? null} now={now} />
            ))}
          </div>
          <p className={s.listFoot}>
            ¿No ves un consultorio? Pedile que te invite al portal: lo hace desde tu perfil de paciente
            {viewer?.email ? (
              <>
                , con tu email <strong>{viewer.email}</strong>
              </>
            ) : null}
            .
          </p>
          <HubSearchClinics outcome={null} />
        </>
      )}
    </div>
  );
}
