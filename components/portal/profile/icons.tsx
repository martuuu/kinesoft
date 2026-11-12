/**
 * [PP-UI-PERFIL] Íconos del Perfil y los Ajustes (trazo de 24 px con `currentColor`, como el sprite `#i-*` del prototipo
 * `design_source/pp0/`). Propios y sin dependencias, como los del hub y del consultorio: el portal es superficie
 * pública con techo de 125 kB y van como SVG en el HTML del server. H-HUB-3 recomienda unificar los tres sets en PP-Z.
 */
import type { ReactNode } from "react";

type P = { className?: string };

function svg(children: ReactNode) {
  return function Icon({ className }: P) {
    return (
      <svg
        width={24}
        height={24}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={className}
      >
        {children}
      </svg>
    );
  };
}

export const IconHome = svg(<path d="M3.5 10.2 12 3.5l8.5 6.7V19a1.5 1.5 0 0 1-1.5 1.5h-4.5V15h-5v5.5H5A1.5 1.5 0 0 1 3.5 19z" />);
export const IconBuilding = svg(
  <>
    <rect x="5" y="3.5" width="14" height="17" rx="1.5" />
    <path d="M9 7.5h1.5M13.5 7.5H15M9 11h1.5M13.5 11H15M10 20.5v-4h4v4" />
  </>
);
export const IconPlus = svg(<path d="M12 5v14M5 12h14" />);
export const IconCard = svg(
  <>
    <rect x="3" y="5.5" width="18" height="13" rx="2.5" />
    <path d="M3 10h18M7 15h3" />
  </>
);
export const IconBell = svg(<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5a2 2 0 0 0 4 0" />);
export const IconSun = svg(
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
  </>
);
export const IconDownload = svg(<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" />);
export const IconBar = svg(
  <>
    <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
    <path d="M7 16.5h10" />
  </>
);
export const IconLogout = svg(<path d="M14.5 4H18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3.5M10 8l-4 4 4 4M6 12h10" />);
export const IconDevices = svg(
  <>
    <rect x="7" y="3" width="10" height="18" rx="2" />
    <path d="M11 17.5h2" />
  </>
);
export const IconTrash = svg(<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" />);
export const IconShield = svg(<path d="M12 3.5 5 6v5.5c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9V6z" />);
export const IconCalendar = svg(
  <>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </>
);
export const IconCheck = svg(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const IconInfo = svg(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </>
);
export const IconHourglass = svg(<path d="M7 3.5h10M7 20.5h10M8 3.5c0 4 8 5 8 8.5s-8 4.5-8 8.5M16 3.5c0 4-8 5-8 8.5s8 4.5 8 8.5" />);
export const IconChat = svg(<path d="M4 19.5 5.3 16A8 8 0 1 1 8 18.7z" />);
export const IconPhone = svg(
  <path d="M6.5 3.5h3l1.5 4-2 1.3a10 10 0 0 0 6.2 6.2l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2z" />
);
export const IconPin = svg(
  <>
    <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
    <circle cx="12" cy="10" r="2.3" />
  </>
);
export const IconSwap = svg(<path d="M7 7.5h12l-3.5-3.5M17 16.5H5l3.5 3.5" />);
export const IconUser = svg(
  <>
    <circle cx="12" cy="8.5" r="3.8" />
    <path d="M4.5 20c1.2-3.6 4-5.2 7.5-5.2s6.3 1.6 7.5 5.2" />
  </>
);
export const IconEdit = svg(<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />);
export const IconExternal = svg(<path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />);
export const IconChevronLeft = svg(<path d="M14.5 5.5 8 12l6.5 6.5" />);
