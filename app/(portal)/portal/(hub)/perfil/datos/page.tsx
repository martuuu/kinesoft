/**
 * [PP-UI-PERFIL] `/portal/perfil/datos`: «Datos personales» de la cuenta (prototipo `hub.html#perfil-datos`, D-PP-12).
 * El form (isla) guarda con `updateMyProfile` y, por consultorio elegido, manda el pedido de cambio del celular y la
 * fecha de nacimiento (y el pasaporte, HF-PASS) (`PROPAGATION_FOOT`: nombre y DNI nunca). Los switches salen de `MyAccountDTO.clinics` (fichas
 * vinculadas de consultorios no suspendidos: los únicos que pueden recibir el pedido).
 */
import { BackLink, loadAccountPage } from "@/components/portal/profile/account-page";
import { DetailsForm } from "@/components/portal/profile/details-form";
import { PROFILE_COPY as C } from "@/components/portal/profile/profile-copy";
import s from "@/components/portal/profile/profile.module.css";
import { PROPAGATION_FOOT } from "@/lib/patient-user-profile-types";
import { toARDateKey } from "@/lib/datetime-ar";
import { hubProfile, hubProfileDetails } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Datos personales" };

export default async function PortalProfileDetails() {
  const load = await loadAccountPage(hubProfileDetails());
  if (load.kind === "denied") return load.node;
  const p = load.account.profile;
  return (
    <div className={s.page}>
      <BackLink href={hubProfile()} label={C.back} />
      <h1 className={s.title}>{C.personal}</h1>
      <DetailsForm
        initial={{
          firstName: p.firstName ?? "",
          lastName: p.lastName ?? "",
          documentId: p.documentId ?? "",
          passport: p.passport ?? "",
          dateOfBirth: p.dateOfBirth ?? "",
          phone: p.phone ?? "",
        }}
        updatedAt={p.updatedAt}
        clinics={load.account.clinics}
        propagationFoot={PROPAGATION_FOOT}
        maxDate={toARDateKey(new Date())}
      />
    </div>
  );
}
