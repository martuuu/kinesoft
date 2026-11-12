/**
 * [PP-UI-PERFIL] `/portal/perfil/facturacion`: «Datos de facturación» (prototipo `hub.html#facturacion`, D-PP-14, R6).
 * La leyenda es la del gate («Los usa el consultorio si te hace una factura») + la de privacidad del prototipo. El
 * número llega con separadores para leerlo; el server lo normaliza (`BillingDataInput`).
 */
import { BackLink, loadAccountPage } from "@/components/portal/profile/account-page";
import { BillingForm } from "@/components/portal/profile/billing-form";
import { PROFILE_COPY as C } from "@/components/portal/profile/profile-copy";
import s from "@/components/portal/profile/profile.module.css";
import {
  BILLING_DATA_LEGEND,
  BILLING_DATA_PRIVACY,
  BILLING_TAX_CONDITIONS,
  BILLING_TAX_CONDITION_LABELS,
  BILLING_TAX_ID_KINDS,
  BILLING_TAX_ID_KIND_LABELS,
  formatBillingTaxId,
} from "@/lib/patient-user-profile-types";
import { hubBilling, hubProfile } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Datos de facturación" };

export default async function PortalBilling() {
  const load = await loadAccountPage(hubBilling());
  if (load.kind === "denied") return load.node;
  const b = load.account.billing;
  return (
    <div className={s.page}>
      <BackLink href={hubProfile()} label={C.back} />
      <div>
        <h1 className={s.title}>{C.billing}</h1>
        <p className={s.lead} data-billing-legend="">
          {BILLING_DATA_LEGEND} {BILLING_DATA_PRIVACY}
        </p>
      </div>
      <BillingForm
        initial={{
          billingName: b.billingName ?? "",
          billingTaxIdKind: b.billingTaxIdKind ?? "CUIT",
          billingTaxId: formatBillingTaxId(b.billingTaxId),
          billingTaxCondition: b.billingTaxCondition ?? "",
        }}
        kinds={BILLING_TAX_ID_KINDS.map((k) => ({ value: k, label: BILLING_TAX_ID_KIND_LABELS[k] }))}
        conditions={BILLING_TAX_CONDITIONS.map((c) => ({ value: c, label: BILLING_TAX_CONDITION_LABELS[c] }))}
        doneHref={hubProfile()}
      />
    </div>
  );
}
