/**
 * [PP-UI-HUB] Íconos del portal (los del prototipo aprobado, `design_source/pp0/shared.js`, trazo 1,8).
 *
 * `PortalTabIconSvg` dibuja las claves semánticas de `lib/portal-nav.ts` (`PortalTabIcon`): el nav no carga SVG y la
 * barra recibe el ícono ya dibujado. Cubre TODAS las claves (también las del consultorio: calendar, heart, file,
 * wallet), así UI-CLI puede reusarlo en vez de dibujar otro set.
 *
 * Server-safe (sin hooks ni `"use client"`): desde una page o un layout server se manda como HTML en el RSC, sin JS.
 * Propios y no `components/ui/icons` porque el set del workspace es trazo 1,6 y otro dibujo (y así el árbol del
 * portal no depende del workspace).
 */
import type { ReactElement, ReactNode } from "react";
import type { PortalTabIcon } from "@/lib/portal-nav";

type P = { className?: string; size?: number };

const svg = (paths: ReactNode) =>
  function PortalIcon({ className, size = 24 }: P) {
    return (
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={className}
      >
        {paths}
      </svg>
    );
  };

export const IconHome = svg(<path d="M3.5 10.2 12 3.5l8.5 6.7V19a1.5 1.5 0 0 1-1.5 1.5h-4.5V15h-5v5.5H5A1.5 1.5 0 0 1 3.5 19z" />);
export const IconCalendar = svg(
  <>
    <rect x="3.5" y="4.5" width="17" height="16" rx="3" />
    <path d="M3.5 9.5h17M8 2.8v3.4M16 2.8v3.4" />
  </>
);
export const IconHeartPulse = svg(
  <>
    <path d="M19.6 12.7 12 20.2l-7.6-7.5a4.9 4.9 0 0 1 7.6-6.1 4.9 4.9 0 0 1 7.6 6.1z" />
    <path d="M5.5 12.2h3.2l1.6-2.6 2.6 5 1.6-2.4h3.8" />
  </>
);
export const IconWallet = svg(
  <>
    <rect x="3" y="5.5" width="18" height="14" rx="3" />
    <path d="M3 10h18M16 15h2" />
  </>
);
export const IconUser = svg(
  <>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
  </>
);
export const IconBuilding = svg(
  <path d="M4.5 20.5V5.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v15M15.5 9.5h2a2 2 0 0 1 2 2v9M2.5 20.5h19M8 7.5h4M8 11h4M8 14.5h4" />
);
export const IconSliders = svg(
  <>
    <path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1" />
    <circle cx="15" cy="6.5" r="2" />
    <circle cx="9" cy="12" r="2" />
    <circle cx="17" cy="17.5" r="2" />
  </>
);
export const IconFile = svg(
  <>
    <path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8z" />
    <path d="M14 3.5V8h4.5M9 13h6M9 16.5h4" />
  </>
);
export const IconChevronRight = svg(<path d="m9.5 5.5 6.5 6.5-6.5 6.5" />);
export const IconCheck = svg(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const IconClock = svg(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </>
);
export const IconPlus = svg(<path d="M12 5v14M5 12h14" />);
export const IconAlert = svg(
  <>
    <path d="M10.3 4.3 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z" />
    <path d="M12 9.5v4.2M12 17v.01" />
  </>
);
export const IconRefresh = svg(
  <>
    <path d="M19.5 11.5a7.5 7.5 0 1 0-2.2 5.3" />
    <path d="M19.5 4.5v7h-7" />
  </>
);
export const IconLogout = svg(<path d="M14.5 4H18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3.5M10 8l-4 4 4 4M6 12h10" />);
export const IconDownload = svg(<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" />);

const TAB_ICONS: Record<PortalTabIcon, (p: P) => ReactElement> = {
  home: IconHome,
  calendar: IconCalendar,
  heart: IconHeartPulse,
  file: IconFile,
  wallet: IconWallet,
  user: IconUser,
  building: IconBuilding,
  sliders: IconSliders,
};

/** El ícono de una pestaña de `portalHubNav()` / `portalClinicNav()` (24 px, `currentColor`). */
export function PortalTabIconSvg({ name, className }: { name: PortalTabIcon; className?: string }) {
  const I = TAB_ICONS[name];
  return <I className={className} />;
}
