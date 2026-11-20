/**
 * GA SIT-R0 · sedes del consultorio: nombre, dirección, «Cómo llegar» (`Location.arrivalNote`, M42; el DTO ya lo trae
 * null en Base y en el clásico) y el link de búsqueda de Google Maps (sin embed ni API key, como el clásico).
 */
import type { ClinicSite } from "@/lib/clinic-site-types";
import { SEDE_COPY, placeText } from "../sede-copy";
import s from "./parts.module.css";

export function LocationList({ site, className }: { site: Pick<ClinicSite, "locations">; className?: string }) {
  if (site.locations.length === 0) return null;
  return (
    <ul className={`${s.list} ${s.locs}${className ? ` ${className}` : ""}`} role="list">
      {site.locations.map((l, i) => {
        const place = placeText(l);
        return (
          <li key={`${l.name}-${i}`}>
            <p className={s.locName}>{l.name}</p>
            {place && <p>{place}</p>}
            {l.arrivalNote && <p className={s.locNote}>{l.arrivalNote}</p>}
            {l.mapsUrl && (
              <a className={s.mapLink} href={l.mapsUrl} target="_blank" rel="noopener noreferrer">
                {SEDE_COPY.map}
                <span className="k-sr-only"> {SEDE_COPY.newTab}</span>
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
