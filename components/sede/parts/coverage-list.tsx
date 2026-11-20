/**
 * GA SIT-R0 · obras sociales (sin Particular ni montos). Vacía = no se pinta: el diseño decide si muestra el texto de
 * «Atendemos de forma particular» (`SEDE_COPY.coveragesEmpty`) o saca la sección (con `showCoverages` apagado el DTO
 * ya viene vacío y la sección no va).
 */
import type { ClinicSite } from "@/lib/clinic-site-types";
import { SEDE_COPY } from "../sede-copy";
import s from "./parts.module.css";

export function CoverageList({ site, className, itemClassName }: { site: Pick<ClinicSite, "coverages">; className?: string; itemClassName?: string }) {
  if (site.coverages.length === 0) return null;
  return (
    <ul className={`${s.list} ${s.chips}${className ? ` ${className}` : ""}`} role="list" aria-label={SEDE_COPY.coveragesLabel}>
      {site.coverages.map((c) => (
        <li key={c} className={itemClassName ?? s.chip}>
          {c}
        </li>
      ))}
    </ul>
  );
}
