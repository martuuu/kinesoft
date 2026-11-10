/**
 * [MB2-PWA · C-MB2-INSTALL] Íconos de la guía de instalación, inline y decorativos (`aria-hidden`).
 *
 * Por qué no en `components/ui/icons.tsx`: ese set está en el first load de todas las rutas del equipo y estos solo
 * los usa la guía (diferida) y la entrada «Instalar la app». Mismo trazo que el set (24×24, `currentColor`, puntas
 * redondeadas) para que se vean de la misma familia. Aptos para el portal (sin dependencias).
 */
import type { InstallStepIcon } from "@/lib/pwa-install";

// Reexportado: la guía lo toma de acá; la entrada del shell, directo de `icon-download.tsx` (ver su porqué).
export { IconDownload } from "./icon-download";

type P = { size?: number };
const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
});

/** Compartir de iOS: el cuadrado con la flecha hacia arriba. */
export function IconShareIos({ size = 16 }: P) {
  return (
    <svg {...base(size)}>
      <path d="M12 3v12" />
      <path d="m8 7 4-4 4 4" />
      <path d="M8 10H6.5A1.5 1.5 0 0 0 5 11.5v8A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-8a1.5 1.5 0 0 0-1.5-1.5H16" />
    </svg>
  );
}

/** Ícono de instalar de la barra de direcciones de Chrome/Edge (pantalla con flecha). */
export function IconInstallApp({ size = 16 }: P) {
  return (
    <svg {...base(size)}>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
      <path d="M12 7.5v6M9.5 11l2.5 2.5 2.5-2.5" />
    </svg>
  );
}

export function IconCopy({ size = 18 }: P) {
  return (
    <svg {...base(size)}>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </svg>
  );
}

/** Aviso (warn) e info de la nota de cada plataforma. */
export function IconNote({ size = 18, tone }: P & { tone: "warn" | "info" }) {
  return tone === "warn" ? (
    <svg {...base(size)}>
      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  ) : (
    <svg {...base(size)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

function Dots({ size, vertical }: { size: number; vertical: boolean }) {
  const pts = vertical ? ["12,5", "12,12", "12,19"] : ["5,12", "12,12", "19,12"];
  return (
    <svg {...base(size)} fill="currentColor" stroke="none">
      {pts.map((p) => {
        const [cx, cy] = p.split(",");
        return <circle key={p} cx={cx} cy={cy} r="1.9" />;
      })}
    </svg>
  );
}

/** El ícono que va adentro del texto de un paso (`{i}` de `InstallStep`). */
export function StepIcon({ name, size = 16 }: { name: InstallStepIcon; size?: number }) {
  switch (name) {
    case "share":
      return <IconShareIos size={size} />;
    case "install":
      return <IconInstallApp size={size} />;
    case "menu-v":
      return <Dots size={size} vertical />;
    case "menu-h":
      return <Dots size={size} vertical={false} />;
    case "menu-lines":
      return (
        <svg {...base(size)}>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      );
  }
}
