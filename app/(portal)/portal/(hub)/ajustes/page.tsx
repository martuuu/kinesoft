/**
 * [PP-UI-PERFIL] `/portal/ajustes` (plan §33 §5.1; prototipo `design_source/pp0/hub.html#ajustes`). Marca de la
 * plataforma (hub).
 *
 * - **Avisos** (PP-PUSH, D-PP-17, G2): este dispositivo (isla `PushSettings`) y «Aviso el día del turno», que se
 *   muestra solo si algún consultorio de la cuenta lo manda (`Tenant.patientDayReminderHour`; si ninguno, el switch
 *   no cambiaría nada). Lo que el paciente no ve: la lista de sus otros dispositivos (PUSH no expone una lectura
 *   para el portal; el prototipo la mostraba).
 * - **App**: «Instalar <app>» (D-PP-16: el nombre del consultorio si hay uno solo; si no, `BRAND_NAME`).
 * - **Barra de pestañas** (PP0-a, H-HUB-2): fija o flotante y ocultar al bajar, en la cookie `ks_ui` del dispositivo.
 * - **Legales**: Términos, Privacidad y «Tus derechos» (el layout del portal ya no pone el pie legal con sesión).
 * - **Cuenta**: cerrar sesión (POST a `/api/auth/sign-out`), cerrar sesión en todos lados (venía de `/portal/me`) y
 *   «Eliminar mi cuenta» (G3: instrucciones + pedido al soporte, sin borrar nada).
 *
 * Sentencias: el contexto del hub (memo del layout, 0) + preferencias de avisos (1) + por consultorio vinculado la
 * identidad y el contexto (~5) para saber si manda el aviso del mismo día. Ajustes se abre poco; si PERF (W5) lo ve,
 * el dato puede venir en `PortalHubClinic` (hallazgo).
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { loadHubContext } from "@/components/portal/hub/hub-context";
import { HubDenied } from "@/components/portal/hub/hub-states";
import { BarSettings } from "@/components/portal/profile/bar-settings";
import { DeleteAccount } from "@/components/portal/profile/delete-account";
import { IconLogout } from "@/components/portal/profile/icons";
import { InstallRow } from "@/components/portal/profile/install-row";
import { SETTINGS_COPY as C } from "@/components/portal/profile/profile-copy";
import { PushSettings } from "@/components/portal/profile/push-settings";
import { SignOutEverywhere } from "@/components/portal/profile/sign-out-everywhere";
import s from "@/components/portal/profile/profile.module.css";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { BRAND_NAME } from "@/lib/brand";
import { LEGAL_LINKS, PRIVACY_PATH } from "@/lib/legal";
import { ACCOUNT_DELETION_INFO_HREF } from "@/lib/patient-user-profile-types";
import { loadPortalClinicContext, requirePortalPatient } from "@/lib/portal-identity-internal";
import { portalSignInHref } from "@/components/portal/auth/auth-paths";
import { hubHome, hubSettings } from "@/lib/portal-paths";
import { getPortalPushSettings } from "@/lib/portal-push";
import { UI_COOKIE, parseUiCookie } from "@/lib/ui-tier";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ajustes" };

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

export default async function PortalSettings() {
  const hub = await loadHubContext();
  // W4R-7 (fixer W4): con `?next=` vuelve a Ajustes después de ingresar (un marcador a `/portal/ajustes`).
  if (hub.status === "signed-out") redirect(portalSignInHref(hubSettings()));
  if (hub.status === "denied") return <HubDenied reason={hub.reason} />;

  const [push, showDay] = await Promise.all([getPortalPushSettings(), anyDayReminder(hub.clinics.map((c) => c.slug))]);
  const prefs = parseUiCookie(cookies().get(UI_COOKIE)?.value);
  const install = hub.install;
  const appName =
    install.scope === "clinic" ? (hub.clinics.find((c) => c.slug === install.slug)?.name ?? BRAND_NAME) : BRAND_NAME;

  return (
    <div className={s.page} data-settings-page="">
      <h1 className={s.title}>{C.title}</h1>
      <div className={s.grid}>
        <div className={s.col}>
          <PushSettings
            vapidPublicKey={push.ok ? push.data.vapidPublicKey : null}
            dayReminder={push.ok ? push.data.dayReminder : true}
            showDayReminder={push.ok && showDay}
          />
          <PortalList title={C.app}>
            <InstallRow appName={appName} title={C.installTitle(appName)} sub={C.installSub} />
          </PortalList>
          <BarSettings bar={prefs.bar} hide={prefs.hide} />
        </div>
        <div className={s.col}>
          <PortalList title={C.legal}>
            {LEGAL_LINKS.map((l) => (
              <PortalListRow key={l.href} href={l.href} title={l.label} />
            ))}
            <PortalListRow href={`${PRIVACY_PATH}#derechos`} title={C.rights} subtitle={C.rightsSub} />
          </PortalList>
          <form id="portal-sign-out" action={`/api/auth/sign-out?next=${encodeURIComponent(hubHome())}`} method="post" hidden />
          <PortalList title={C.account}>
            <PortalListRow type="submit" form="portal-sign-out" title={C.signOut} icon={<IconLogout />} iconTone="neutral" />
            <SignOutEverywhere />
            <DeleteAccount infoHref={ACCOUNT_DELETION_INFO_HREF} />
          </PortalList>
          <p className={s.foot}>{BRAND_NAME}</p>
        </div>
      </div>
    </div>
  );
}
