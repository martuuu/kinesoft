import "server-only";
/**
 * [PP-ZF2-6] (ZB-10, prototipo PP0 «Va» aprobado por Martin) Lo que Inicio del consultorio suma al próximo turno: la
 * tarjeta «Tu tratamiento» y la fila «Te falta pagar». UI-CLI las había sacado «para no duplicar lecturas» y el desvío no
 * quedó anotado; el revisor ZB lo marcó contra `consultorio.html#inicio`.
 *
 * Orquesta funciones de server YA existentes (nada de PHI):
 *   - plan  ⇐ `getPortalPlan(slug)`: el MISMO plan que «Tratamiento» (`PORTAL_PROGRAM_WHERE`, sesiones vivas). Solo si
 *             el shell ya dijo que hay plan visible (`nav.treatment.plan`): sin plan, 0 sentencias de más.
 *   - deuda ⇐ `getPortalAccount(slug)`: el MISMO estado de cuenta que «Pagos» (`loadPortalAccount`, P3). La fila muestra
 *             `totals.pendingCents`, el número de la tarjeta «Te falta pagar» de Pagos: nunca se suma ni resta acá.
 *   - cargos ⇐ CZ (ZB-13, decisión 8 del 15-nov): «Tenés un cargo pendiente de $X para pagar.». UNA sentencia propia (la
 *             única lectura directa de este módulo): la suma de lo que se debe de los cargos por ausencia PENDING de la
 *             ficha, con la regla de `loadPortalFeesInTx` / `feesOwedCents` de Pagos (PENDING, multa − lo cubierto por la
 *             seña). Va APARTE de `dueCents` a propósito: el estado de cuenta NO suma cargos (C-AUS5, el cargo nunca es el
 *             copago del turno), así que sumarlos a «Te falta pagar» sería mezclar dos números de Pagos; y sumarlos dos
 *             veces (fila de cargos + `dueCents`) no puede pasar porque `pendingCents` no los incluye.
 *   - seña  ⇐ CF6b (C-PSM13): «Tenés que pagar la seña de tu plan: $X.». Sale del MISMO estado de cuenta (`depositDueCents`
 *             de cada plan: min(seña, falta pagar), con la seña PENDING), +0 sentencias. Va en fila APARTE: la seña no es un
 *             término del saldo (C-PSM6: cuando se paga entra por el crédito del plan), así que no está en `dueCents` y
 *             sumarla ahí sería contarla dos veces el día que se cobre.
 * Las tres vuelven a pasar por `requirePortalPatient(slug)` (C-PP1; identidad en memo con el layout delante). Nada de HC
 * ni de evoluciones: ninguna de las lecturas las alcanza.
 */
import { Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). `tenantId` y `patientId` A MANO (la única barrera).
import { prismaService } from "@/lib/db";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { getPortalPlan } from "@/lib/portal";
import { getPortalAccount } from "@/lib/portal-account";
import type { PortalPlanDTO } from "@/lib/portal-types";

export type ClinicHomeExtras = {
  plan: PortalPlanDTO | null;
  /** «Te falta pagar» de Pagos (centavos del server). 0 = nada que mostrar. */
  dueCents: number;
  /** CZ (ZB-13): lo que debe de cargos por ausencia pendientes (centavos del server). 0 = nada que mostrar. */
  feeDueCents: number;
  /** CF6b (C-PSM13): lo que se pide de la seña de los planes, aparte de `dueCents` (centavos del server). 0 = nada que mostrar. */
  depositDueCents: number;
};

const positive = (n: number | null | undefined): number => {
  const v = Number(n ?? 0);
  return Number.isSafeInteger(v) && v > 0 ? v : 0;
};

/**
 * CZ (ZB-13): Σ (multa − lo cubierto por la seña) de los cargos PENDING de la ficha, en UNA sentencia por el índice parcial
 * `BookingFee_tenantId_patientId_pending_idx`. `GREATEST(0, …)` = `feeOwedCents` (el CHECK de M33 ya lo garantiza). Sin
 * ficha vinculada → 0 sin consultar.
 */
export async function portalFeeDueCents(slug: string): Promise<number> {
  const ref = await requirePortalPatient(slug);
  if (!ref) return 0;
  const [row] = await prismaService.$queryRaw<{ cents: number | bigint | null }[]>(Prisma.sql`
    SELECT COALESCE(SUM(GREATEST(0, f."amountCents" - f."depositAppliedCents")), 0)::int AS "cents"
      FROM "BookingFee" f
     WHERE f."tenantId" = ${ref.tenantId} AND f."patientId" = ${ref.patientId} AND f."status" = 'PENDING'`);
  return positive(row?.cents == null ? 0 : Number(row.cents));
}

export async function loadClinicHomeExtras(slug: string, opts: { plan: boolean }): Promise<ClinicHomeExtras> {
  const [plan, account, feeDue] = await Promise.all([
    opts.plan ? getPortalPlan(slug) : Promise.resolve(null),
    getPortalAccount(slug),
    portalFeeDueCents(slug),
  ]);
  const depositDue = (account?.plans ?? []).reduce((a, p) => a + positive(p.depositDueCents), 0);
  return { plan, dueCents: positive(account?.totals.pendingCents), feeDueCents: feeDue, depositDueCents: depositDue };
}
