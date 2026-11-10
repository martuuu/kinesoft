/**
 * CF5-P (§32, diseño UX §0 «Stale-UI bug 1») · lógica pura de las escrituras de la pestaña «Turnos» del perfil.
 *
 * El bug que pidió Martin: cancelar, marcar ausente/realizado o borrar un turno desde Turnos solo parchaba la fila; los
 * planes y saldos del perfil son una copia en estado (`patient-profile.tsx`, `useState(initialPlans)`) que la
 * revalidación no toca, así que «Sesión n de N», el saldo del plan y Facturación quedaban viejos hasta recargar.
 * Arreglo (diseño §1d (c)): la vista avisa con `onChanged` y el perfil recarga planes + saldos (`reloadPlans`). Solo
 * después de un cambio EXITOSO: después de un error o de una cancelación del confirm no cambió nada en el server y
 * recargar serían dos lecturas de más (diseño §7 riesgo 10).
 *
 * Sin dependencias de server: la vista llama a las actions y le pasa sus resultados (el test lo compone con el
 * `runSave` real de `lib/save-action-core.ts`).
 */
import type { BookingStatus } from "@prisma/client";
import type { SaveOutcome, Saveable, ToastSpec } from "@/lib/save-action-core";
import { successInfoText, type ForceRetryOutcome } from "@/components/agenda/booking-drawer/force-outcome";
import { statusToastPayload } from "@/components/agenda/booking-drawer/status-actions";

export type StatusChangeData = { updatedAt: string | Date; info: string | null };

/**
 * Traduce el resultado de `retryWithForce` al contrato de `useSaveAction`: ok → data con la versión nueva y el aviso no
 * bloqueante; cancelado en un confirm de sobreturno → `null` (sin feedback); error → el rechazo del server.
 */
export function statusChangeSaveable<R extends { data: { updatedAt: string | Date } } & Parameters<typeof successInfoText>[0]>(
  out: ForceRetryOutcome<R>
): Saveable<StatusChangeData> | null {
  if (out.kind === "cancelled") return null;
  if (out.kind === "error") return { ok: false, error: out.error };
  return { ok: true, data: { updatedAt: out.result.data.updatedAt, info: successInfoText(out.result) } };
}

/**
 * Toast de éxito del cambio de estado: el mismo título que la agenda (`statusToastPayload`, firma intacta) y el aviso
 * no bloqueante (sesión del plan, 2.º turno del intervalo) como descripción. Antes la pestaña solo mostraba el aviso
 * cuando había uno: un «Cancelar turno» exitoso no decía nada (diseño §8 decisión 9).
 */
export function turnoStatusToast(status: BookingStatus, data: StatusChangeData): ToastSpec {
  const p = statusToastPayload(status, { description: data.info });
  return p.options ? { title: p.title, ...p.options } : p.title;
}

export const TURNO_DELETE_COPY = {
  success: "Turno eliminado",
  errorTitle: "No pudimos eliminar el turno",
} as const;
export const TURNO_STATUS_ERROR_TITLE = "No pudimos actualizar el turno";
/** Lo que dice el botón «⋯» de la fila mientras se guarda su cambio de estado o su borrado. */
export const TURNO_ROW_BUSY_TEXT = "Guardando…";

/**
 * Qué se hace con el resultado de `save.run` en una escritura de Turnos:
 * - `ok` → `commit` (versión nueva en la fila / quitar la fila) y `onChanged` (recargar planes y saldos).
 * - `rejected` / `thrown` / `cancelled` → `rollback` (la fila vuelve a como estaba); `onChanged` NO.
 * - `skipped` (había otra escritura en vuelo) → `rollback` y `onChanged` NO. CF5 FR-5: el parche optimista va ANTES del
 *   `run` (adentro de `fn` quedaba retenido por la transition hasta la respuesta del server), así que si la compuerta
 *   igual rechaza la corrida (`save.busy` iba un tick atrasado) hay una fila tocada que deshacer. Antes: «nada».
 */
export function settleTurnoMutation<T>(
  outcome: SaveOutcome<T>,
  h: { commit?: (data: T) => void; rollback?: () => void; onChanged?: () => void }
): void {
  if (outcome.kind === "ok") {
    h.commit?.(outcome.data);
    h.onChanged?.();
    return;
  }
  h.rollback?.();
}
