/**
 * BC1 · Reportes · C-REP1 (alcance). Puro: sin DB, sin reloj, sin `server-only` (lo importan la página, la ruta del
 * Excel y los tests de la matriz `[REP-S1-8]`).
 *
 * Decisión 12 de Martin (literal): «Titular, co-titular y Facturación ven todo el consultorio con desglose por
 * profesional; el Profesional ve SU plata (lo que cobró + su parte del reparto) + una sección "Consultorio" SIN plata
 * (ocupación, ausentismo, pacientes); la Secretaria ve todo menos plata (como el Inicio hoy)».
 *
 * Cómo se arma, sin inventar una matriz nueva (un solo lugar por eje):
 *   - Plata = `revenueScopeFor` (`lib/dashboard-revenue.ts`) TAL CUAL: tenant (Titular, co-titular, Admin,
 *     Facturación: `billing.manage`), own (Profesional: `clinical.read` + profesional), none (Secretaria, soporte, caps
 *     vacías). Es el scope del widget de ingresos del Inicio: el reporte no puede mostrar más plata que el Inicio.
 *   - Operación = `canSeeTeamOccupancy` (`lib/agenda-occupancy.ts`): vista de equipo para quien opera o factura la
 *     agenda de todos; el Profesional (tiene `agenda.viewAll` pero no opera la de otros) ve el agregado del consultorio
 *     + su detalle.
 *
 * Por qué NO `dashboardScopeToken` (C-REP1): ese token mezcla visibilidad de PACIENTES (`sharedPatientView`) con el
 * alcance y le daría «todo» a un Profesional en un consultorio con la vista compartida prendida; acá la plata nunca
 * depende de la visibilidad de pacientes (mismo motivo que el comentario de `RevenueScope`).
 *
 * Soporte (BO2-E): entra con `SUPPORT_CAPS` (las de la Secretaria sin `billing.*`), así que la plata ya sale `none`;
 * además, por el flag del Actor y no por las caps, no ve listas con pacientes ni baja el Excel (C-REP5: 403). El flag
 * manda aunque una matriz futura le sumara caps: falla cerrado.
 */
import type { Capability } from "@/lib/capabilities";
import { revenueScopeFor } from "@/lib/dashboard-revenue";
import { canSeeTeamOccupancy } from "@/lib/agenda-occupancy";
import type { ReportActorInput, ReportScope } from "@/lib/reports/report-types";

const NONE_SCOPE: ReportScope = {
  view: "none",
  money: { kind: "none" },
  operations: { kind: "none" },
  patientLists: { kind: "none" },
  receivables: { kind: "none" },
  practitionerFilter: null,
  byPractitioner: false,
  canExport: false,
  support: false,
};

export type ReportScopeRequest = {
  /** `?pro` crudo (de `parseReportSearchParams`). */
  requestedPro: string | null;
  /**
   * Ids del equipo que se pueden filtrar (`bookablePractitionerWhere` del consultorio, cargado por el caller). Un id
   * que no está acá (de otro consultorio, dado de baja, tipeado a mano) se ignora: `?pro` nunca abre nada.
   */
  teamPractitionerIds: ReadonlyArray<string>;
};

export function reportScopeFor(actor: ReportActorInput, req: ReportScopeRequest): ReportScope {
  const caps: ReadonlySet<Capability> = actor.caps;
  const support = actor.support === true;
  // Soporte: sin plata aunque las caps dijeran otra cosa (hoy no pueden: SUPPORT_CAPS no trae `billing.*`).
  const money = support ? ({ kind: "none" } as const) : revenueScopeFor(caps, actor.practitionerId);

  if (canSeeTeamOccupancy(caps)) {
    const pro = req.requestedPro?.trim() || null;
    const filter = pro != null && req.teamPractitionerIds.includes(pro) ? pro : null;
    return {
      view: "team",
      money,
      operations: { kind: "team", practitionerId: filter },
      patientLists: support ? { kind: "none" } : { kind: "all", practitionerId: filter },
      // La Secretaria ve por cobrar en conteos (decisión 12: «todo menos plata»); los montos van con la plata.
      receivables: { kind: "tenant", practitionerId: filter, amounts: money.kind === "tenant" },
      practitionerFilter: filter,
      byPractitioner: true,
      canExport: !support,
      support,
    };
  }

  // Profesional: «Tus números» + «Consultorio». Sin profesional no hay «lo suyo»: falla cerrado (nunca `own` con null,
  // que en la SQL sería «los turnos sin profesional»), igual que `revenueScopeFor` y `occupancyScopeFor`.
  if (money.kind === "own" && !support) {
    const practitionerId = money.practitionerId;
    return {
      view: "practitioner",
      money,
      operations: { kind: "clinic", practitionerId },
      patientLists: { kind: "own", practitionerId },
      receivables: { kind: "own", practitionerId, amounts: true },
      // `?pro` es solo de la vista de equipo: el de un colega no le muestra nada de él.
      practitionerFilter: null,
      byPractitioner: false,
      canExport: true,
      support: false,
    };
  }

  return { ...NONE_SCOPE, support };
}
