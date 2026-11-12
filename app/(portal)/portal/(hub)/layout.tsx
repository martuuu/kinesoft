/**
 * [PP-UI-HUB] Layout del hub del portal: `/portal` (Inicio), `/portal/consultorios`, `/portal/perfil…` y
 * `/portal/ajustes` (plan §33 §5.1). Marca de la PLATAFORMA; el marco lo arma `HubShell` según la sesión.
 *
 * - El contexto sale de `loadHubContext()` (memo por request): la page y `generateMetadata` lo reusan sin volver a
 *   leer (presupuesto de PP-ID: 4 sentencias por request).
 * - H-PWA-2 / D-PP-16: manifest de la instalación que corresponde a la cuenta (1 consultorio → el del consultorio; 0 o
 *   2+ → el del hub). Sin sesión o rechazada → el del hub. El layout de `c/[slug]` lo pisa dentro de un consultorio.
 *   `appleWebApp.title` = `BRAND_SHORT_NAME` (iOS no lee el manifest: el nombre bajo el ícono sale de acá).
 * - `themeColor` = el de la paleta de la plataforma (el hub no tiene paleta de consultorio).
 * - PP0-a: la barra lee `ks_ui` (bar/hide) en el SSR; ver `HubShell`.
 * - Incorporación (UI-AUTH, `portalNeedsOnboarding`): una cuenta con sesión que todavía no aceptó los Términos va a
 *   `/portal/incorporacion` antes de ver cualquier pestaña del hub (+1 sentencia, solo con sesión ok). Acá y no en cada
 *   page: así Perfil y Ajustes quedan cubiertos sin repetirlo. Vuelve al Inicio (el layout no conoce la ruta).
 */
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { portalNeedsOnboarding } from "@/components/portal/auth/onboarding-gate";
import { portalOnboardingHref } from "@/components/portal/auth/auth-paths";
import { HubShell } from "@/components/portal/hub/hub-shell";
import { loadHubContext, loadHubViewer } from "@/components/portal/hub/hub-context";
import { BRAND_SHORT_NAME } from "@/lib/brand";
import { DEFAULT_PALETTE } from "@/lib/brand-palettes";
import { hubHome, hubManifest } from "@/lib/portal-paths";
import { portalPwaColors } from "@/lib/portal-pwa";
import { UI_COOKIE, parseUiCookie } from "@/lib/ui-tier";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const hub = await loadHubContext();
  return {
    manifest: hub.status === "ok" ? hub.install.manifest : hubManifest(),
    appleWebApp: { capable: true, title: BRAND_SHORT_NAME, statusBarStyle: "default" },
  };
}

export const viewport: Viewport = { themeColor: portalPwaColors(DEFAULT_PALETTE).theme };

export default async function HubLayout({ children }: { children: ReactNode }) {
  const hub = await loadHubContext();
  if (hub.status !== "ok") return <HubShell mode={hub.status}>{children}</HubShell>;
  const viewer = await loadHubViewer();
  if (!viewer || (await portalNeedsOnboarding(viewer.id))) redirect(portalOnboardingHref(hubHome()));
  const prefs = parseUiCookie(cookies().get(UI_COOKIE)?.value);
  return (
    <HubShell mode="ok" viewer={viewer} bar={{ bar: prefs.bar, hide: prefs.hide }}>
      {children}
    </HubShell>
  );
}
