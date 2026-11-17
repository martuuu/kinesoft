import "server-only";

/**
 * CF6a C-EJP8 (ADR-053, D-CF6-A15) · los ejercicios que una PLANTILLA ya tenía guardados.
 *
 * Problema: con «Solo yo» (M37), la plantilla de B puede tener un ejercicio de A que después A cerró. B no lo ve, así
 * que `assignableExerciseWhere(gate)` no lo devuelve; si al guardar se exigiera asignable, B no podría ni renombrar su
 * plantilla sin perder el ejercicio de A (§A.0 ítem 4: el drawer lo sacaba en silencio). Regla del contrato: un id que
 * YA estaba en la plantilla se acepta si es de este consultorio y no está archivado, aunque el actor no lo vea; un id
 * NUEVO exige asignable.
 *
 * Vive aparte de `lib/plans-engine-internal.ts` a propósito: ese módulo escribe Booking, y `scripts/guard-realtime.mjs`
 * (c) exige que quien importe un `*InTx` suyo emita `afterBookingsCommitted` (o esté en su allowlist). Las plantillas
 * no escriben turnos; importarlas de acá no ensancha esa allowlist.
 *
 * Es la única lectura de `Exercise` de las plantillas / el motor que no pasa por `assignableExerciseWhere(gate)` (fila de
 * la allowlist de `tests/unit/cf6-exercise-read-guard.test.ts`): devuelve SOLO ids (nunca nombre ni contenido).
 */
import type { DbClient } from "@/lib/rls";

/**
 * De `ids`, los que son de ESTE consultorio y no están archivados, sin mirar la audiencia. La llaman únicamente
 * (a) `clientExercisesAcceptedInTx` con los ids que YA estaban en la plantilla y el actor no puede asignar, y
 * (b) el detalle y el prefill de la plantilla (`lib/plan-templates.ts`) con los ids que `privateExerciseBlockersInTx` ya
 * marcó como privados ajenos, para no ofrecer conservar uno archivado (el guardado lo rechazaría).
 * 0 sentencias sin ids; 1 con ids. `tenantId` a mano (en prod la conexión tiene BYPASSRLS).
 */
export async function liveTenantExerciseIdsInTx(
  tx: DbClient,
  tenantId: string,
  ids: ReadonlyArray<string>
): Promise<Set<string>> {
  const wanted = Array.from(new Set(ids));
  if (!wanted.length) return new Set();
  const rows = await tx.exercise.findMany({
    where: { id: { in: wanted }, tenantId, archivedAt: null },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/**
 * ¿Se aceptan los ids que manda el CLIENTE? Sí si todos son asignables (`assignable`, lo que ya devolvió
 * `assignableExerciseWhere(gate)`), o si los que no lo son YA estaban en la plantilla (`existingExerciseIds`, leídos de
 * la fila por el server, NUNCA del input) y siguen vivos en este consultorio. El que llama tira su `PlanRejected`.
 * +1 sentencia solo si hay ids no asignables y TODOS ya estaban (si alguno es nuevo, `false` sin leer).
 */
export async function clientExercisesAcceptedInTx(
  tx: DbClient,
  tenantId: string,
  clientIds: ReadonlyArray<string>,
  assignable: { has(id: string): boolean },
  existingExerciseIds: ReadonlyArray<string> | undefined
): Promise<boolean> {
  const missing = clientIds.filter((id) => !assignable.has(id));
  if (!missing.length) return true;
  const existing = new Set(existingExerciseIds ?? []);
  if (missing.some((id) => !existing.has(id))) return false;
  const live = await liveTenantExerciseIdsInTx(tx, tenantId, missing);
  return missing.every((id) => live.has(id));
}
