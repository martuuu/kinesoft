import type { ReactNode } from "react";
import { NavProgress } from "@/components/layout/nav-progress";

/**
 * [GA · LOAD-MNT] Layout de `/sin-acceso` («Entrar a …» y «Ver invitaciones» llevan a la app con `ButtonLink`). No
 * existía: la página colgaba directo del root. Solo agrega la barra; no pinta nada ni envuelve a la página (lo que se
 * ve no cambia).
 *
 * Monta la barra de navegación (`NavProgress`: la barra + el script en línea, `lib/nav-progress-script.ts`). Hallazgo
 * M3 del revisor de LOAD: React NO ejecuta un `<script>` que inserta en una navegación del cliente, así que el script
 * solo se instala cuando el documento se carga en duro desde una página que lo trae. Por eso va en TODA superficie que
 * puede ser la entrada de una sesión que después sigue hacia la app con navegación blanda; nunca en el root (C-F3.1).
 * La lista la fija `[GA-LOAD-MNT1]` (`tests/unit/ga-load-mnt.test.ts`).
 *
 * Superficie pública (C-F7): server, sin `UIProviders` ni framer (lo vigila `public-surface-imports`).
 */
export default function SinAccesoLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <NavProgress />
      {children}
    </>
  );
}
