/**
 * [PP-UI-PERFIL] `/portal/perfil`: el Perfil de la CUENTA del paciente (plan §33 §5.1; prototipo
 * `design_source/pp0/hub.html#perfil`). Marca de la plataforma (hub).
 *
 * - Cabecera: avatar con iniciales, nombre y email. Sin el tag «Ingresás con Google»: la sesión no trae el proveedor
 *   (hallazgo 67, `signInProvider` siempre null).
 * - «Datos personales» (D-PP-12): nombre, DNI, fecha de nacimiento y celular → `/perfil/datos`.
 * - «Domicilios» (D-PP-13): hasta 5, el principal marcado; «Agregar domicilio» solo con lugar (con 5, la nota «Quitá
 *   uno», D-PP-20).
 * - «Datos de facturación» (D-PP-14, R6) y la nota «no se guardan tarjetas».
 * - En escritorio, dos columnas (PP0-g, container query).
 *
 * `force-dynamic` y sin cache: todo es de la sesión. La cuenta sale de `getMyAccount()` (ACC, 3 sentencias).
 */
import { loadAccountPage } from "@/components/portal/profile/account-page";
import { IconBuilding, IconCard, IconHome, IconPlus } from "@/components/portal/profile/icons";
import Link from "next/link";
import { ARCHIVED_ADDRESSES_COPY, PROFILE_COPY as C } from "@/components/portal/profile/profile-copy";
import { formatBirthDate, formatDocumentId, profileInitials } from "@/components/portal/profile/profile-format";
import s from "@/components/portal/profile/profile.module.css";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import {
  ADDRESSES_FOOT,
  ADDRESSES_MAX_NOTE,
  BILLING_DATA_LEGEND,
  BILLING_TAX_CONDITION_LABELS,
  BILLING_TAX_ID_KIND_LABELS,
  NO_CARDS_NOTE,
  formatBillingTaxId,
} from "@/lib/patient-user-profile-types";
import { hubAddress, hubAddresses, hubBilling, hubProfileDetails, hubSettings } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Perfil" };

export default async function PortalHubProfile() {
  const load = await loadAccountPage();
  if (load.kind === "denied") return load.node;
  const { account } = load;
  const p = account.profile;
  const name = [p.firstName, p.lastName].filter(Boolean).join(" ").trim();
  const b = account.billing;

  return (
    <div className={s.page} data-profile-page="">
      <div className={s.me}>
        <span className={s.avatar} aria-hidden="true">
          {profileInitials(p.firstName, p.lastName, account.email)}
        </span>
        <h1>{name || C.title}</h1>
        <span className={s.muted}>{account.email}</span>
      </div>

      <div className={s.grid}>
        <div className={s.col}>
          <PortalList title={C.personal}>
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.name} title={name || C.empty} />
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.documentId} title={formatDocumentId(p.documentId) || C.empty} />
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.dateOfBirth} title={formatBirthDate(p.dateOfBirth) || C.empty} />
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.phone} title={p.phone || C.empty} />
          </PortalList>

          <PortalList
            title={C.addresses}
            footer={
              <>
                {account.canAddAddress ? ADDRESSES_FOOT : ADDRESSES_MAX_NOTE}{" "}
                {/* ZB-15: «Domicilios quitados» vive en Ajustes; acá queda la pista (0 sentencias). */}
                <Link href={hubSettings()} className={s.link} prefetch={false} data-removed-addresses-hint="">
                  {ARCHIVED_ADDRESSES_COPY.hint}
                </Link>
              </>
            }
          >
            {account.addresses.map((a) => (
              <PortalListRow
                key={a.id}
                href={hubAddress(a.id)}
                icon={a.isPrimary ? <IconHome /> : <IconBuilding />}
                iconTone={a.isPrimary ? "brand" : "neutral"}
                title={[a.line, a.unit].filter(Boolean).join(", ")}
                subtitle={[a.label, [a.city, a.provinceName].filter(Boolean).join(", "), a.postalCode].filter(Boolean).join(" · ")}
                trailing={a.isPrimary ? <span className={s.tag}>{C.primary}</span> : undefined}
              />
            ))}
            {account.canAddAddress ? (
              <PortalListRow href={hubAddresses()} icon={<IconPlus />} title={C.addAddress} chevron={false} />
            ) : null}
          </PortalList>
        </div>

        <div className={s.col}>
          <PortalList title={C.billing} footer={BILLING_DATA_LEGEND}>
            <PortalListRow href={hubBilling()} labelFirst subtitle={C.billingName} title={b.billingName || C.empty} />
            <PortalListRow
              href={hubBilling()}
              labelFirst
              subtitle={b.billingTaxIdKind ? BILLING_TAX_ID_KIND_LABELS[b.billingTaxIdKind] : C.billingNumber}
              title={formatBillingTaxId(b.billingTaxId) || C.empty}
            />
            <PortalListRow
              href={hubBilling()}
              labelFirst
              subtitle={C.billingCondition}
              title={b.billingTaxCondition ? BILLING_TAX_CONDITION_LABELS[b.billingTaxCondition] : C.empty}
            />
          </PortalList>
          <p className={`${s.note} ${s.noteNeutral}`} data-no-cards="">
            <IconCard />
            <span>{NO_CARDS_NOTE}</span>
          </p>
        </div>
      </div>
    </div>
  );
}
