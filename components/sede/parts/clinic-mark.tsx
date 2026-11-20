/**
 * GA SIT-R0 · logo del consultorio (ruta propia `/<slug>/logo`) o su monograma. Mismo criterio que el clásico
 * (`sede-page.tsx`, que no se toca): `<img>` y no `next/image` (el optimizador re-procesaría por request una ruta ya
 * cacheable), ancho libre para que un logo horizontal se vea entero; los atributos solo reservan el alto (CLS 0).
 * `decorative` = el nombre ya está al lado (alt vacío); si no, «Logo de <nombre>».
 */
import type { ClinicSite } from "@/lib/clinic-site-types";
import { clinicMonogram } from "../sede-copy";
import s from "./parts.module.css";

export function ClinicMark({
  site,
  px,
  decorative = false,
  className,
}: {
  site: Pick<ClinicSite, "name" | "logoUrl">;
  px: number;
  decorative?: boolean;
  className?: string;
}) {
  if (site.logoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- ruta propia cacheable (`/<slug>/logo`): next/image la re-optimizaría por request
      <img
        src={site.logoUrl}
        alt={decorative ? "" : `Logo de ${site.name}`}
        width={px}
        height={px}
        className={className ? `${s.mark} ${className}` : s.mark}
        decoding="async"
      />
    );
  }
  return (
    <span className={className ? `${s.mono} ${className}` : s.mono} aria-hidden="true">
      {clinicMonogram(site.name)}
    </span>
  );
}
