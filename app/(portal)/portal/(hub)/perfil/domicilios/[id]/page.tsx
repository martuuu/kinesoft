// load-ok: notFound() del domicilio ajeno o inexistente; en el portal un notFound en el stream responde 200 (AUDIT:3601 fila 153) y no hay test de status. Hereda el esqueleto del hub.
/**
 * [PP-UI-PERFIL] `/portal/perfil/domicilios/<id>`: editar o quitar un domicilio de la cuenta (prototipo
 * `hub.html#domicilio`, D-PP-13/20). El id sale de los domicilios VIVOS de la cuenta de la sesión (`getMyAccount`): uno
 * ajeno, archivado o inventado es el mismo 404 (no se revela si existe). Con el principal, el switch queda fijo (no se
 * desmarca: se elige otro). «Quitar» archiva.
 */
import { notFound } from "next/navigation";
import { BackLink, loadAccountPage } from "@/components/portal/profile/account-page";
import { AddressForm } from "@/components/portal/profile/address-form";
import { PROFILE_COPY as C } from "@/components/portal/profile/profile-copy";
import s from "@/components/portal/profile/profile.module.css";
import { AR_PROVINCES } from "@/lib/ar-provinces";
import { ADDRESSES_MAX_NOTE, PRIMARY_ADDRESS_HINT, PROPAGATION_FOOT } from "@/lib/patient-user-profile-types";
import { hubAddress, hubProfile } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Domicilio" };

export default async function PortalEditAddress({ params }: { params: { id: string } }) {
  const load = await loadAccountPage(hubAddress(params.id));
  if (load.kind === "denied") return load.node;
  const { account } = load;
  const a = account.addresses.find((x) => x.id === params.id);
  if (!a) notFound();
  return (
    <div className={s.page}>
      <BackLink href={hubProfile()} label={C.back} />
      <h1 className={s.title}>{C.address}</h1>
      <AddressForm
        id={a.id}
        initial={{
          line: a.line,
          unit: a.unit ?? "",
          city: a.city,
          provinceCode: a.provinceCode,
          postalCode: a.postalCode ?? "",
          label: a.label ?? "",
          notes: a.notes ?? "",
        }}
        lockedPrimary={a.isPrimary}
        initialPrimary={a.isPrimary}
        updatedAt={a.updatedAt}
        atMax={false}
        maxNote={ADDRESSES_MAX_NOTE}
        primaryHint={PRIMARY_ADDRESS_HINT}
        provinces={AR_PROVINCES}
        clinics={account.clinics}
        propagationFoot={PROPAGATION_FOOT}
        doneHref={hubProfile()}
      />
    </div>
  );
}
