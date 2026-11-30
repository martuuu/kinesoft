/**
 * [PP-UI-PERFIL] `/portal/perfil`: **«Mi cuenta»** del paciente (plan §33 §5.1; prototipo
 * `design_source/pp0/hub.html#perfil`). Marca de la plataforma (hub).
 *
 * GA SET-3P (corrida 7, C-SET23): junta lo que eran dos pestañas, Perfil y Ajustes. La clave `perfil` y la ruta no
 * cambian (D-SET-20); `/portal/ajustes` redirige a `#cuenta`. Secciones, en este orden y con estas anclas:
 *
 * - **Mis datos** (`#datos`): «Datos personales» (D-PP-12) → `/perfil/datos`; «Domicilios» (D-PP-13, hasta 5, el
 *   principal marcado; con 5, la nota «Quitá uno», D-PP-20); «Domicilios quitados» (BC4, C-ARC8; con [Restaurar], no se
 *   pinta si no hay ninguno o si la lectura falla: la página no se cae por una lista accesoria); «Datos de facturación»
 *   (D-PP-14, R6) y la nota «no se guardan tarjetas».
 * - **Avisos** (`#avisos`; PP-PUSH, D-PP-17, G2): este dispositivo y «Aviso el día del turno», que se muestra solo si
 *   algún consultorio de la cuenta lo manda (`Tenant.patientDayReminderHour`).
 * - **App** (`#app`): «Instalar <app>» (D-PP-16: el nombre del consultorio si hay uno solo; si no, `BRAND_NAME`) y la
 *   barra de pestañas (PP0-a, H-HUB-2; cookie `ks_ui` del dispositivo).
 * - **Legales** (`#legales`): Términos, Privacidad y «Tus derechos».
 * - **Cuenta** (`#cuenta`): «Email de ingreso» (solo lectura, D-SET-22: la identidad del paciente es el email, ADR-043,
 *   sin contraseña), cerrar sesión (POST a `/api/auth/sign-out`), cerrar sesión en todos lados y «Eliminar mi cuenta»
 *   (BC4, D-ARC-14; CF6c, la casilla de supresión). Se sigue llamando «Cuenta» (D-SET-23: el paso 2 de Privacidad la
 *   cita).
 *
 * Las islas (`PushSettings`, `BarSettings`, `InstallRow`, `ArchivedAddresses`, `SignOutEverywhere`, `DeleteAccount`)
 * se mudaron tal cual: ninguna action del portal cambió.
 *
 * Sentencias: la suma de las dos páginas de antes, en paralelo, sin lecturas nuevas: la cuenta (`getMyAccount`, 3), las
 * preferencias de avisos (1), por consultorio vinculado la identidad y el contexto (~5) para el aviso del mismo día, y
 * los domicilios quitados (la sesión y 1 `findMany`, máx. 20). El contexto del hub está memoizado (el layout ya lo
 * leyó: 0). `force-dynamic` y sin cache: todo es de la sesión. En escritorio, dos columnas (PP0-g, container query).
 */
import { cookies } from "next/headers";
import { loadAccountPage } from "@/components/portal/profile/account-page";
import { loadHubContext } from "@/components/portal/hub/hub-context";
import { ArchivedAddresses, type ArchivedAddressRow } from "@/components/portal/profile/archived-addresses";
import { BarSettings } from "@/components/portal/profile/bar-settings";
import { DeleteAccount } from "@/components/portal/profile/delete-account";
import { IconBuilding, IconCard, IconHome, IconLogout, IconPlus } from "@/components/portal/profile/icons";
import { InstallRow } from "@/components/portal/profile/install-row";
import {
  ARCHIVED_ADDRESSES_COPY,
  MY_ACCOUNT_COPY as M,
  PROFILE_COPY as C,
  SETTINGS_COPY as S,
  myAccountSectionLabel,
} from "@/components/portal/profile/profile-copy";
import { formatBirthDate, formatDocumentId, profileInitials } from "@/components/portal/profile/profile-format";
import { PushSettings } from "@/components/portal/profile/push-settings";
import { SignOutEverywhere } from "@/components/portal/profile/sign-out-everywhere";
import s from "@/components/portal/profile/profile.module.css";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { BRAND_NAME } from "@/lib/brand";
import { toARDateKey } from "@/lib/datetime-ar";
import { LEGAL_LINKS, PRIVACY_PATH } from "@/lib/legal";
import { getMyArchivedAddresses } from "@/lib/patient-user-profile";
import {
  ACCOUNT_DELETION_INFO_HREF,
  ADDRESSES_FOOT,
  ADDRESSES_MAX_NOTE,
  BILLING_DATA_LEGEND,
  BILLING_TAX_CONDITION_LABELS,
  BILLING_TAX_ID_KIND_LABELS,
  NO_CARDS_NOTE,
  formatBillingTaxId,
  type MyArchivedAddressDTO,
} from "@/lib/patient-user-profile-types";
import { loadPortalClinicContext, requirePortalPatient } from "@/lib/portal-identity-internal";
import { hubAddress, hubAddresses, hubBilling, hubHome, hubProfileDetails } from "@/lib/portal-paths";
import { getPortalPushSettings } from "@/lib/portal-push";
import { UI_COOKIE, parseUiCookie } from "@/lib/ui-tier";

export const dynamic = "force-dynamic";
export const metadata = { title: M.title };

/** ¿Algún consultorio de la cuenta manda el aviso del mismo día? (G2: `dayReminderHour` null = apagado). */
async function anyDayReminder(slugs: readonly string[]): Promise<boolean> {
  const hours = await Promise.all(
    slugs.map(async (slug) => {
      const ref = await requirePortalPatient(slug);
      return ref ? ((await loadPortalClinicContext(ref.tenantId))?.dayReminderHour ?? null) : null;
    })
  );
  return hours.some((h) => h !== null);
}

/**
 * Fila de «Domicilios quitados», armada en el server: la fecha en hora AR (`toARDateKey`; con `toLocale*` del host un
 * domicilio quitado a las 23:30 AR saldría con el día siguiente en Vercel, que corre en UTC) y siempre con el año (la
 * lista llega a 20 y puede cruzar el año).
 */
function archivedAddressRow(a: MyArchivedAddressDTO): ArchivedAddressRow {
  const [y, m, d] = toARDateKey(a.archivedAt).split("-");
  return {
    id: a.id,
    title: [a.line, a.unit].filter(Boolean).join(", "),
    subtitle: [a.label, ARCHIVED_ADDRESSES_COPY.removedOn(`${d}/${m}/${y}`)].filter(Boolean).join(" · "),
  };
}

export default async function PortalHubMyAccount() {
  const load = await loadAccountPage();
  if (load.kind === "denied") return load.node;
  const { account } = load;
  // Memoizada por request: el layout y `loadAccountPage` ya la leyeron (0 sentencias). Acá ya es `ok`.
  const hub = await loadHubContext();
  const clinics = hub.status === "ok" ? hub.clinics : [];
  const [push, showDay, archived] = await Promise.all([
    getPortalPushSettings(),
    anyDayReminder(clinics.map((c) => c.slug)),
    // Lista accesoria: si la lectura tira (no solo `ok:false`), la página se pinta igual, sin la sección.
    getMyArchivedAddresses().catch(() => ({ ok: false as const, error: "" })),
  ]);
  const archivedRows = archived.ok ? archived.data.map(archivedAddressRow) : [];
  const prefs = parseUiCookie(cookies().get(UI_COOKIE)?.value);
  const install = hub.status === "ok" ? hub.install : null;
  const appName =
    install?.scope === "clinic" ? (clinics.find((c) => c.slug === install.slug)?.name ?? BRAND_NAME) : BRAND_NAME;

  const p = account.profile;
  const name = [p.firstName, p.lastName].filter(Boolean).join(" ").trim();
  const b = account.billing;

  return (
    <div className={s.page} data-profile-page="" data-my-account="">
      <div className={s.me}>
        <span className={s.avatar} aria-hidden="true">
          {profileInitials(p.firstName, p.lastName, account.email)}
        </span>
        <h1>{name || M.title}</h1>
        <span className={s.muted}>{account.email}</span>
      </div>

      <div className={s.grid}>
        <section id="datos" aria-label={myAccountSectionLabel("datos")} className={s.col} data-my-account-section="datos">
          <PortalList title={C.personal}>
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.name} title={name || C.empty} />
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.documentId} title={formatDocumentId(p.documentId) || C.empty} />
            {/* HF-PASS (M42e): opcional; solo cargado (se carga y se borra en «Datos personales»). */}
            {p.passport ? <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.passport} title={p.passport} /> : null}
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.dateOfBirth} title={formatBirthDate(p.dateOfBirth) || C.empty} />
            <PortalListRow href={hubProfileDetails()} labelFirst subtitle={C.phone} title={p.phone || C.empty} />
          </PortalList>

          <PortalList
            title={C.addresses}
            footer={
              <>
                {account.canAddAddress ? ADDRESSES_FOOT : ADDRESSES_MAX_NOTE}{" "}
                {/* ZB-15 → SET-3P: la lista de quitados está acá abajo (si hay); la pista ya no lleva a otra página. */}
                <span data-removed-addresses-hint="">{ARCHIVED_ADDRESSES_COPY.hint}</span>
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
          <ArchivedAddresses rows={archivedRows} />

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
        </section>

        <div className={s.col}>
          <section id="avisos" aria-label={myAccountSectionLabel("avisos")} className={s.col} data-my-account-section="avisos">
            <PushSettings
              vapidPublicKey={push.ok ? push.data.vapidPublicKey : null}
              dayReminder={push.ok ? push.data.dayReminder : true}
              showDayReminder={push.ok && showDay}
            />
          </section>
          <section id="app" aria-label={myAccountSectionLabel("app")} className={s.col} data-my-account-section="app">
            <PortalList title={S.app}>
              <InstallRow appName={appName} title={S.installTitle(appName)} sub={S.installSub} />
            </PortalList>
            <BarSettings bar={prefs.bar} hide={prefs.hide} />
          </section>
          <section id="legales" aria-label={myAccountSectionLabel("legales")} className={s.col} data-my-account-section="legales">
            <PortalList title={S.legal}>
              {LEGAL_LINKS.map((l) => (
                <PortalListRow key={l.href} href={l.href} title={l.label} />
              ))}
              <PortalListRow href={`${PRIVACY_PATH}#derechos`} title={S.rights} subtitle={S.rightsSub} />
            </PortalList>
          </section>
          <section id="cuenta" aria-label={myAccountSectionLabel("cuenta")} className={s.col} data-my-account-section="cuenta">
            <form id="portal-sign-out" action={`/api/auth/sign-out?next=${encodeURIComponent(hubHome())}`} method="post" hidden />
            {/*
              D-SET-22: el email se muestra y no se cambia (ADR-043: el paciente entra con código por mail, Google o
              Facebook; no tiene contraseña). La seguridad de la cuenta con contraseña y cambio de email (SET-3U) es del
              EQUIPO (`/cuenta/seguridad`); si algún día el paciente la gana, entra acá, en esta fila.
            */}
            <PortalList title={S.account} footer={M.loginEmailFoot}>
              <PortalListRow labelFirst subtitle={M.loginEmail} title={<span data-login-email="">{account.email}</span>} />
              <PortalListRow type="submit" form="portal-sign-out" title={S.signOut} icon={<IconLogout />} iconTone="neutral" />
              <SignOutEverywhere />
              <DeleteAccount infoHref={ACCOUNT_DELETION_INFO_HREF} doneHref={hubHome()} />
            </PortalList>
          </section>
          <p className={s.foot}>{BRAND_NAME}</p>
        </div>
      </div>
    </div>
  );
}
