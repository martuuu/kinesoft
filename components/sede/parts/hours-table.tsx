/**
 * GA SIT-R0 · «Horarios»: los 7 días (lunes primero) con la unión de las franjas de los profesionales reservables
 * (`siteWeekTable`). Sin ninguna franja no se pinta (mejor nada que un horario falso). Cada fila lleva `data-site-dow`
 * (0 = domingo) para que la isla `sitio-live` marque «hoy» con el día de Argentina; sin JS no hay «hoy».
 */
import type { ClinicSite } from "@/lib/clinic-site-types";
import { siteWeekTable } from "@/lib/clinic-site-logic";
import { SEDE_COPY } from "../sede-copy";
import s from "./parts.module.css";

export const SITE_CLOSED_LABEL = "Cerrado";

export function HoursTable({ site, className, caption = SEDE_COPY.hoursCaption }: { site: Pick<ClinicSite, "practitioners">; className?: string; caption?: string }) {
  const rows = siteWeekTable(site);
  if (!rows) return null;
  return (
    <table className={className ? `${s.hours} ${className}` : s.hours}>
      <caption className="k-sr-only">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.dow} data-site-dow={r.dow}>
            <th scope="row">{r.day}</th>
            <td className={r.ranges.length ? undefined : s.closed}>{r.ranges.length ? r.label : SITE_CLOSED_LABEL}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
