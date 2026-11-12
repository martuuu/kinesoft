import "server-only";
/**
 * [PP-ZF2-6] (ZB-10, prototipo PP0 «Va» aprobado por Martin) Lo que Inicio del consultorio suma al próximo turno: la
 * tarjeta «Tu tratamiento» y la fila «Te falta pagar». UI-CLI las había sacado «para no duplicar lecturas» y el desvío no
 * quedó anotado; el revisor ZB lo marcó contra `consultorio.html#inicio`.
 *
 * Orquesta funciones de server YA existentes (no consulta la base por su cuenta, ni suma PHI):
 *   - plan  ⇐ `getPortalPlan(slug)`: el MISMO plan que «Tratamiento» (`PORTAL_PROGRAM_WHERE`, sesiones vivas). Solo si
 *             el shell ya dijo que hay plan visible (`nav.treatment.plan`): sin plan, 0 sentencias de más.
 *   - deuda ⇐ `getPortalAccount(slug)`: el MISMO estado de cuenta que «Pagos» (`loadPortalAccount`, P3). La fila muestra
 *             `totals.pendingCents`, el número de la tarjeta «Te falta pagar» de Pagos: nunca se suma ni resta acá.
 * Las dos vuelven a pasar por `requirePortalPatient(slug)` (C-PP1; identidad en memo con el layout delante). Nada de HC
 * ni de evoluciones: ninguna de las dos lecturas las alcanza.
 */
import { getPortalPlan } from "@/lib/portal";
import { getPortalAccount } from "@/lib/portal-account";
import type { PortalPlanDTO } from "@/lib/portal-types";

export type ClinicHomeExtras = {
  plan: PortalPlanDTO | null;
  /** «Te falta pagar» de Pagos (centavos del server). 0 = nada que mostrar. */
  dueCents: number;
};

export async function loadClinicHomeExtras(slug: string, opts: { plan: boolean }): Promise<ClinicHomeExtras> {
  const [plan, account] = await Promise.all([opts.plan ? getPortalPlan(slug) : Promise.resolve(null), getPortalAccount(slug)]);
  const due = account?.totals.pendingCents ?? 0;
  return { plan, dueCents: Number.isSafeInteger(due) && due > 0 ? due : 0 };
}
