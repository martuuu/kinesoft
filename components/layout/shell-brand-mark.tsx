"use client";

/**
 * MB2-BRAND (C-MB2-BRAND, D-MB2-8; prototipo aprobado `design_source/mb2/marca.html`): la marca del shell del equipo.
 *
 * Dentro de un consultorio se ve SU logo, no el de la plataforma: el profesional (y sus pacientes, si miran la
 * pantalla) están en «Kinesio Palermo», no en {BRAND_NAME}. Si el consultorio no subió logo (o no carga, o es soporte /
 * actor demo: `useTenantBrand().logoUrl` es null) va `KineLogo` como hasta CF5, con el tamaño de cada lugar.
 *
 * - Expandido (sidebar, topbar, barra móvil): caja fija de 160×32 (`TenantLogo variant="wordmark"`). El logo cuadrado
 *   va a 32×32 con el nombre del consultorio en texto al lado (E5).
 * - Contraído (sidebar contraído / riel de tablet): caja de 40×40 con el nombre como `alt` y `title` (no está escrito
 *   en ningún lado).
 *
 * Sin crédito de la plataforma en el shell del equipo: el «Turnos online con {BRAND_NAME}» vive solo afuera (turnero,
 * sede, mails). El manifest y los íconos del staff no cambian (siguen siendo los de la plataforma: es una sola app
 * instalada para todos los consultorios del usuario, D-PP-16).
 */
import { KineLogo } from "@/components/ui/kine-logo";
import { useTenantBrand } from "./tenant-brand-context";
import { TenantLogo } from "./tenant-logo";

export function ShellBrandMark({
  collapsed = false,
  kineSize,
  kineMarkOnly = false,
}: {
  /** Caja de 40×40 (riel / sidebar contraído) en lugar de 160×32. */
  collapsed?: boolean;
  /** Tamaño de `KineLogo` cuando no hay logo del consultorio (cada lugar conserva el de hoy). */
  kineSize: number;
  /** `KineLogo` sin wordmark (topbar, sidebar contraído). */
  kineMarkOnly?: boolean;
}) {
  const { name, logoUrl } = useTenantBrand();
  const platform = <KineLogo size={kineSize} markOnly={kineMarkOnly} />;
  if (!logoUrl) return platform;
  return (
    <TenantLogo
      src={logoUrl}
      size={collapsed ? 40 : 32}
      variant="wordmark"
      collapsed={collapsed}
      name={name}
      title={collapsed ? name || undefined : undefined}
      fallback={platform}
    />
  );
}
