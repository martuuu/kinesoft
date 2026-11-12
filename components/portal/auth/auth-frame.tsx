/**
 * PP-UI-AUTH (W4): el marco de las pantallas sin pestañas del portal (ingreso, incorporación, bienvenida, invitación).
 * Prototipo `entrada.html`: una barra arriba con la marca y una columna de 440 px. NO es `PortalShell`: el shell
 * reserva la columna del riel (264 px) en escritorio aunque no haya barra, y estas pantallas no tienen navegación.
 *
 * Marca (§5.1): con `palette` (invitación de un consultorio) el marco lleva `data-palette` y la barra va vacía (el logo
 * del consultorio va grande en el contenido, PP0-c; nunca el logo de la plataforma al lado). Sin `palette` es el hub:
 * marca de la plataforma (`KineLogo` + `BRAND_NAME`) con link al inicio. Server component, sin JS.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { KineLogo } from "@/components/ui/kine-logo";
import { BRAND_NAME } from "@/lib/brand";
import { hubHome } from "@/lib/portal-paths";
import s from "./auth.module.css";

export function PortalAuthFrame({
  children,
  palette,
  platformBrand = true,
}: {
  children: ReactNode;
  /** `Tenant.palette` del consultorio que invita (`data-palette`); sin valor = la de la plataforma. */
  palette?: string | null;
  /** Marca de la plataforma en la barra (default). La invitación de un consultorio la apaga. */
  platformBrand?: boolean;
}) {
  return (
    <div className={s.frame} data-palette={palette || undefined}>
      <div className={s.bar}>
        {platformBrand ? (
          <Link href={hubHome()} aria-label={`${BRAND_NAME} · Portal de pacientes`}>
            <KineLogo size={28} />
          </Link>
        ) : null}
      </div>
      <main id="main" className={s.main}>
        <div className={s.auth}>{children}</div>
      </main>
    </div>
  );
}
