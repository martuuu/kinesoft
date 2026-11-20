/**
 * GA SIT-R0 · pie común: «© <consultorio>» y el crédito de la plataforma en texto chico (PP UI-TRN-BR, decisión 4 de
 * Martin: en la página del consultorio el único logo es el suyo). `children` = links propios del diseño (p. ej.
 * «Sacar turno» / «Ingresar» en «Precisa»).
 */
import type { ReactNode } from "react";
import { PlatformCredit } from "@/components/booking/platform-credit";
import type { ClinicSite } from "@/lib/clinic-site-types";
import s from "./parts.module.css";

export function SiteFooter({ site, className, innerClassName, children }: { site: Pick<ClinicSite, "name">; className?: string; innerClassName?: string; children?: ReactNode }) {
  return (
    <footer className={className}>
      <div className={`${s.foot}${innerClassName ? ` ${innerClassName}` : ""}`}>
        <span>© {site.name}</span>
        {children}
        <PlatformCredit />
      </div>
    </footer>
  );
}
