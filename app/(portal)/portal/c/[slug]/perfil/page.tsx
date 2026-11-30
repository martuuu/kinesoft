/**
 * [PP-UI-PERFIL] `/portal/c/<slug>/perfil`: **«Mis datos en <Consultorio>»** (plan §33 §5.1; prototipo
 * `design_source/pp0/consultorio.html#perfil`). Solo la marca del consultorio (la pone el layout).
 *
 * GA SET-3P (corrida 7, C-SET24): la pestaña pasa de «Perfil» a «Mis datos» y el título nombra al consultorio. La
 * clave `perfil` y la ruta no cambian (D-SET-20). El `<title>` queda fijo («Mis datos»): ponerle el consultorio pediría
 * un `generateMetadata` con su propia lectura del shell; el nombre ya está en el h1 y en la marca del layout.
 *
 * - **Tus datos en <Consultorio>**: lo que tiene la ficha de ESTE consultorio (`loadPortalClinicProfile`, allow-list
 *   C-PP6: datos administrativos, nunca notas ni HC). Lo que vale es lo que el consultorio aprobó.
 * - **Pedido de cambio pendiente**: «Pediste cambiar tu celular a … <Consultorio> lo tiene que aprobar.» con los valores
 *   pedidos (son del propio paciente) y la marca «Cambio pedido» en cada fila. Sin «Anular pedido» (hallazgo 63).
 * - **Pedir un cambio**: hoja con el form (`ClinicChangeRequest`); el domicilio se elige de los de la cuenta. Con el
 *   consultorio suspendido no se ofrece (`canRequestChanges`).
 * - **Avisos por WhatsApp** del paciente y **Contacto del consultorio** (E4 / D-PP-4), con `id="contacto"`: se queda
 *   acá hasta que AYU cree «Ayuda» (D-SET-21) y lo mueva (`ClinicContactList` queda exportado y sin cambios).
 * - **Cuenta**: «Cambiar de consultorio» (la hoja de PP0-b, o el hub con uno solo), «Mi cuenta» (→ `/portal/perfil`:
 *   datos personales, domicilios, avisos y cerrar sesión en todos lados) y cerrar sesión. «Cerrar sesión» se queda
 *   también acá aunque su hogar sea Mi cuenta: la PWA instalada de un consultorio tiene alcance `/portal/c/<slug>/`
 *   (`clinicPwaScope`) y salir no puede obligar a dejar la app (C-SET24, R20). No es una opción de configuración: la
 *   regla del hogar único no aplica.
 *
 * Sin ficha vinculada: el layout ya cortó con 404/redirect; si igual llega `null`, el mismo 404.
 */
import { notFound } from "next/navigation";
import { ClinicSwitcher, type ClinicSwitchEntry } from "@/components/portal/clinic/clinic-switcher";
import { bookingWhenLabel } from "@/components/portal/clinic/clinic-format";
import { ClinicChangeRequest } from "@/components/portal/profile/clinic-change-request";
import { ClinicContactList, ClinicMessagingConsent, loadClinicMessagingConsent } from "@/components/portal/profile/clinic-contact";
import { IconHourglass, IconLogout, IconUser } from "@/components/portal/profile/icons";
import { CLINIC_PROFILE_COPY as C, PROFILE_COPY as P, SETTINGS_COPY } from "@/components/portal/profile/profile-copy";
import { formatBirthDate, formatDocumentId, pendingPhrases, listJoin } from "@/components/portal/profile/profile-format";
import s from "@/components/portal/profile/profile.module.css";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import list from "@/components/portal/ui/list.module.css";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { formatPhoneNational } from "@/lib/phone";
import { pendingAddressText } from "@/lib/portal-pending-changes";
import { loadPortalClinicProfile } from "@/lib/portal-profile-internal";
import { clinicHome, hubAddresses, hubProfile } from "@/lib/portal-paths";

export const dynamic = "force-dynamic";
export const metadata = { title: C.tab };

export default async function ClinicProfilePage({ params }: { params: { slug: string } }) {
  const [shell, profile, wa] = await Promise.all([
    loadPortalClinicShell(params.slug),
    loadPortalClinicProfile(params.slug),
    loadClinicMessagingConsent(params.slug),
  ]);
  if (!shell || !profile) notFound();
  const { ctx } = shell;
  const pt = profile.patient;
  const pending = profile.pending;
  const asked = new Set<string>(pending?.fields ?? []);
  const changed = (f: string) => (asked.has(f) ? <span className={`${s.tag} ${s.tagWarn}`}>{C.pendingTag}</span> : undefined);
  const phrases = pending
    ? pendingPhrases(pending.changes, pending.changes.address ? pendingAddressText(pending.changes.address) : null, {
        // GA WA2 · ZF3 (ZG-2): el pedido guarda el celular en E.164; se lee en el formato del campo («11 6144-0298»).
        formatPhone: formatPhoneNational,
      })
    : [];
  const cov = pt.coverage;
  const now = new Date();
  const entries: ClinicSwitchEntry[] = shell.clinics.map((c) => ({
    slug: c.slug,
    name: c.name,
    palette: c.palette,
    logoUrl: c.logoUrl,
    subtitle: c.nextBookingIso ? `Próximo turno: ${bookingWhenLabel(c.nextBookingIso, now)}` : "Sin turnos próximos",
  }));

  return (
    <div className={s.page} data-clinic-profile="">
      <div>
        <h1 className={s.title}>{C.title(ctx.name)}</h1>
        <p className={s.lead}>{C.lead}</p>
      </div>
      <div className={s.grid}>
        <div className={s.col}>
          {pending && phrases.length > 0 ? (
            <p className={`${s.note} ${s.noteWarn}`} data-pending-change="">
              <IconHourglass />
              <span>
                Pediste cambiar {listJoin(phrases)}. {C.pending(ctx.name)}
              </span>
            </p>
          ) : null}
          <div className={s.col} style={{ gap: 12 }}>
            <PortalList>
              <PortalListRow labelFirst subtitle={P.name} title={`${pt.firstName} ${pt.lastName}`.trim()} />
              {pt.documentId ? <PortalListRow labelFirst subtitle={P.documentId} title={formatDocumentId(pt.documentId)} /> : null}
              {/* HF-PASS (M42e): el pasaporte de la ficha, solo si está cargado o pedido (casi nadie lo tiene). */}
              {pt.passport || asked.has("passport") ? (
                <PortalListRow labelFirst subtitle={P.passport} title={pt.passport || P.empty} trailing={changed("passport")} />
              ) : null}
              {pt.dateOfBirth || asked.has("dateOfBirth") ? (
                <PortalListRow labelFirst subtitle={P.dateOfBirth} title={formatBirthDate(pt.dateOfBirth) || P.empty} trailing={changed("dateOfBirth")} />
              ) : null}
              <PortalListRow labelFirst subtitle={P.phone} title={formatPhoneNational(pt.phone) || P.empty} trailing={changed("phone")} />
              <PortalListRow labelFirst subtitle={C.email} title={pt.email || P.empty} trailing={changed("email")} />
              <PortalListRow
                labelFirst
                subtitle={C.coverage}
                title={cov ? [cov.insurerName, cov.planName].filter(Boolean).join(" ") : C.noCoverage}
                trailing={changed("coverage")}
              />
              <PortalListRow labelFirst subtitle={C.address} title={pt.address ? pendingAddressText(pt.address) : P.empty} trailing={changed("address")} />
            </PortalList>
            {profile.canRequestChanges ? (
              <ClinicChangeRequest
                slug={profile.slug}
                clinicName={ctx.name}
                current={{
                  phone: pt.phone ?? "",
                  email: pt.email ?? "",
                  insurerName: cov?.insurerName ?? "",
                  planName: cov?.planName ?? "",
                  memberId: cov?.memberId ?? "",
                }}
                addresses={profile.accountAddresses}
                addressesHref={hubAddresses()}
              />
            ) : (
              <p className={`${s.note} ${s.noteNeutral}`}>{C.requestClosed}</p>
            )}
          </div>
          <ClinicMessagingConsent slug={profile.slug} data={wa} />
        </div>
        <div className={s.col}>
          {/* C-SET24: ancla estable para la ayuda (AYU lo muda a «Ayuda»; hasta entonces los links llegan acá). */}
          <div id="contacto" data-clinic-contact="">
            <ClinicContactList contact={ctx.contact} />
          </div>
          <form id="clinic-sign-out" action={`/api/auth/sign-out?next=${encodeURIComponent(clinicHome(ctx.slug))}`} method="post" hidden />
          <PortalList title={C.account}>
            {/* PP0-b: la misma hoja «Tus consultorios» del header (con uno solo, link al hub). */}
            <li className={`${list.item} ${s.switchBox}`} data-clinic-switch="">
              <ClinicSwitcher variant="rail" current={{ slug: ctx.slug, name: ctx.name, logoUrl: ctx.logoUrl }} clinics={entries} />
            </li>
            <PortalListRow href={hubProfile()} icon={<IconUser />} title={C.yourAccount} subtitle={C.yourAccountSub} />
            <PortalListRow type="submit" form="clinic-sign-out" icon={<IconLogout />} iconTone="neutral" title={SETTINGS_COPY.signOut} />
          </PortalList>
        </div>
      </div>
    </div>
  );
}
