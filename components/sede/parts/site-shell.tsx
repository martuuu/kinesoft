/**
 * GA SIT-R0 · el contenedor de Base y del Sitio «Precisa» (no del clásico, que sigue con el suyo: C-SIT14). Pone:
 *   • `data-palette` (`Tenant.palette`; sky = sin atributo, como el clásico) → reasigna --sky-* / --lime-*.
 *   • `data-site-design` (`base-centrada` | `base-partida` | `precisa`): ancla para el CSS de cada diseño y para los tests
 *     y la verificación visual. `data-surface="sede"` NO: ese es del clásico.
 *   • el sprite de íconos (una vez por página) y el skip link a `#main` (el diseño pone `<main id="main" tabIndex={-1}>`).
 */
import type { ReactNode } from "react";
import type { ClinicSite } from "@/lib/clinic-site-types";
import { SEDE_COPY } from "../sede-copy";
import { SedeIconSprite } from "../sede-icons";
import s from "./parts.module.css";

export type SiteDesignKey = "base-centrada" | "base-partida" | "precisa";

export function SiteShell({ site, design, className, children }: { site: Pick<ClinicSite, "palette">; design: SiteDesignKey; className?: string; children: ReactNode }) {
  return (
    <div className={className ? `${s.shell} ${className}` : s.shell} data-palette={site.palette === "sky" ? undefined : site.palette} data-site-design={design}>
      <SedeIconSprite />
      <a className="k-skip-link" href="#main">
        {SEDE_COPY.skip}
      </a>
      {children}
    </div>
  );
}

/** El «Sacar turno» fijo abajo en el celular (lo esconde/muestra la isla `sitio-live`; sin JS queda visible). */
export function SiteDock({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={className ? `${s.dock} ${className}` : s.dock} data-site-dock="">
      {children}
    </div>
  );
}
