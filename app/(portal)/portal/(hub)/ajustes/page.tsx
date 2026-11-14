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
 * - **Domicilios quitados** (BC4, C-ARC8): los que el paciente quitó de su perfil, con [Restaurar]. La sección no se
 *   pinta si no hay ninguno (o si la lectura falla: Ajustes no se cae por una lista accesoria).
 * - **Cuenta**: cerrar sesión (POST a `/api/auth/sign-out`), cerrar sesión en todos lados (venía de `/portal/me`) y
 *   «Eliminar mi cuenta» (BC4, D-ARC-14: archiva la cuenta en el acto y cierra la sesión; la restaura solo Plataforma,
 *   a pedido; antes, en G3, era un pedido al soporte).
 *
 * Sentencias: el contexto del hub (memo del layout, 0) + preferencias de avisos (1) + por consultorio vinculado la
 * identidad y el contexto (~5) para saber si manda el aviso del mismo día + los domicilios quitados (BC4: la sesión y
 * 1 `findMany`, máx. 20), en paralelo. Ajustes se abre poco; si PERF (W5) lo ve, el dato puede venir en
 * `PortalHubClinic` (hallazgo).
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { loadHubContext } from "@/components/portal/hub/hub-context";
import { HubDenied } from "@/components/portal/hub/hub-states";
import { BarSettings } from "@/components/portal/profile/bar-settings";
import { ArchivedAddresses, type ArchivedAddressRow } from "@/components/portal/profile/archived-addresses";
import { DeleteAccount } from "@/components/portal/profile/delete-account";
import { IconLogout } from "@/components/portal/profile/icons";
import { InstallRow } from "@/components/portal/profile/install-row";
import { ARCHIVED_ADDRESSES_COPY, SETTINGS_COPY as C } from "@/components/portal/profile/profile-copy";
import { PushSettings } from "@/components/portal/profile/push-settings";
import { SignOutEverywhere } from "@/components/portal/profile/sign-out-everywhere";
import s from "@/components/portal/profile/profile.module.css";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { BRAND_NAME } from "@/lib/brand";
import { LEGAL_LINKS, PRIVACY_PATH } from "@/lib/legal";
import { getMyArchivedAddresses } from "@/lib/patient-user-profile";
import { ACCOUNT_DELETION_INFO_HREF, type MyArchivedAddressDTO } from "@/lib/patient-user-profile-types";
import { toARDateKey } from "@/lib/datetime-ar";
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

export default async function PortalSettings() {
  const hub = await loadHubContext();
  // W4R-7 (fixer W4): con `?next=` vuelve a Ajustes después de ingresar (un marcador a `/portal/ajustes`).
  if (hub.status === "signed-out") redirect(portalSignInHref(hubSettings()));
  if (hub.status === "denied") return <HubDenied reason={hub.reason} />;

  const [push, showDay, archived] = await Promise.all([
    getPortalPushSettings(),
    anyDayReminder(hub.clinics.map((c) => c.slug)),
    // Lista accesoria: si la lectura tira (no solo `ok:false`), Ajustes se pinta igual, sin la sección.
    getMyArchivedAddresses().catch(() => ({ ok: false as const, error: "" })),
  ]);
  const archivedRows = archived.ok ? archived.data.map(archivedAddressRow) : [];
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
          <ArchivedAddresses rows={archivedRows} />
          <form id="portal-sign-out" action={`/api/auth/sign-out?next=${encodeURIComponent(hubHome())}`} method="post" hidden />
          <PortalList title={C.account}>
            <PortalListRow type="submit" form="portal-sign-out" title={C.signOut} icon={<IconLogout />} iconTone="neutral" />
            <SignOutEverywhere />
            <DeleteAccount infoHref={ACCOUNT_DELETION_INFO_HREF} doneHref={hubHome()} />
          </PortalList>
          <p className={s.foot}>{BRAND_NAME}</p>
        </div>
      </div>
    </div>
  );
}
