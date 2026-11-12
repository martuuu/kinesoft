/**
 * [PP-UI-TRT] Íconos de «Tratamiento» que no trae `components/portal/clinic/icons.tsx` (UI-CLI): play, pesa, descarga,
 * alerta y reintentar. Mismo trazo del sprite del prototipo PP0 (24 px, `currentColor`). SVG en el HTML del server, cero
 * JS. Los de hub y clinic dibujan algunos iguales (H-CLI-2: unificarlos es de PP-Z, no se tocan archivos ajenos acá).
 */
import type { ReactNode } from "react";

type P = { className?: string; size?: number };

function Svg({ className, size = 24, children }: P & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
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
}

export const IconPlay = (p: P) => (
  <Svg {...p}>
    <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconDumbbell = (p: P) => (
  <Svg {...p}>
    <path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11" />
  </Svg>
);
export const IconDownload = (p: P) => (
  <Svg {...p}>
    <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" />
  </Svg>
);
export const IconAlert = (p: P) => (
  <Svg {...p}>
    <path d="M10.3 4.3 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z" />
    <path d="M12 9.5v4.2M12 17v.01" />
  </Svg>
);
export const IconRefresh = (p: P) => (
  <Svg {...p}>
    <path d="M19.5 11.5a7.5 7.5 0 1 0-2.2 5.3" />
    <path d="M19.5 4.5v7h-7" />
  </Svg>
);
export const IconChevronRight = (p: P) => (
  <Svg {...p}>
    <path d="m9 5 7 7-7 7" />
  </Svg>
);
