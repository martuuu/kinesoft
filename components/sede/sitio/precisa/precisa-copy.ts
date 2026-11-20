/**
 * GA SIT-RP (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.5) · copy y armado PURO del Sitio «Precisa» (prototipo
 * `brand-kit/prototipos/sit-0-sitio/sitio-b.html`). Sin React ni `next/*`: lo testea `tests/unit/render/ga-sit-rp.test.tsx`.
 *
 * Lo común de Base y del Sitio sigue en `../../sede-copy.ts` (no es de esta sesión); acá va solo lo de este estilo.
 * Guard de claims: ninguna línea nombra el WhatsApp ni la matrícula; esos textos salen de `sedeChannels` y
 * `licenseText`, que llevan su `// claim-ok:`.
 */
import { personInitials } from "@/lib/clinic-site-logic";
import type { ClinicSite, ClinicSitePractitioner } from "@/lib/clinic-site-types";

export const PRECISA_COPY = {
  homeLabel: (name: string) => `${name}, inicio`,
  pros: "Profesionales",
  prosSolo: "Quién atiende",
  prosTitle: "Elegí con quién atenderte",
  prosTitleSolo: "Quién te va a atender",
  services: "Servicios",
  servicesTitle: "Qué hacemos",
  servicesLead: "Cada servicio tiene su duración. Lo elegís al sacar el turno.",
  servicesLeadNoBooking: "Cada servicio tiene su duración.",
  colNumber: "N.º",
  colService: "Servicio",
  colDuration: "Duración",
  colPrice: "Valor",
  colWho: "Con",
  pricesNote: "Valores para atención particular. Con obra social, consultá con el consultorio.",
  noPricesNote: "El valor de cada sesión lo ves al sacar el turno, antes de confirmar.",
  bookService: (name: string) => `Sacar turno: ${name}`,
  hours: "Horarios",
  hoursTitle: "Quién atiende cada día",
  hoursTitleSolo: "Cuándo atiende",
  hoursCaption: "Horario de atención por día",
  hoursCaptionPros: "Horario de atención por día y por profesional",
  hoursScale: (from: string, to: string) => `Cada barra va de ${from} a ${to} h`,
  hoursNote: "Los feriados y las vacaciones se ven al sacar turno.",
  closed: "cerrado",
  visit: "Cómo llegar",
  visitTitle: "Dónde estamos",
  locationLabel: "Dirección",
  locationN: (i: number) => `Sede ${String(i + 1).padStart(2, "0")}`,
  moreLocations: (n: number) => `+ ${n} ${n === 1 ? "sede" : "sedes"}`,
  coverages: "Obras sociales",
  coveragesTitle: "Obras sociales y prepagas",
  coveragesCount: (n: number) => `${n} ${n === 1 ? "obra social o prepaga" : "obras sociales y prepagas"}`,
  contact: "Contacto",
  contactTitle: "¿Tenés una consulta?",
  sheetAddress: "Dirección",
  sheetHours: "Horario",
  sheetCoverages: "Coberturas",
  sheetBooking: "Turnos",
  sheetBookingValue: "Online, a cualquier hora",
  prosCount: (n: number) => `${n} profesionales`,
  instagramHandle: (user: string) => `@${user}`,
} as const;

/** «8», «8:30». */
export function hm(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? String(h) : `${h}:${String(m).padStart(2, "0")}`;
}

const DAY_LONG = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"] as const;
const DAY_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const;
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

/** «Rosario, Santa Fe» de la primera sede (la principal: el builder la ordena primero), sin repetir ciudad = provincia. */
export function heroPlace(site: Pick<ClinicSite, "locations">): string | null {
  const l = site.locations[0];
  if (!l) return null;
  const parts = [l.city, l.province].filter((v): v is string => !!v);
  return [...new Set(parts)].join(", ") || null;
}

/** La línea chica del encabezado: «4 profesionales» o, con uno solo, su especialidad. */
export function heroTeam(site: Pick<ClinicSite, "practitioners">): string | null {
  const n = site.practitioners.length;
  if (n > 1) return PRECISA_COPY.prosCount(n);
  return site.practitioners[0]?.specialty ?? null;
}

/** «Lun · Mié · Vie» con «8–14» (días que comparten horario, agrupados; lunes primero). */
export function proSchedule(p: Pick<ClinicSitePractitioner, "hours">): { days: string; label: string }[] {
  const groups = new Map<string, string[]>();
  for (const dow of WEEK) {
    const rs = p.hours.filter((r) => r.dow === dow);
    if (rs.length === 0) continue;
    const key = rs.map((r) => `${hm(r.startMin)}–${hm(r.endMin)}`).join(" · ");
    groups.set(key, [...(groups.get(key) ?? []), DAY_SHORT[dow]]);
  }
  return [...groups].map(([label, days]) => ({ days: days.join(" · "), label }));
}

export type PrecisaCell = { ranges: { startMin: number; endMin: number; left: number; width: number }[]; label: string };
export type PrecisaRow = { dow: number; day: string; short: string; span: string | null; cells: PrecisaCell[] };
export type PrecisaWeek = { from: number; to: number; rows: PrecisaRow[] };

/**
 * La tabla «día × profesional» del prototipo: cada celda con su barra en la escala del consultorio (de la primera hora
 * a la última de la semana). Lunes primero; el domingo solo si alguien atiende. null sin ninguna franja (el turnero
 * cerrado o `showHours` apagado: el DTO trae `hours` vacío) → la sección no va (mejor nada que un horario falso).
 * `left`/`width` en % de la escala, redondeados a 0,1.
 */
export function precisaWeek(site: Pick<ClinicSite, "practitioners">): PrecisaWeek | null {
  const all = site.practitioners.flatMap((p) => p.hours);
  if (all.length === 0) return null;
  const from = Math.min(...all.map((r) => r.startMin));
  const to = Math.max(...all.map((r) => r.endMin));
  const span = Math.max(1, to - from);
  const pct = (v: number) => Math.round((v / span) * 1000) / 10;
  const rows: PrecisaRow[] = [];
  for (const dow of WEEK) {
    const cells: PrecisaCell[] = site.practitioners.map((p) => {
      const rs = p.hours.filter((r) => r.dow === dow).sort((a, b) => a.startMin - b.startMin);
      return {
        ranges: rs.map((r) => ({ startMin: r.startMin, endMin: r.endMin, left: pct(r.startMin - from), width: pct(r.endMin - r.startMin) })),
        label: rs.map((r) => `${hm(r.startMin)}–${hm(r.endMin)}`).join(" · "),
      };
    });
    const day = cells.flatMap((c) => c.ranges);
    if (dow === 0 && day.length === 0) continue;
    const first = day.length ? Math.min(...day.map((r) => r.startMin)) : null;
    const last = day.length ? Math.max(...day.map((r) => r.endMin)) : null;
    rows.push({
      dow,
      day: DAY_LONG[dow],
      short: DAY_SHORT[dow],
      span: first !== null && last !== null ? `${hm(first)}–${hm(last)}` : null,
      cells,
    });
  }
  return { from, to, rows };
}

export { personInitials };
