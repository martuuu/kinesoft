/**
 * [PP-UI-CLI] Layout del consultorio en el portal del paciente (`/portal/c/<slug>`, plan §33 §5.1, PP0-b, PP0-g).
 *
 * - **Identidad** (C-PP1): `requirePortalPatient(slug)` + `loadPortalClinicContext` vía `resolvePortalClinicShell`
 *   (memoizado por request: este layout, `generateMetadata`, `generateViewport` y las pages leen lo mismo una vez). Sin
 *   sesión → al ingreso con `?c=<slug>` (vuelve acá); cuenta rechazada (staff, superadmin, deshabilitada) → al hub, que
 *   dice por qué (H-ID-4); slug viejo con ficha en el vigente → 308 (BO-D9); cualquier otro caso → el mismo 404 (no se
 *   revela si el consultorio existe ni si la cuenta tiene ficha).
 * - **Marca**: SOLO la del consultorio (`data-palette`, logo y nombre), sin el crédito de la plataforma (§5.1). Tocar el
 *   nombre abre «Tus consultorios» (PP0-b) o, con uno solo, lleva al hub.
 * - **Barra**: `portalClinicNav` («Tratamiento» o «Documentos» según `hasPlan` / compartidos). En escritorio es el riel
 *   (container query del shell, PP0-g) con la marca arriba y «Cambiar de consultorio» abajo.
 * - **PWA** (H-PWA-1, D-PP-16): el `<link rel="manifest">` del consultorio si la cuenta tiene UNO; con 2 o más, el del
 *   hub (una sola instalación). Pisa al del root (`app/manifest.ts`, la app del STAFF con `start_url: /dashboard`): sin
 *   esto un paciente que instalaba desde el portal se llevaba la app del equipo. iOS no lee el manifest: el ícono de
 *   inicio sale de `icons.apple` (el maskable, a sangre) y el nombre de `appleWebApp.title`.
 * - **Service worker** (H-PWA-3): `SwRegister` solo con sesión (acá siempre hay); no en el ingreso ni en el turnero.
 * - **Incorporación** (H-AUTH-1 / H-HUB-3): como el hub, una cuenta sin los Términos del portal aceptados va a la
 *   incorporación y vuelve a la pantalla pedida (`?next=` con `x-pathname`, W4R-2). Sin esto, un paciente nuevo que
 *   entraba directo por `/portal/c/<slug>` (link de un mail, CTA del turnero) la salteaba. +1 sentencia por carga.
 * - **Barra** (PP0-a): estilo y ocultar al scrollear salen de la cookie `ks_ui` del dispositivo, la misma que lee el hub
 *   y escribe Ajustes (UI-PERFIL), así el HTML del server ya trae la barra elegida.
 *
 * Para las pages hijas (UI-TRT, UI-PAY, UI-PERFIL): no repetir header, marca, barra ni «← Mis consultorios»; el shell ya
 * los pone. El «‹ Volver» de una pantalla empujada (`<sección>/<id>`) lo arma el header solo (`clinicBackTarget`). Los
 * datos del consultorio salen de `loadPortalClinicShell(slug)` (sin costo extra: memo) y el título de la page con
 * `metadata.title` (plantilla «%s · <Consultorio>»).
 */
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { cookies, headers } from "next/headers";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { PortalShell } from "@/components/portal/ui/shell";
import { PortalTabBar } from "@/components/portal/ui/tab-bar";
import { SwRegister } from "@/components/pwa/sw-register";
import { ClinicHeader } from "@/components/portal/clinic/clinic-header";
import { ClinicSwitcher, type ClinicSwitchEntry } from "@/components/portal/clinic/clinic-switcher";
import { ClinicLogo } from "@/components/portal/clinic/clinic-brand";
import { TabIcon } from "@/components/portal/clinic/icons";
import { bookingWhenLabel } from "@/components/portal/clinic/clinic-format";
import s from "@/components/portal/clinic/clinic.module.css";
import { portalNeedsOnboarding } from "@/components/portal/auth/onboarding-gate";
import { portalOnboardingHref } from "@/components/portal/auth/auth-paths";
import { resolvePortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { UI_COOKIE, parseUiCookie } from "@/lib/ui-tier";
import { clinicHome, clinicPathParts, clinicPathWithSlug, hubHome, portalSignIn, safePortalNext } from "@/lib/portal-paths";
import { portalReturnSection } from "@/lib/portal-nav";
import { clinicPwaIconPath, portalPwaColors, pwaShortName } from "@/lib/portal-pwa";
import { BRAND_NAME, BRAND_SHORT_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

type Props = { params: { slug: string } };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const r = await resolvePortalClinicShell(params.slug);
  // Sin sesión / 404: el layout redirige o corta; sin manifest (la pantalla de ingreso no se instala).
  if (r.kind !== "ok") return { title: BRAND_NAME };
  const { ctx, install } = r.shell;
  return {
    title: { default: ctx.name, template: `%s · ${ctx.name}` },
    robots: { index: false, follow: false },
    manifest: install.manifest,
    appleWebApp: {
      capable: true,
      title: install.scope === "clinic" ? pwaShortName(ctx.name) : BRAND_SHORT_NAME,
      statusBarStyle: "default",
    },
    // Sin `?v`: la ruta del ícono redirige a la versión vigente (308, 5 min). Con el hub, el apple-icon del root.
    ...(install.scope === "clinic"
      ? { icons: { apple: [{ url: clinicPwaIconPath(params.slug, "maskable-512.png"), sizes: "512x512" }] } }
      : {}),
  };
}

export async function generateViewport({ params }: Props): Promise<Viewport> {
  const r = await resolvePortalClinicShell(params.slug);
  return { themeColor: portalPwaColors(r.kind === "ok" ? r.shell.ctx.palette : null).theme };
}

export default async function ClinicLayout({ children, params }: Props & { children: ReactNode }) {
  const r = await resolvePortalClinicShell(params.slug);
  if (r.kind === "signed-out") {
    // UI-TRT #2 (integrador de W4): layout y page se renderizan en paralelo y los dos redirigen al ingreso; si ganaba
    // el layout (sin sección), el mail «Tenés un documento nuevo» volvía al Inicio y no a Documentos (FC-4i). Con la
    // sección de `x-pathname` (allow-list de `portalReturnSection`) gane quien gane el destino es el mismo.
    const section = portalReturnSection(clinicPathParts(headers().get("x-pathname"))?.section);
    redirect(portalSignIn({ slug: params.slug, section }));
  }
  if (r.kind === "denied") redirect(hubHome());
  // W4R-1 (fixer W4): el mismo path con el slug vigente, no el Inicio (misma carrera layout/page que UI-TRT #2).
  if (r.kind === "moved") permanentRedirect(clinicPathWithSlug(headers().get("x-pathname"), r.slug) ?? clinicHome(r.slug));
  if (r.kind !== "ok") notFound();

  const { ctx, nav, patient, clinics } = r.shell;
  // W4R-2 (fixer W4): la incorporación vuelve a la pantalla pedida (`x-pathname`, saneado a `/portal…`), no al Inicio:
  // toda cuenta de antes de PP pasa una vez por acá y su primer link («Tenés un documento nuevo», un turno) se perdía.
  if (await portalNeedsOnboarding(r.shell.userId)) {
    redirect(portalOnboardingHref(safePortalNext(headers().get("x-pathname"), clinicHome(ctx.slug))));
  }
  const prefs = parseUiCookie(cookies().get(UI_COOKIE)?.value);
  const now = new Date();
  const entries: ClinicSwitchEntry[] = clinics.map((c) => ({
    slug: c.slug,
    name: c.name,
    palette: c.palette,
    logoUrl: c.logoUrl,
    subtitle: c.nextBookingIso ? `Próximo turno: ${bookingWhenLabel(c.nextBookingIso, now)}` : "Sin turnos próximos",
  }));
  const current = { slug: ctx.slug, name: ctx.name, logoUrl: ctx.logoUrl };

  return (
    <PortalShell
      palette={ctx.palette}
      header={
        <ClinicHeader
          slug={ctx.slug}
          initials={patient.initials}
          treatmentLabel={nav.treatmentLabel}
          brand={<ClinicSwitcher variant="header" current={current} clinics={entries} />}
        />
      }
      nav={
        <PortalTabBar
          label={`Secciones de ${ctx.name}`}
          variant={prefs.bar}
          autoHide={prefs.hide}
          items={nav.tabs.map((t) => ({ key: t.key, href: t.href, label: t.label, icon: <TabIcon icon={t.icon} /> }))}
          railHeader={
            <span className={s.railBrand}>
              <ClinicLogo name={ctx.name} logoUrl={ctx.logoUrl} size={40} />
              <span>{ctx.name}</span>
            </span>
          }
          railFooter={<ClinicSwitcher variant="rail" current={current} clinics={entries} />}
        />
      }
    >
      <SwRegister />
      {children}
    </PortalShell>
  );
}
