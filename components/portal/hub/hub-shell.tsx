/**
 * [PP-UI-HUB] Marco del hub del portal (`/portal`, marca de la PLATAFORMA; plan §33 §5.1, PP0-a, PP0-g, H-PWA-3).
 *
 * Tres variantes, según `loadPortalHubContext()`:
 *   - `ok`: header (marca + avatar a Mi cuenta) + barra de pestañas `portalHubNav()` (Inicio · Consultorios · Mi cuenta;
 *     GA SET-3P, C-SET23: Perfil y Ajustes se juntaron) + `SwRegister` (H-PWA-3: el SW es el mismo `/sw.js` del staff, que PUSH usa para los avisos del paciente).
 *   - `signed-out`: NADA alrededor. La pantalla de ingreso (`PortalSignIn` de UI-AUTH) trae su marco entero
 *     (`PortalAuthFrame`: marca de la plataforma, columna de 440 px y legales al pie); `PortalShell` reservaría la
 *     columna del riel en escritorio sin tener barra. SIN `SwRegister`: la instalación y los avisos se ofrecen con
 *     sesión (MB-D5), y así el ingreso no carga su JS.
 *   - `denied` (C-PP1): solo la marca; la page dice por qué y ofrece salir. Sin barra (Mi cuenta también la
 *     rechazaría) ni SW.
 *
 * La barra: flotante y oculta al bajar por defecto (PP0-a). El paciente la cambia en Mi cuenta › App, que escribe la cookie
 * `ks_ui` por dispositivo (`bar`/`hide`, la misma de Apariencia del equipo, C-MB2-TIER): el layout la lee en el SSR y
 * se la pasa a la barra, así el HTML ya llega como la eligió (sin salto al hidratar).
 *
 * En escritorio (marco ≥ 900, container query) la barra es riel: arriba la marca, abajo nombre y email de la cuenta
 * (prototipo `.rail-foot`); el header esconde su marca porque ya está en el riel.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { MY_ACCOUNT_COPY } from "@/components/portal/profile/profile-copy";
import { PortalHeader } from "@/components/portal/ui/header";
import { PortalShell } from "@/components/portal/ui/shell";
import { PortalTabBar } from "@/components/portal/ui/tab-bar";
import { SwRegister } from "@/components/pwa/sw-register";
import { KineLogo } from "@/components/ui/kine-logo";
import { BRAND_NAME } from "@/lib/brand";
import { portalHubNav } from "@/lib/portal-nav";
import { hubHome, hubProfile } from "@/lib/portal-paths";
import type { UiPrefs } from "@/lib/ui-tier";
import { viewerInitials } from "./hub-format";
import { PortalTabIconSvg } from "./icons";
import s from "./hub.module.css";

export type HubShellMode = "ok" | "signed-out" | "denied";

export type HubShellProps = {
  mode: HubShellMode;
  children: ReactNode;
  viewer?: { fullName: string | null; email: string } | null;
  /** Preferencias de la barra de la cookie `ks_ui` (PP0-a). */
  bar?: Pick<UiPrefs, "bar" | "hide">;
};

/** Marca de la plataforma (el hub NO lleva la de un consultorio). Link a Inicio, 44 px de alto. */
export function HubPlatformBrand() {
  return (
    <Link href={hubHome()} aria-label={`${BRAND_NAME} · Inicio`} style={{ display: "inline-flex", alignItems: "center", minHeight: 44 }}>
      <KineLogo size={28} />
    </Link>
  );
}

export function HubShell({ mode, children, viewer, bar }: HubShellProps) {
  if (mode === "signed-out") return <>{children}</>;
  if (mode === "denied") {
    return <PortalShell header={<PortalHeader brand={<HubPlatformBrand />} brandOnDesktop />}>{children}</PortalShell>;
  }

  const name = viewer?.fullName?.trim() || null;
  const initials = viewerInitials(name, viewer?.email);
  const items = portalHubNav().map((t) => ({
    key: t.key,
    href: t.href,
    label: t.label,
    icon: <PortalTabIconSvg name={t.icon} />,
  }));

  return (
    <PortalShell
      header={
        <PortalHeader
          brand={<HubPlatformBrand />}
          actions={
            <Link href={hubProfile()} className={s.avatarBtn} aria-label={MY_ACCOUNT_COPY.title}>
              <span className={s.avatar} aria-hidden="true">
                {initials}
              </span>
            </Link>
          }
        />
      }
      nav={
        <PortalTabBar
          label="Secciones del portal"
          items={items}
          variant={bar?.bar ?? "floating"}
          autoHide={bar?.hide ?? true}
          railHeader={<HubPlatformBrand />}
          railFooter={
            viewer ? (
              <span className={s.railFoot}>
                <span className={s.avatar} aria-hidden="true">
                  {initials}
                </span>
                <span className={s.railFootText}>
                  {name ? <span className={s.railFootName}>{name}</span> : null}
                  <span className={s.railFootEmail}>{viewer.email}</span>
                </span>
              </span>
            ) : undefined
          }
        />
      }
    >
      {children}
      <SwRegister />
    </PortalShell>
  );
}
