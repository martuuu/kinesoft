/**
 * [PP-UI-PERFIL] `/portal/perfil/domicilios`: «Nuevo domicilio» (prototipo `hub.html#domicilio~nuevo`, D-PP-13).
 * La lista vive en el Perfil (`hubProfile()`); esta ruta es el alta. Con 5 vivos, la nota «Quitá uno» y sin guardar
 * (`ADDRESSES_MAX_NOTE`, D-PP-20). El primero de la cuenta es principal sí o sí (`planAddressMutation`).
 */
import { BackLink, loadAccountPage } from "@/components/portal/profile/account-page";
import { AddressForm } from "@/components/portal/profile/address-form";
import { PROFILE_COPY as C } from "@/components/portal/profile/profile-copy";
import s from "@/components/portal/profile/profile.module.css";
import { AR_PROVINCES } from "@/lib/ar-provinces";
import { ADDRESSES_MAX_NOTE, PRIMARY_ADDRESS_HINT, PROPAGATION_FOOT } from "@/lib/patient-user-profile-types";
import { hubAddresses, hubProfile } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Nuevo domicilio" };

export default async function PortalNewAddress() {
  const load = await loadAccountPage(hubAddresses());
  if (load.kind === "denied") return load.node;
  const { account } = load;
  const first = account.addresses.length === 0;
  return (
    <div className={s.page}>
      <BackLink href={hubProfile()} label={C.back} />
      <h1 className={s.title}>{C.newAddress}</h1>
      <AddressForm
        id={null}
        initial={{ line: "", unit: "", city: "", provinceCode: "", postalCode: "", label: "", notes: "" }}
        lockedPrimary={first}
        initialPrimary={first}
        updatedAt={null}
        atMax={!account.canAddAddress}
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
