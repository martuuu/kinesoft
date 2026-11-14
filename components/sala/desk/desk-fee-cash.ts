import { cashEntries, chronological, type DeskEntry, type DeskViewer } from "@/lib/reception-desk-state";
import { copagoOwedCents } from "@/lib/copago-owed";
import type { FeeDueMap } from "@/components/agenda/reception/fee-due-chip";

/** Rótulo de una fila que está en «Por cobrar» solo por el cargo (en lugar de «Sesión particular» / «Copago …»). */
export const FEE_CASH_KIND = "Cargo por ausencia";

/**
 * ZB-5 (BC3, AUS-E2E-H3): «Por cobrar» de /sala (carril de «Flujo» y panel de «Lista y panel») con los cargos por ausencia.
 * Antes decía «Por cobrar 0 · No hay cobros pendientes» con un paciente que debía $ 5.000 (el chip «Debe» estaba en la
 * lista, no en el panel que la Secretaria mira para cobrar).
 *
 * Puro (lo fija `[AUS-ZF2-*]`). Las deudas son las de `useFeeDues` (ya recortadas por rol en el server y solo pedidas
 * con cobro): 0 sentencias nuevas. Una fila entra si debe copago (`cashEntries`, el criterio de siempre) o si su
 * paciente debe un cargo; el cargo suma UNA vez por paciente (es del paciente, no del turno). Los cancelados no entran
 * (las caras ya los sacan de `visible`).
 */
export function cashWithFees<E extends DeskEntry>(
  es: ReadonlyArray<E>,
  viewer: DeskViewer,
  dues: FeeDueMap | null | undefined
): { entries: E[]; totalCents: number } {
  const cash = cashEntries(es, viewer);
  if (!viewer.canCollect || !dues || dues.size === 0) return cash;
  const inCash = new Set(cash.entries.map((e) => e.row.id));
  const extra = es.filter((e) => e.state !== "cancelado" && !inCash.has(e.row.id) && feeOwedCents(dues, e.row.patientId) > 0);
  const entries = extra.length > 0 ? chronological([...cash.entries, ...extra]) : cash.entries;
  const seen = new Set<string>();
  let fees = 0;
  for (const e of entries) {
    const pid = e.row.patientId;
    const owed = feeOwedCents(dues, pid);
    if (owed > 0 && pid && !seen.has(pid)) {
      seen.add(pid);
      fees += owed;
    }
  }
  return { entries, totalCents: cash.totalCents + fees };
}

/** Lo que debe de cargos el paciente (0 sin paciente o sin deuda). Mismo umbral que `feeDueOf`. */
export function feeOwedCents(dues: FeeDueMap | null | undefined, patientId: string | null): number {
  if (!dues || !patientId) return 0;
  const d = dues.get(patientId);
  return d && d.owedCents > 0 ? d.owedCents : 0;
}

/**
 * El monto de la fila en «Por cobrar»: lo que falta del copago o, si la fila entró solo por el cargo, lo que debe de
 * cargos (nunca «$ 0», §25.5).
 */
export function cashRowCents(row: DeskEntry["row"], dues: FeeDueMap | null | undefined): number {
  // `copagoOwedCents` (no `deskOwedCents`): un Ausente o cancelado no debe copago aunque tenga monto.
  const copago = copagoOwedCents(row);
  return copago > 0 ? copago : feeOwedCents(dues, row.patientId);
}

/** ¿La fila está en «Por cobrar» solo por el cargo? (sin copago que cobrar: la acción es el chip «Debe», no «Cobrar»). */
export function cashFeeOnly(row: DeskEntry["row"], dues: FeeDueMap | null | undefined): boolean {
  return copagoOwedCents(row) <= 0 && feeOwedCents(dues, row.patientId) > 0;
}
